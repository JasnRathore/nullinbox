//! Compose and send through the authenticated Hono service. Owns outbound
//! sending. See docs/ARCHITECTURE.md, "Tauri command surface" and "Send and
//! request error mapping".

use rusqlite::OptionalExtension;
use serde::Serialize;

use crate::error::CmdError;
use crate::hono;
use crate::state::AppState;

/// The payload of `send_email`: the Hono/Resend message id. Sent mail is never
/// stored locally in v1.
#[derive(Debug, Serialize)]
pub struct SendReceipt {
    pub id: String,
}

/// Resolve the account's minted address, validate the recipient, and send
/// through the authenticated Hono service with the stored session token. The
/// token and origin are read at call time and never leave Rust.
///
/// Checks run in this order: the recipient (before any request), then the
/// account, then the session. Every path that fails returns the documented code
/// from docs/ARCHITECTURE.md, "Send and request error mapping". A missing
/// session is `unauthorized`; there is no Resend API key on this path.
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
    let (from, token, origin) = resolve(state, account_id)?;

    let id = hono::send(
        &state.http,
        &origin,
        &token,
        &from,
        &recipient,
        &subject,
        &html,
        text.as_deref(),
    )
    .await?;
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

/// The account's `from` address, the session token, and the Hono origin. An
/// unknown account is `account_not_found`; no stored session is `unauthorized`.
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

    let token = state
        .token()
        .ok_or_else(|| CmdError::unauthorized("no active session"))?;

    Ok((from, token, state.hono_origin.clone()))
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

    fn state_with(origin: &str, name: &str) -> AppState {
        let conn = crate::db::open(&temp_db(name)).unwrap();
        let config = Config {
            stored_api_key: None,
            stored_domain: Some("example.com".to_string()),
            env_api_key: None,
            env_domain: None,
            theme: Theme::System,
        };
        let state = AppState::with_hono_origin(conn, config, origin.to_string());
        state.set_session("test-session".to_string()).unwrap();
        state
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
    async fn success_returns_the_receipt_id_and_sends_from_the_account_address() {
        let server = MockServer::start(200, r#"{"id":"e_sent_1"}"#, None);
        let state = state_with(server.base_url(), "ok");
        let id = insert_account(&state);

        let receipt = send(&state, id, "friend@example.com").await.unwrap();

        assert_eq!(receipt.id, "e_sent_1");
        assert_eq!(server.requests(), 1);
        // The minted address is the `from`; the session token authenticates it.
        let request = server.last_request();
        assert!(request.starts_with("POST /mail/send"), "was: {request}");
        assert!(request.contains("jazz-hornet-42@example.com"), "was: {request}");
        assert!(
            request.to_lowercase().contains("authorization: bearer test-session"),
            "was: {request}"
        );
    }

    #[tokio::test]
    async fn recipient_without_at_is_rejected_without_a_request() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), "no-at");
        let id = insert_account(&state);

        let error = send(&state, id, "not-an-address").await.unwrap_err();

        assert_eq!(error.code, "invalid_recipient");
        assert_eq!(server.requests(), 0, "no request may be made before validation");
    }

    #[tokio::test]
    async fn empty_recipient_is_rejected_without_a_request() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), "empty-to");
        let id = insert_account(&state);

        let error = send(&state, id, "   ").await.unwrap_err();

        assert_eq!(error.code, "invalid_recipient");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn unknown_account_is_account_not_found() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), "unknown");

        let error = send(&state, 999, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "account_not_found");
        assert_eq!(server.requests(), 0);
    }

    #[tokio::test]
    async fn deleted_account_is_account_not_found() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), "deleted");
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
    async fn missing_session_is_unauthorized() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let state = state_with(server.base_url(), "no-session");
        let id = insert_account(&state);
        state.clear_session().unwrap();

        let error = send(&state, id, "friend@example.com").await.unwrap_err();

        assert_eq!(error.code, "unauthorized");
        assert_eq!(server.requests(), 0, "no session means no request");
    }

    #[tokio::test]
    async fn upstream_errors_are_mapped_from_the_send_path() {
        // A Hono 401 (expired session) and a Hono 502 (Resend-side error) must
        // surface as the documented native send codes.
        let cases: &[(u16, &str, &str)] = &[
            (401, r#"{"error":{"code":"unauthorized","message":"session expired"}}"#, "unauthorized"),
            (400, r#"{"error":{"code":"invalid_request","message":"bad from"}}"#, "invalid_recipient"),
            (429, r#"{"error":{"code":"rate_limited","message":"slow down"}}"#, "rate_limited"),
            (502, r#"{"error":{"code":"upstream_error","message":"resend said no"}}"#, "server_error"),
            (503, r#"{"error":{"code":"upstream_unavailable","message":"down"}}"#, "network_error"),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let state = state_with(server.base_url(), &format!("upstream-{status}"));
            let id = insert_account(&state);

            let error = send(&state, id, "friend@example.com").await.unwrap_err();

            assert_eq!(error.code, *expected, "HTTP {status} body {body}");
            assert_eq!(server.requests(), 1);
        }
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
