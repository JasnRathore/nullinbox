//! The server-backed mail layer. Every account, message, label, and sync call
//! the native client makes goes through the authenticated `/api/mail` endpoints,
//! so desktop and Android share one store with the web app. See
//! docs/ARCHITECTURE.md, "Authenticated service", and docs/WEB_PLATFORM.md.

use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::accounts::Account;
use crate::error::CmdError;
use crate::mail::{MessageFull, MessageSummary};
use crate::state::AppState;

/// One user-owned label. Serializes camelCase to match the web `Label` type.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub id: i64,
    pub name: String,
    pub color: String,
}

/// The `POST /mail/sync` response.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    #[serde(default)]
    pub new_messages: usize,
    #[serde(default)]
    pub account_ids: Vec<i64>,
}

/// The `POST /mail/send` success body.
#[derive(Debug, Clone, Deserialize)]
pub struct SendResult {
    pub id: String,
}

#[derive(Deserialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Deserialize)]
struct ErrorBody {
    code: String,
    message: String,
}

/// Map a non-2xx service response to the documented command error. The HTTP
/// status wins for the transport-level classes so a status-only failure is still
/// classified; otherwise the service's error code is honored.
fn map_error(status: u16, body: &str) -> CmdError {
    let parsed = serde_json::from_str::<ErrorEnvelope>(body).ok();
    let message = parsed
        .as_ref()
        .map(|envelope| envelope.error.message.clone())
        .unwrap_or_else(|| format!("request failed with HTTP {status}"));

    match status {
        401 => return CmdError::unauthorized(message),
        403 => return CmdError::forbidden(message),
        408 => return CmdError::network_error(message),
        429 => return CmdError::rate_limited(message),
        status if status >= 500 => return CmdError::server_error(message),
        _ => {}
    }

    match parsed.as_ref().map(|envelope| envelope.error.code.as_str()) {
        Some("unauthorized") => CmdError::unauthorized(message),
        Some("forbidden") => CmdError::forbidden(message),
        Some("rate_limited") => CmdError::rate_limited(message),
        Some("account_not_found") => CmdError::account_not_found(message),
        Some("message_not_found") => CmdError::message_not_found(message),
        Some("invalid_request") => CmdError::invalid_request(message),
        Some("address_taken") => CmdError::new("address_taken", message),
        _ => CmdError::unexpected_error(message),
    }
}

/// Send one authenticated request. A missing session is `unauthorized` before
/// any request is made.
async fn call(
    state: &AppState,
    method: Method,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<(u16, String), CmdError> {
    let token = state
        .token()
        .ok_or_else(|| CmdError::unauthorized("no active session"))?;
    let url = format!("{}{}", state.api_base.trim_end_matches('/'), path);

    let mut request = state
        .http
        .request(method, url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", crate::api::USER_AGENT);
    if let Some(value) = body {
        request = request.json(&value);
    }

    let response = request
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("request failed: {e}")))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("read response failed: {e}")))?;
    Ok((status, text))
}

fn parse<T: for<'de> Deserialize<'de>>(body: &str, what: &str) -> Result<T, CmdError> {
    serde_json::from_str::<T>(body)
        .map_err(|e| CmdError::unexpected_error(format!("malformed {what} response: {e}")))
}

/// `GET /mail/accounts`.
pub async fn list_accounts(state: &AppState) -> Result<Vec<Account>, CmdError> {
    #[derive(Deserialize)]
    struct Response {
        accounts: Vec<Account>,
    }
    let (status, body) = call(state, Method::GET, "/mail/accounts", None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(parse::<Response>(&body, "account list")?.accounts)
}

/// `POST /mail/accounts`: mint a fresh address on the server.
pub async fn create_account(state: &AppState) -> Result<Account, CmdError> {
    let (status, body) = call(state, Method::POST, "/mail/accounts", None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    parse::<Account>(&body, "account create")
}

/// `POST /mail/accounts/import`: adopt an existing minted address.
pub async fn import_account(state: &AppState, address: &str) -> Result<Account, CmdError> {
    let body = serde_json::json!({ "address": address });
    let (status, text) = call(state, Method::POST, "/mail/accounts/import", Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &text));
    }
    parse::<Account>(&text, "account import")
}

/// `DELETE /mail/accounts/:id`.
pub async fn delete_account(state: &AppState, id: i64) -> Result<(), CmdError> {
    let (status, body) = call(state, Method::DELETE, &format!("/mail/accounts/{id}"), None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(())
}

/// `GET /mail/accounts/:id/messages`.
pub async fn list_messages(
    state: &AppState,
    account_id: i64,
) -> Result<Vec<MessageSummary>, CmdError> {
    #[derive(Deserialize)]
    struct Response {
        messages: Vec<MessageSummary>,
    }
    let (status, body) =
        call(state, Method::GET, &format!("/mail/accounts/{account_id}/messages"), None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(parse::<Response>(&body, "message list")?.messages)
}

/// `GET /mail/messages/:id`, with the stored HTML sanitized before it leaves
/// Rust, matching the native body-safety rule.
pub async fn get_message(state: &AppState, id: i64) -> Result<MessageFull, CmdError> {
    let (status, body) = call(state, Method::GET, &format!("/mail/messages/{id}"), None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    let mut full = parse::<MessageFull>(&body, "message")?;
    if let Some(html) = full.body_html.take() {
        full.body_html = Some(crate::mail::sanitize_html(&html));
    }
    Ok(full)
}

/// `PATCH /mail/messages/:id`.
pub async fn mark_read(state: &AppState, id: i64, read: bool) -> Result<(), CmdError> {
    let body = serde_json::json!({ "isRead": read });
    let (status, text) =
        call(state, Method::PATCH, &format!("/mail/messages/{id}"), Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &text));
    }
    Ok(())
}

/// `DELETE /mail/messages/:id`.
pub async fn delete_message(state: &AppState, id: i64) -> Result<(), CmdError> {
    let (status, body) = call(state, Method::DELETE, &format!("/mail/messages/{id}"), None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(())
}

/// `POST /mail/sync`.
pub async fn sync(state: &AppState) -> Result<SyncResult, CmdError> {
    let (status, body) = call(state, Method::POST, "/mail/sync", None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    parse::<SyncResult>(&body, "sync")
}

/// `GET /mail/labels`.
pub async fn list_labels(state: &AppState) -> Result<Vec<Label>, CmdError> {
    #[derive(Deserialize)]
    struct Response {
        labels: Vec<Label>,
    }
    let (status, body) = call(state, Method::GET, "/mail/labels", None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(parse::<Response>(&body, "label list")?.labels)
}

/// `POST /mail/labels`.
pub async fn create_label(state: &AppState, name: &str, color: &str) -> Result<Label, CmdError> {
    let body = serde_json::json!({ "name": name, "color": color });
    let (status, text) = call(state, Method::POST, "/mail/labels", Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &text));
    }
    parse::<Label>(&text, "label")
}

/// `DELETE /mail/labels/:id`.
pub async fn delete_label(state: &AppState, id: i64) -> Result<(), CmdError> {
    let (status, body) = call(state, Method::DELETE, &format!("/mail/labels/{id}"), None).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(())
}

/// `POST`/`DELETE /mail/messages/:id/labels`.
pub async fn set_message_label(
    state: &AppState,
    message_id: i64,
    label_id: i64,
    on: bool,
) -> Result<(), CmdError> {
    let (status, body) = if on {
        let body = serde_json::json!({ "labelId": label_id });
        call(
            state,
            Method::POST,
            &format!("/mail/messages/{message_id}/labels"),
            Some(body),
        )
        .await?
    } else {
        call(
            state,
            Method::DELETE,
            &format!("/mail/messages/{message_id}/labels/{label_id}"),
            None,
        )
        .await?
    };
    if !(200..300).contains(&status) {
        return Err(map_error(status, &body));
    }
    Ok(())
}

/// `POST /mail/send` with the server account id.
pub async fn send(
    state: &AppState,
    account_id: i64,
    to: &str,
    subject: &str,
    html: &str,
    text: Option<&str>,
) -> Result<String, CmdError> {
    let mut body = serde_json::json!({
        "accountId": account_id,
        "to": to,
        "subject": subject,
        "html": html,
    });
    if let Some(text) = text {
        body["text"] = serde_json::Value::String(text.to_string());
    }
    let (status, response) = call(state, Method::POST, "/mail/send", Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(map_error(status, &response));
    }
    Ok(parse::<SendResult>(&response, "send")?.id)
}

/// One-time migration: adopt locally minted accounts into the server store,
/// then clear the local rows so it does not run again. An address already owned
/// by the caller is returned as-is; an address owned by someone else is skipped
/// rather than failing the whole migration.
pub async fn import_local_accounts(state: &AppState) -> Result<(), CmdError> {
    let local = crate::accounts::list_accounts(state)?;
    if local.is_empty() {
        return Ok(());
    }

    for account in &local {
        match import_account(state, &account.address).await {
            Ok(_) => {}
            Err(error) if error.code == "address_taken" => {
                eprintln!(
                    "nullinbox: import {} skipped: {}",
                    account.address, error.message
                );
            }
            Err(error) => return Err(error),
        }
    }

    crate::accounts::clear_local_accounts(state)
}
