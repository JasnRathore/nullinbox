//! Compose and send via Resend. Owns outbound sending. See
//! docs/ARCHITECTURE.md, "Tauri command surface" and "Send and request error
//! mapping".

use rusqlite::OptionalExtension;
use serde::Serialize;

use crate::error::CmdError;
use crate::resend::{self, SendEmailRequest};
use crate::state::AppState;

/// The payload of `send_email`: the Resend message id. Sent mail is never
/// stored locally in v1.
#[derive(Debug, Serialize)]
pub struct SendReceipt {
    pub id: String,
}

/// Resolve the account's minted address, validate the recipient, read the
/// effective API key and domain, and send through Resend. The API key is read
/// from the effective config at call time and never leaves Rust.
///
/// Checks run in this order: the recipient (before any request), then the
/// account, then the config. Every path that fails returns the documented code
/// from docs/ARCHITECTURE.md, "Send and request error mapping".
pub async fn send_email(
    state: &AppState,
    account_id: i64,
    to: String,
    subject: String,
    html: String,
    text: Option<String>,
) -> Result<SendReceipt, CmdError> {
    let recipient = validate_recipient(&to)?;

    // Resolve everything that needs a lock before the await, so no lock is held
    // across the request.
    let (from, api_key, base_url) = resolve(state, account_id)?;

    let request = SendEmailRequest {
        from: &from,
        to: &recipient,
        subject: &subject,
        html: &html,
        text: text.as_deref(),
    };

    let id = resend::send_email(&state.http, &base_url, &api_key, &request).await?;
    Ok(SendReceipt { id })
}

/// A recipient must be a non-empty string containing `@`. Trimmed for the
/// emptiness check and sent trimmed.
fn validate_recipient(to: &str) -> Result<String, CmdError> {
    let trimmed = to.trim();
    if trimmed.is_empty() || !trimmed.contains('@') {
        return Err(CmdError::invalid_recipient(
            "recipient must be a non-empty address containing @",
        ));
    }
    Ok(trimmed.to_string())
}

/// The account's `from` address, the effective API key, and the Resend base
/// URL. An unknown account is `account_not_found`; a missing key or domain is
/// `not_configured`.
fn resolve(state: &AppState, account_id: i64) -> Result<(String, String, String), CmdError> {
    let from = {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        conn.query_row(
            "SELECT address FROM accounts WHERE id = ?1",
            [account_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| CmdError::database(format!("read account {account_id}: {e}")))?
        .ok_or_else(|| CmdError::account_not_found(format!("account {account_id} not found")))?
    };

    let api_key = {
        let cfg = state
            .config
            .lock()
            .map_err(|_| CmdError::database("config lock poisoned"))?;
        if cfg.domain().is_none() {
            return Err(CmdError::not_configured("domain is not configured"));
        }
        cfg.api_key()
            .map(str::to_string)
            .ok_or_else(|| CmdError::not_configured("Resend API key is not configured"))?
    };

    Ok((from, api_key, state.resend_base_url.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, Theme};
    use crate::testing::MockServer;

    fn temp_db(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("nullinbox-send-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    fn state_with(base_url: &str, configured: bool, name: &str) -> AppState {
        let conn = crate::db::open(&temp_db(name)).unwrap();
        let config = Config {
            stored_api_key: configured.then(|| "re_test".to_string()),
            stored_domain: configured.then(|| "example.com".to_string()),
            env_api_key: None,
            env_domain: None,
            theme: Theme::System,
        };
        AppState::with_resend_base_url(conn, config, base_url.to_string())
    }

    fn insert_account(state: &AppState) -> i64 {
        let conn = state.db.lock().unwrap();
        conn.execute(
            "INSERT INTO accounts (address, name) VALUES ('jazz-hornet-42@example.com', 'Jazz Hornet 42')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    async fn send(
        state: &AppState,
        account_id: i64,
        to: &str,
    ) -> Result<SendReceipt, CmdError> {
        send_email(
            state,
            account_id,
            to.to_string(),
            "Hello".to_string(),
            "<p>Hello</p>".to_string(),
            Some("Hello".to_string()),
        )
        .await
    }

    #[tokio::test]
    async fn success_returns_the_receipt_id() {
        let server = MockServer::start(200, r#"{"id":"e_sent_1"}"#, None);
        let state = state_with(server.base_url(), true, "ok");
        let id = insert_account(&state);

        let receipt = send(&state, id, "friend@example.com").await.unwrap();

        assert_eq!(receipt.id, "e_sent_1");
        assert_eq!(server.requests(), 1);
        // The minted address is the `from`; the typed body is not stored here.
        let request = server.last_request();
        assert!(request.contains("jazz-hornet-42@example.com"), "was: {request}");
    }

    #[tokio::test]
    async fn recipient_without_at_is_rejected_without_a_request() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), true, "no-at");
        let id = insert_account(&state);

        let error = send(&state, id, "not-an-address").await.unwrap_err();

        assert_eq!(error.code, "invalid_recipient");
        assert_eq!(server.requests(), 0, "no request may be made before validation");
    }

    #[tokio::test]
    async fn empty_recipient_is_rejected_without_a_request() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), true, "empty-to");
        let id = insert_account(&state);

        let error = send(&state, id, "   ").await.unwrap_err();

        assert_eq!(error.code, "invalid_recipient");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn unknown_account_is_account_not_found() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), true, "unknown");

        let error = send(&state, 999, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "account_not_found");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn deleted_account_is_account_not_found() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), true, "deleted");
        let id = insert_account(&state);
        {
            let conn = state.db.lock().unwrap();
            conn.execute("DELETE FROM accounts WHERE id = ?1", [id]).unwrap();
        }

        let error = send(&state, id, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "account_not_found");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn missing_config_is_not_configured() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), false, "unconfigured");
        let id = insert_account(&state);

        let error = send(&state, id, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "not_configured");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn resend_error_status_is_surfaced_from_the_send_path() {
        let server = MockServer::start(403, r#"{"message":"The domain is not verified"}"#, None);
        let state = state_with(server.base_url(), true, "403");
        let id = insert_account(&state);

        let error = send(&state, id, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "domain_not_verified");
        assert_eq!(server.requests(), 1);
    }

    #[test]
    fn recipient_validation_trims_and_keeps_the_address() {
        assert_eq!(validate_recipient("  a@b.com ").unwrap(), "a@b.com");
        assert!(validate_recipient("").is_err());
        assert!(validate_recipient("   ").is_err());
        assert!(validate_recipient("plain").is_err());
        assert!(validate_recipient("@only-at").is_ok());
    }
}
