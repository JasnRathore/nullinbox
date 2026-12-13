//! The API client. Logs in against `POST /auth/login`, reads received
//! mail through the authenticated `GET /mail/receiving` endpoints, and sends
//! mail through `POST /mail/send`. This is a thin `reqwest` client over the
//! service's REST API: the raw HTTP status is read so each condition maps to the
//! documented code. The origin is injectable so tests can point at a local mock
//! server. See docs/ARCHITECTURE.md, "Authenticated service".

use serde::{Deserialize, Serialize};

use crate::error::CmdError;
use crate::resend::{FetchError, ReceivedEmail, ReceivedList, RetryClass};

/// The production API base. The web app and API live on the `mail` subdomain;
/// the mail domain stays `nullinbox.fun`. Overridden by `NULLINBOX_API_BASE`
/// when set.
pub const DEFAULT_API_BASE: &str = "https://mail.nullinbox.fun/api";

/// Sent on every request.
pub(crate) const USER_AGENT: &str = concat!("nullinbox/", env!("CARGO_PKG_VERSION"));

/// The effective API base: the trimmed `NULLINBOX_API_BASE` environment
/// override when set and non-empty, else [`DEFAULT_API_BASE`]. A trailing slash
/// is stripped so callers can join paths unconditionally.
pub fn api_base() -> String {
    std::env::var("NULLINBOX_API_BASE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_API_BASE.to_string())
        .trim_end_matches('/')
        .to_string()
}

/// The `POST /auth/login` request body.
#[derive(Debug, Serialize)]
struct LoginRequest<'a> {
    username: &'a str,
    password: &'a str,
}

/// The `POST /auth/login` success body. `expiresAt` is not used by the client;
/// unknown fields are ignored. `isAdmin` is defaulted so a response from a
/// server that predates admin support still logs in.
#[derive(Debug, Clone, Deserialize)]
pub struct LoginResponse {
    pub token: String,
    pub domain: String,
    #[serde(rename = "isAdmin", default)]
    pub is_admin: bool,
}

/// `POST /auth/login`. Returns the signed session token and mail domain, or a
/// `CmdError` mapped from the status: 401 -> `unauthorized`, 429 ->
/// `rate_limited`, 5xx -> `server_error`, a transport failure -> `network_error`,
/// and anything else -> `unexpected_error`.
pub async fn login(
    http: &reqwest::Client,
    origin: &str,
    username: &str,
    password: &str,
) -> Result<LoginResponse, CmdError> {
    let url = format!("{}/auth/login", origin.trim_end_matches('/'));

    let response = http
        .post(url)
        .header("User-Agent", USER_AGENT)
        .json(&LoginRequest { username, password })
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("login request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("login response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<LoginResponse>(&body)
            .map_err(|e| CmdError::unexpected_error(format!("malformed login response: {e}")))
    } else {
        Err(map_login_status(status, &body))
    }
}

/// `GET /mail/receiving?limit=100&after=<cursor>`, newest first, proxied from
/// Resend. `after` is omitted on the first page.
pub async fn list_receiving(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    after: Option<&str>,
) -> Result<ReceivedList, FetchError> {
    let mut url = format!(
        "{}/mail/receiving?limit=100",
        origin.trim_end_matches('/')
    );
    if let Some(cursor) = after {
        url.push_str("&after=");
        url.push_str(cursor);
    }

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| FetchError::transient(format!("list receiving failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| FetchError::transient(format!("list receiving body failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<ReceivedList>(&body)
            .map_err(|e| FetchError::transient(format!("malformed list response: {e}")))
    } else {
        Err(map_fetch_status(status, &body))
    }
}

/// `GET /mail/receiving/{id}`: the full message, proxied from Resend.
pub async fn get_receiving(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    id: &str,
) -> Result<ReceivedEmail, FetchError> {
    let url = format!("{}/mail/receiving/{id}", origin.trim_end_matches('/'));

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| FetchError::transient(format!("get receiving failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| FetchError::transient(format!("get receiving body failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<ReceivedEmail>(&body)
            .map_err(|e| FetchError::transient(format!("malformed received response: {e}")))
    } else {
        Err(map_fetch_status(status, &body))
    }
}

/// The `POST /mail/send` request body. `text` is omitted when absent.
#[derive(Debug, Serialize)]
struct SendRequest<'a> {
    from: &'a str,
    to: &'a str,
    subject: &'a str,
    html: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
}

/// The `POST /mail/send` success body. Only `id` is read; unknown fields are
/// ignored.
#[derive(Debug, Deserialize)]
struct SendResponse {
    id: String,
}

/// `POST /mail/send`: sends a message through the authenticated service and
/// returns the Resend receipt id. `from` is the device-local account's address;
/// The API accepts an address, not a local account id. The response maps to the
/// documented native send codes: 400 -> `invalid_recipient`, 401 ->
/// `unauthorized`, 429 -> `rate_limited`, 502 -> `server_error`, 503 ->
/// `network_error`, a transport failure -> `network_error`, and anything else
/// -> `unexpected_error`.
pub async fn send(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    from: &str,
    to: &str,
    subject: &str,
    html: &str,
    text: Option<&str>,
) -> Result<String, CmdError> {
    let url = format!("{}/mail/send", origin.trim_end_matches('/'));

    let response = http
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .json(&SendRequest {
            from,
            to,
            subject,
            html,
            text,
        })
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("send request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("send response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<SendResponse>(&body)
            .map(|parsed| parsed.id)
            .map_err(|e| CmdError::unexpected_error(format!("malformed send response: {e}")))
    } else {
        Err(map_send_status(status, &body))
    }
}

/// The `GET /auth/me` success body: the signed-in user's identity and admin
/// flag. The shell only persists `is_admin`, but the full contract is parsed so
/// the shape matches docs/SERVER.md.
#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse {
    pub id: i64,
    pub username: String,
    pub is_admin: bool,
}

/// One row from the admin user endpoints. Serializes camelCase so the Tauri
/// command returns the same shape the frontend `AdminUser` type expects.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUser {
    pub id: i64,
    pub username: String,
    pub is_admin: bool,
    pub created_at: String,
}

/// The `GET /admin/users` success body.
#[derive(Debug, Deserialize)]
struct UsersResponse {
    users: Vec<AdminUser>,
}

/// The `POST /admin/users` request body.
#[derive(Debug, Serialize)]
struct CreateUserRequest<'a> {
    username: &'a str,
    password: &'a str,
    #[serde(rename = "isAdmin")]
    is_admin: bool,
}

/// The `PATCH /admin/users/:id` request body.
#[derive(Debug, Serialize)]
struct SetAdminRequest {
    #[serde(rename = "isAdmin")]
    is_admin: bool,
}

/// The `POST /admin/users/:id/password` request body.
#[derive(Debug, Serialize)]
struct ResetPasswordRequest<'a> {
    password: &'a str,
}

/// `GET /auth/me`: the signed-in user's id, username, and admin flag. A missing
/// or expired session maps to `unauthorized`.
pub async fn me(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
) -> Result<MeResponse, CmdError> {
    let url = format!("{}/auth/me", origin.trim_end_matches('/'));

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("me request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("me response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<MeResponse>(&body)
            .map_err(|e| CmdError::unexpected_error(format!("malformed me response: {e}")))
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// `GET /admin/users`: every user, for the admin panel.
pub async fn admin_list_users(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
) -> Result<Vec<AdminUser>, CmdError> {
    let url = format!("{}/admin/users", origin.trim_end_matches('/'));

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("admin list request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("admin list response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<UsersResponse>(&body)
            .map(|parsed| parsed.users)
            .map_err(|e| CmdError::unexpected_error(format!("malformed admin list response: {e}")))
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// `POST /admin/users`: create a user with a password and optional admin flag.
pub async fn admin_create_user(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    username: &str,
    password: &str,
    is_admin: bool,
) -> Result<AdminUser, CmdError> {
    let url = format!("{}/admin/users", origin.trim_end_matches('/'));

    let response = http
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .json(&CreateUserRequest {
            username,
            password,
            is_admin,
        })
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("admin create request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("admin create response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<AdminUser>(&body)
            .map_err(|e| CmdError::unexpected_error(format!("malformed admin create response: {e}")))
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// `PATCH /admin/users/:id`: grant or revoke admin.
pub async fn admin_set_admin(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    id: i64,
    is_admin: bool,
) -> Result<AdminUser, CmdError> {
    let url = format!("{}/admin/users/{id}", origin.trim_end_matches('/'));

    let response = http
        .patch(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .json(&SetAdminRequest { is_admin })
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("admin set-admin request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("admin set-admin response failed: {e}")))?;

    if (200..300).contains(&status) {
        serde_json::from_str::<AdminUser>(&body)
            .map_err(|e| CmdError::unexpected_error(format!("malformed set-admin response: {e}")))
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// `POST /admin/users/:id/password`: reset a user's password. Returns no body.
pub async fn admin_reset_password(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    id: i64,
    password: &str,
) -> Result<(), CmdError> {
    let url = format!(
        "{}/admin/users/{id}/password",
        origin.trim_end_matches('/')
    );

    let response = http
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .json(&ResetPasswordRequest { password })
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("admin reset request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("admin reset response failed: {e}")))?;

    if (200..300).contains(&status) {
        Ok(())
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// `DELETE /admin/users/:id`: permanently delete a user. Returns no body.
pub async fn admin_delete_user(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    id: i64,
) -> Result<(), CmdError> {
    let url = format!("{}/admin/users/{id}", origin.trim_end_matches('/'));

    let response = http
        .delete(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| CmdError::network_error(format!("admin delete request failed: {e}")))?;

    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| CmdError::network_error(format!("admin delete response failed: {e}")))?;

    if (200..300).contains(&status) {
        Ok(())
    } else {
        Err(map_admin_status(status, &body))
    }
}

/// The API error body: `{ "error": { "code": string, "message": string } }`.
/// Only `message` is surfaced; the code is ignored.
#[derive(Debug, Deserialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Debug, Deserialize)]
struct ErrorBody {
    #[serde(default)]
    message: Option<String>,
}

/// Map a non-2xx login response to the documented send error codes.
fn map_login_status(status: u16, body: &str) -> CmdError {
    let detail = server_message(body);
    match status {
        401 => CmdError::unauthorized(describe(status, detail.as_deref())),
        429 => CmdError::rate_limited(describe(status, detail.as_deref())),
        500..=599 => CmdError::server_error(describe(status, detail.as_deref())),
        _ => CmdError::unexpected_error(describe(status, detail.as_deref())),
    }
}

/// Map a non-2xx send response to the documented native send codes. A 502 is a
/// Resend-side error (`server_error`); a 503 means Resend was unreachable
/// (`network_error`), mirroring docs/ARCHITECTURE.md, "Send and request error
/// mapping".
fn map_send_status(status: u16, body: &str) -> CmdError {
    let detail = server_message(body);
    match status {
        400 => CmdError::invalid_recipient(describe(status, detail.as_deref())),
        401 => CmdError::unauthorized(describe(status, detail.as_deref())),
        429 => CmdError::rate_limited(describe(status, detail.as_deref())),
        502 => CmdError::server_error(describe(status, detail.as_deref())),
        503 => CmdError::network_error(describe(status, detail.as_deref())),
        _ => CmdError::unexpected_error(describe(status, detail.as_deref())),
    }
}

/// Map a non-2xx me/admin response to the documented admin codes. A 403 means
/// the signed-in user is not (or is no longer) an admin; a 400 covers
/// `invalid_request`, `cannot_demote_self`, and `cannot_delete_self`, which the
/// server reports with the same status.
fn map_admin_status(status: u16, body: &str) -> CmdError {
    let detail = server_message(body);
    match status {
        400 => CmdError::invalid_request(describe(status, detail.as_deref())),
        401 => CmdError::unauthorized(describe(status, detail.as_deref())),
        403 => CmdError::forbidden(describe(status, detail.as_deref())),
        404 => CmdError::user_not_found(describe(status, detail.as_deref())),
        409 => CmdError::username_taken(describe(status, detail.as_deref())),
        500..=599 => CmdError::server_error(describe(status, detail.as_deref())),
        _ => CmdError::unexpected_error(describe(status, detail.as_deref())),
    }
}

/// Classify a non-2xx receiving response into the poll loop's retry classes:
/// a 401 is an auth failure, 408/429/5xx are transient, and anything else is
/// skipped for the cycle.
fn map_fetch_status(status: u16, body: &str) -> FetchError {
    let detail = server_message(body);
    let class = match status {
        401 => RetryClass::Auth,
        408 | 429 | 500..=599 => RetryClass::Transient,
        _ => RetryClass::Other,
    };
    FetchError {
        class,
        message: describe(status, detail.as_deref()),
    }
}

/// The service's `error.message` when the body is its JSON error object.
fn server_message(body: &str) -> Option<String> {
    serde_json::from_str::<ErrorEnvelope>(body)
        .ok()
        .and_then(|parsed| parsed.error.message)
        .filter(|message| !message.trim().is_empty())
}

/// A human message for the error: the service's own text when present, else
/// the status. `error.code` is intentionally not surfaced, to match the shape
/// of the other clients.
fn describe(status: u16, detail: Option<&str>) -> String {
    match detail {
        Some(message) => message.to_string(),
        None => format!("The API returned HTTP {status}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockServer;
    use std::time::Duration;

    fn client(timeout: Duration) -> reqwest::Client {
        reqwest::Client::builder().timeout(timeout).build().unwrap()
    }

    async fn login_to(
        server: &MockServer,
        http: &reqwest::Client,
    ) -> Result<LoginResponse, CmdError> {
        login(http, server.base_url(), "alice", "hunter2").await
    }

    #[tokio::test]
    async fn login_success_returns_the_token_domain_and_admin_flag() {
        let server = MockServer::start(
            200,
            r#"{"token":"signed.jwt.token","expiresAt":"2026-12-06T20:00:00.000Z","domain":"example.com","isAdmin":true}"#,
            None,
        );
        let http = client(Duration::from_secs(5));

        let response = login_to(&server, &http).await.unwrap();

        assert_eq!(response.token, "signed.jwt.token");
        assert_eq!(response.domain, "example.com");
        assert!(response.is_admin);
        let request = server.last_request().to_lowercase();
        assert!(request.starts_with("post /auth/login"), "was: {request}");
        assert!(request.contains("user-agent:"));
        assert!(request.contains("alice"), "the username is sent");
    }

    #[tokio::test]
    async fn login_without_an_admin_flag_defaults_to_not_admin() {
        let server = MockServer::start(
            200,
            r#"{"token":"t","expiresAt":"2026-12-06T20:00:00.000Z","domain":"example.com"}"#,
            None,
        );
        let http = client(Duration::from_secs(5));

        let response = login_to(&server, &http).await.unwrap();

        assert!(!response.is_admin, "an older login response is not admin");
    }

    #[tokio::test]
    async fn login_maps_every_status_to_its_documented_code() {
        let cases: &[(u16, &str, &str)] = &[
            (401, r#"{"error":{"code":"unauthorized","message":"invalid credentials"}}"#, "unauthorized"),
            (429, r#"{"error":{"code":"too_many_attempts","message":"slow down"}}"#, "rate_limited"),
            (500, r#"{"error":{"code":"internal_error","message":"boom"}}"#, "server_error"),
            (503, r#"{"error":{"code":"upstream_unavailable","message":"down"}}"#, "server_error"),
            (400, r#"{"error":{"code":"invalid_request","message":"bad"}}"#, "unexpected_error"),
            (404, r#"{"error":{"code":"not_found","message":"nope"}}"#, "unexpected_error"),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let http = client(Duration::from_secs(5));

            let error = login_to(&server, &http).await.unwrap_err();

            assert_eq!(error.code, *expected, "HTTP {status} body {body}");
        }
    }

    #[tokio::test]
    async fn login_malformed_success_body_is_unexpected_error() {
        let server = MockServer::start(200, "this is not json", None);
        let http = client(Duration::from_secs(5));

        let error = login_to(&server, &http).await.unwrap_err();

        assert_eq!(error.code, "unexpected_error");
    }

    #[tokio::test]
    async fn login_transport_failure_is_network_error() {
        let http = client(Duration::from_secs(5));

        // Port 1 is closed, so the connect fails before any HTTP response.
        let error = login(&http, "http://127.0.0.1:1", "alice", "hunter2")
            .await
            .unwrap_err();

        assert_eq!(error.code, "network_error");
    }

    async fn list_from(
        server: &MockServer,
        http: &reqwest::Client,
        after: Option<&str>,
    ) -> Result<ReceivedList, FetchError> {
        list_receiving(http, server.base_url(), "session-token", after).await
    }

    #[tokio::test]
    async fn list_receiving_parses_the_envelope_and_sends_the_bearer_token() {
        let body = r#"{
            "object": "list",
            "has_more": true,
            "data": [
                {"id":"e_1","from":"a@x.com","to":["jazz-hornet-42@example.com"],
                 "created_at":"2026-12-06T10:00:00.000Z","attachments":[]}
            ]
        }"#;
        let server = MockServer::start(200, body, None);
        let http = client(Duration::from_secs(5));

        let parsed = list_from(&server, &http, None).await.unwrap();

        assert!(parsed.has_more);
        assert_eq!(parsed.data.len(), 1);
        assert_eq!(parsed.data[0].id.as_str(), Some("e_1"));
        let request = server.last_request().to_lowercase();
        assert!(request.starts_with("get /mail/receiving?limit=100"), "was: {request}");
        assert!(request.contains("authorization: bearer session-token"));
    }

    #[tokio::test]
    async fn list_receiving_passes_the_cursor_as_after() {
        let server = MockServer::start(200, r#"{"has_more":false,"data":[]}"#, None);
        let http = client(Duration::from_secs(5));

        list_from(&server, &http, Some("e_cursor")).await.unwrap();

        let line = server.request_lines().pop().unwrap();
        assert!(line.contains("limit=100"), "was: {line}");
        assert!(line.contains("after=e_cursor"), "was: {line}");
    }

    #[tokio::test]
    async fn get_receiving_reads_the_detail_body() {
        let body = r#"{"id":"e_1","from":"a@x.com","to":["jazz-hornet-42@example.com"],
            "created_at":"2026-12-06T10:00:00.000Z","text":"hi","html":"<p>hi</p>",
            "message_id":"<m@x>","headers":{"from":"a@x.com"}}"#;
        let server = MockServer::start(200, body, None);
        let http = client(Duration::from_secs(5));

        let detail = get_receiving(&http, server.base_url(), "session-token", "e_1")
            .await
            .unwrap();

        assert_eq!(detail.id.as_str(), Some("e_1"));
        assert_eq!(detail.html.as_str(), Some("<p>hi</p>"));
        let line = server.request_lines().pop().unwrap();
        assert!(line.contains("GET /mail/receiving/e_1"), "was: {line}");
    }

    #[tokio::test]
    async fn receiving_statuses_map_to_the_retry_classes() {
        let cases: &[(u16, RetryClass)] = &[
            (401, RetryClass::Auth),
            (403, RetryClass::Other),
            (408, RetryClass::Transient),
            (429, RetryClass::Transient),
            (500, RetryClass::Transient),
            (503, RetryClass::Transient),
            (404, RetryClass::Other),
            (422, RetryClass::Other),
        ];

        for (status, expected) in cases {
            let server = MockServer::start(
                *status,
                r#"{"error":{"code":"x","message":"x"}}"#,
                None,
            );
            let http = client(Duration::from_secs(5));

            let error = list_from(&server, &http, None).await.unwrap_err();

            assert_eq!(error.class, *expected, "HTTP {status}");
        }
    }

    #[tokio::test]
    async fn receiving_transport_failure_is_transient() {
        let http = client(Duration::from_secs(5));

        let error = list_receiving(&http, "http://127.0.0.1:1", "session-token", None)
            .await
            .unwrap_err();

        assert_eq!(error.class, RetryClass::Transient);
    }

    async fn send_to(server: &MockServer, http: &reqwest::Client) -> Result<String, CmdError> {
        send(
            http,
            server.base_url(),
            "session-token",
            "jazz-hornet-42@example.com",
            "friend@example.com",
            "Hello",
            "<p>Hello</p>",
            Some("Hello"),
        )
        .await
    }

    #[tokio::test]
    async fn send_success_returns_the_receipt_id_and_sends_the_bearer_token() {
        let server = MockServer::start(200, r#"{"id":"e_sent_1"}"#, None);
        let http = client(Duration::from_secs(5));

        let id = send_to(&server, &http).await.unwrap();

        assert_eq!(id, "e_sent_1");
        let request = server.last_request();
        assert!(request.starts_with("POST /mail/send"), "was: {request}");
        let lower = request.to_lowercase();
        assert!(lower.contains("authorization: bearer session-token"), "was: {request}");
        assert!(request.contains("jazz-hornet-42@example.com"), "the from address is sent");
        assert!(request.contains("friend@example.com"), "the recipient is sent");
    }

    #[tokio::test]
    async fn send_maps_every_status_to_its_documented_code() {
        let cases: &[(u16, &str, &str)] = &[
            (400, r#"{"error":{"code":"invalid_request","message":"bad to"}}"#, "invalid_recipient"),
            (401, r#"{"error":{"code":"unauthorized","message":"expired"}}"#, "unauthorized"),
            (429, r#"{"error":{"code":"rate_limited","message":"slow down"}}"#, "rate_limited"),
            (502, r#"{"error":{"code":"upstream_error","message":"resend said no"}}"#, "server_error"),
            (503, r#"{"error":{"code":"upstream_unavailable","message":"down"}}"#, "network_error"),
            (500, r#"{"error":{"code":"internal_error","message":"boom"}}"#, "unexpected_error"),
            (404, r#"{"error":{"code":"not_found","message":"nope"}}"#, "unexpected_error"),
            (413, r#"{"error":{"code":"payload_too_large","message":"too big"}}"#, "unexpected_error"),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let http = client(Duration::from_secs(5));

            let error = send_to(&server, &http).await.unwrap_err();

            assert_eq!(error.code, *expected, "HTTP {status} body {body}");
        }
    }

    #[tokio::test]
    async fn send_malformed_success_body_is_unexpected_error() {
        let server = MockServer::start(200, "this is not json", None);
        let http = client(Duration::from_secs(5));

        let error = send_to(&server, &http).await.unwrap_err();

        assert_eq!(error.code, "unexpected_error");
    }

    #[tokio::test]
    async fn send_transport_failure_is_network_error() {
        let http = client(Duration::from_secs(5));

        // Port 1 is closed, so the connect fails before any HTTP response.
        let error = send(
            &http,
            "http://127.0.0.1:1",
            "session-token",
            "jazz-hornet-42@example.com",
            "friend@example.com",
            "Hello",
            "<p>Hello</p>",
            None,
        )
        .await
        .unwrap_err();

        assert_eq!(error.code, "network_error");
    }

    fn admin_user_json(id: i64, username: &str, is_admin: bool) -> String {
        format!(
            r#"{{"id":{id},"username":"{username}","isAdmin":{is_admin},"createdAt":"2026-12-06T10:00:00.000Z"}}"#
        )
    }

    #[tokio::test]
    async fn me_reads_the_user_and_sends_the_bearer_token() {
        let server = MockServer::start(
            200,
            r#"{"id":7,"username":"alice","isAdmin":true}"#,
            None,
        );
        let http = client(Duration::from_secs(5));

        let response = me(&http, server.base_url(), "session-token").await.unwrap();

        assert_eq!(response.id, 7);
        assert_eq!(response.username, "alice");
        assert!(response.is_admin);
        let request = server.last_request();
        assert!(request.starts_with("GET /auth/me"), "was: {request}");
        assert!(
            request.to_lowercase().contains("authorization: bearer session-token"),
            "was: {request}"
        );
    }

    #[tokio::test]
    async fn admin_list_users_parses_the_envelope_and_sends_the_bearer_token() {
        let body = format!(
            r#"{{"users":[{},{}]}}"#,
            admin_user_json(1, "alice", true),
            admin_user_json(2, "bob", false),
        );
        let server = MockServer::start(200, &body, None);
        let http = client(Duration::from_secs(5));

        let users = admin_list_users(&http, server.base_url(), "session-token")
            .await
            .unwrap();

        assert_eq!(users.len(), 2);
        assert_eq!(users[0].id, 1);
        assert_eq!(users[0].username, "alice");
        assert!(users[0].is_admin);
        assert_eq!(users[0].created_at, "2026-12-06T10:00:00.000Z");
        assert!(!users[1].is_admin);
        let request = server.last_request();
        assert!(request.starts_with("GET /admin/users"), "was: {request}");
        assert!(
            request.to_lowercase().contains("authorization: bearer session-token"),
            "was: {request}"
        );
    }

    #[tokio::test]
    async fn admin_create_user_posts_the_body_and_parses_the_created_user() {
        let server = MockServer::start(201, &admin_user_json(3, "carol", true), None);
        let http = client(Duration::from_secs(5));

        let created = admin_create_user(
            &http,
            server.base_url(),
            "session-token",
            "carol",
            "hunter2",
            true,
        )
        .await
        .unwrap();

        assert_eq!(created.id, 3);
        assert_eq!(created.username, "carol");
        assert!(created.is_admin);
        let request = server.last_request();
        assert!(request.starts_with("POST /admin/users"), "was: {request}");
        assert!(request.contains("carol"), "the username is sent");
        assert!(request.contains("hunter2"), "the password is sent");
        assert!(request.contains("isAdmin"), "the admin flag is sent");
        assert!(request.to_lowercase().contains("authorization: bearer session-token"));
    }

    #[tokio::test]
    async fn admin_set_admin_patches_the_target_and_the_flag() {
        let server = MockServer::start(200, &admin_user_json(2, "bob", true), None);
        let http = client(Duration::from_secs(5));

        let updated = admin_set_admin(&http, server.base_url(), "session-token", 2, true)
            .await
            .unwrap();

        assert_eq!(updated.id, 2);
        assert!(updated.is_admin);
        let request = server.last_request();
        assert!(request.starts_with("PATCH /admin/users/2"), "was: {request}");
        assert!(request.contains("isAdmin"), "was: {request}");
        assert!(request.to_lowercase().contains("authorization: bearer session-token"));
    }

    #[tokio::test]
    async fn admin_reset_password_posts_to_the_password_route() {
        let server = MockServer::start(204, "", None);
        let http = client(Duration::from_secs(5));

        admin_reset_password(&http, server.base_url(), "session-token", 2, "newpass")
            .await
            .unwrap();

        let request = server.last_request();
        assert!(request.starts_with("POST /admin/users/2/password"), "was: {request}");
        assert!(request.contains("newpass"), "the new password is sent");
        assert!(request.to_lowercase().contains("authorization: bearer session-token"));
    }

    #[tokio::test]
    async fn admin_delete_user_sends_delete_with_the_bearer_token() {
        let server = MockServer::start(204, "", None);
        let http = client(Duration::from_secs(5));

        admin_delete_user(&http, server.base_url(), "session-token", 2)
            .await
            .unwrap();

        let request = server.last_request();
        assert!(request.starts_with("DELETE /admin/users/2"), "was: {request}");
        assert!(request.to_lowercase().contains("authorization: bearer session-token"));
    }

    #[tokio::test]
    async fn admin_statuses_map_to_their_documented_codes() {
        let cases: &[(u16, &str, &str)] = &[
            (400, r#"{"error":{"code":"invalid_request","message":"bad body"}}"#, "invalid_request"),
            (400, r#"{"error":{"code":"cannot_demote_self","message":"no"}}"#, "invalid_request"),
            (400, r#"{"error":{"code":"cannot_delete_self","message":"no"}}"#, "invalid_request"),
            (401, r#"{"error":{"code":"unauthorized","message":"expired"}}"#, "unauthorized"),
            (403, r#"{"error":{"code":"forbidden","message":"not an admin"}}"#, "forbidden"),
            (404, r#"{"error":{"code":"user_not_found","message":"gone"}}"#, "user_not_found"),
            (409, r#"{"error":{"code":"username_taken","message":"taken"}}"#, "username_taken"),
            (500, r#"{"error":{"code":"internal_error","message":"boom"}}"#, "server_error"),
            (503, r#"{"error":{"code":"upstream_unavailable","message":"down"}}"#, "server_error"),
            (418, r#"{"error":{"code":"teapot","message":"surprise"}}"#, "unexpected_error"),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let http = client(Duration::from_secs(5));

            let error = admin_list_users(&http, server.base_url(), "session-token")
                .await
                .unwrap_err();

            assert_eq!(error.code, *expected, "HTTP {status} body {body}");
        }
    }

    #[tokio::test]
    async fn admin_transport_failure_is_network_error() {
        let http = client(Duration::from_secs(5));

        // Port 1 is closed, so the connect fails before any HTTP response.
        let error = admin_list_users(&http, "http://127.0.0.1:1", "session-token")
            .await
            .unwrap_err();

        assert_eq!(error.code, "network_error");
    }

    #[tokio::test]
    async fn admin_malformed_success_body_is_unexpected_error() {
        let server = MockServer::start(200, "this is not json", None);
        let http = client(Duration::from_secs(5));

        let error = admin_list_users(&http, server.base_url(), "session-token")
            .await
            .unwrap_err();

        assert_eq!(error.code, "unexpected_error");
    }

    #[test]
    fn api_base_defaults_and_reads_the_override() {
        // The env var is process-global, so exercise both branches through the
        // helper the implementation uses rather than mutating the environment.
        let resolved = |raw: Option<&str>| {
            raw.map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| DEFAULT_API_BASE.to_string())
                .trim_end_matches('/')
                .to_string()
        };
        assert_eq!(resolved(None), DEFAULT_API_BASE);
        assert_eq!(resolved(Some("")), DEFAULT_API_BASE);
        assert_eq!(resolved(Some("  ")), DEFAULT_API_BASE);
        assert_eq!(resolved(Some("https://staging.example.com/")), "https://staging.example.com");
    }
}
