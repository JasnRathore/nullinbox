//! The Resend send client and the shared receiving wire types. Owns the send
//! wire format and has no state. See docs/ARCHITECTURE.md, "Resend client".
//!
//! This is a thin client over `reqwest` rather than the official `resend-rs`
//! SDK. The send path must read the raw HTTP status and error body to map each
//! condition to the documented error code, and the base URL must be injectable
//! so tests can point at a local mock server; the SDK hides both behind its own
//! error type and fixed endpoint. docs/_grounding.md explicitly permits a thin
//! `reqwest` client.
//!
//! Receiving no longer calls Resend directly: `hono.rs` proxies it through the
//! authenticated service, reusing the `ReceivedEmail`/`ReceivedList` shapes and
//! the `RetryClass`/`FetchError` classification defined here.

use serde::{Deserialize, Serialize};

use crate::error::CmdError;

/// The production Resend API base URL. `POST {base}/emails` sends mail.
pub const DEFAULT_BASE_URL: &str = "https://api.resend.com";

/// Sent on every request. Resend rejects a request without a `User-Agent` with
/// HTTP 403, so this header is required, not cosmetic.
const USER_AGENT: &str = concat!("nullinbox/", env!("CARGO_PKG_VERSION"));

/// The request body for `POST /emails`. `text` is omitted when absent.
#[derive(Debug, Serialize)]
pub struct SendEmailRequest<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub subject: &'a str,
    pub html: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<&'a str>,
}

/// A successful send response. Only `id` is read; unknown fields are ignored.
#[derive(Debug, Deserialize)]
struct SendEmailResponse {
    id: String,
}

/// The subset of Resend's error body the client reads. `message` carries the
/// domain-verification hint used for the 403 split; unknown fields are ignored.
#[derive(Debug, Deserialize)]
struct ApiErrorBody {
    #[serde(default)]
    message: Option<String>,
}

/// `POST /emails`. Returns the Resend message id, or a `CmdError` mapped from
/// the HTTP status and body exactly as docs/ARCHITECTURE.md, "Send and request
/// error mapping" requires. `base_url` is injectable so tests can use a mock
/// server. Every request carries `Authorization: Bearer <key>` and a
/// `User-Agent`.
pub async fn send_email(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    request: &SendEmailRequest<'_>,
) -> Result<String, CmdError> {
    let url = format!("{}/emails", base_url.trim_end_matches('/'));

    let response = http
        .post(url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("User-Agent", USER_AGENT)
        .json(request)
        .send()
        .await
        .map_err(map_transport_error)?;

    let status = response.status();
    let body = response.text().await.map_err(map_transport_error)?;

    if status.is_success() {
        return serde_json::from_str::<SendEmailResponse>(&body)
            .map(|parsed| parsed.id)
            .map_err(|e| CmdError::unexpected_error(format!("malformed send response: {e}")));
    }

    Err(map_error_status(status.as_u16(), &body))
}

// --- Receiving wire types --------------------------------------------------
//
// The poll loop receives through the Hono service (`hono.rs`), which proxies
// Resend. These shared types describe that wire explicitly: `ReceivedEmail` /
// `ReceivedList` are reused by `hono.rs`, and `RetryClass` / `FetchError`
// classify a failed request into the classes the poll loop acts on. See
// docs/ARCHITECTURE.md, "Polling loop" and "Wire shapes".

/// How the poll loop should react to a failed request. See
/// docs/ARCHITECTURE.md, "Polling loop", and docs/STATES.md, "Polling loop".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryClass {
    /// HTTP 401 or 403, or a 400/422 whose message names the API key: the key
    /// is bad or missing. Park in NeedsAttention.
    Auth,
    /// HTTP 408, 429, a 5xx, or a transport failure: retry on the next cycle.
    Transient,
    /// Any other non-2xx, or a malformed body: log and skip this cycle.
    Other,
}

/// A classified failure from a receiving request.
#[derive(Debug, Clone)]
pub struct FetchError {
    pub class: RetryClass,
    pub message: String,
}

impl FetchError {
    /// A timeout, a connection failure, a DNS error, or a malformed body: retry
    /// on the next cycle.
    pub fn transient(message: impl Into<String>) -> Self {
        Self {
            class: RetryClass::Transient,
            message: message.into(),
        }
    }

    /// A local failure that is not a documented retry class: log and skip this
    /// cycle.
    pub fn other(message: impl Into<String>) -> Self {
        Self {
            class: RetryClass::Other,
            message: message.into(),
        }
    }
}

/// A received email. Both receiving endpoints deserialize into this shape; the
/// detail endpoint adds `text`, `html`, `message_id`, and `headers`, which stay
/// `null` on a list entry. Fields are typed as `serde_json::Value` so a missing
/// or unexpectedly typed value never fails the whole response: `mail.rs`
/// validates the required fields and maps the rest. Unknown fields are ignored.
/// See docs/DATA_MODEL.md, "Resend to SQLite mapping".
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReceivedEmail {
    #[serde(default)]
    pub id: serde_json::Value,
    #[serde(default)]
    pub from: serde_json::Value,
    #[serde(default)]
    pub to: serde_json::Value,
    #[serde(default)]
    pub cc: serde_json::Value,
    #[serde(default)]
    pub bcc: serde_json::Value,
    #[serde(default)]
    pub subject: serde_json::Value,
    #[serde(default)]
    pub created_at: serde_json::Value,
    #[serde(default)]
    pub text: serde_json::Value,
    #[serde(default)]
    pub html: serde_json::Value,
    #[serde(default)]
    pub message_id: serde_json::Value,
    #[serde(default)]
    pub headers: serde_json::Value,
    #[serde(default)]
    pub attachments: serde_json::Value,
}

/// The list response's envelope. `object` and any other unknown fields are
/// ignored; `data` defaults to empty.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReceivedList {
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub data: Vec<ReceivedEmail>,
}

/// Map a non-2xx Resend response to the documented error code. See
/// docs/ARCHITECTURE.md, "Send and request error mapping".
fn map_error_status(status: u16, body: &str) -> CmdError {
    let detail = error_detail(body);
    match status {
        400 | 422 => CmdError::invalid_recipient(describe(status, detail.as_deref())),
        401 => CmdError::unauthorized(describe(status, detail.as_deref())),
        403 => {
            if detail.as_deref().is_some_and(is_domain_not_verified) {
                CmdError::domain_not_verified(describe(status, detail.as_deref()))
            } else {
                CmdError::unauthorized(describe(status, detail.as_deref()))
            }
        }
        408 => CmdError::network_error(describe(status, detail.as_deref())),
        429 => CmdError::rate_limited(describe(status, detail.as_deref())),
        500..=599 => CmdError::server_error(describe(status, detail.as_deref())),
        _ => CmdError::unexpected_error(describe(status, detail.as_deref())),
    }
}

/// A timeout, a connection failure, a DNS error, or a mid-body read failure
/// leaves no HTTP response, so all of them are network errors.
fn map_transport_error(error: reqwest::Error) -> CmdError {
    CmdError::network_error(format!("request failed: {error}"))
}

/// Read Resend's `message` field when the body is a JSON error object.
fn error_detail(body: &str) -> Option<String> {
    serde_json::from_str::<ApiErrorBody>(body)
        .ok()
        .and_then(|parsed| parsed.message)
        .filter(|message| !message.trim().is_empty())
}

/// A human message for the error: Resend's own text when present, else the
/// status.
fn describe(status: u16, detail: Option<&str>) -> String {
    match detail {
        Some(message) => message.to_string(),
        None => format!("Resend returned HTTP {status}"),
    }
}

/// A 403 means an unverified domain only when the body says so. Resend's error
/// text reads "The domain is not verified"; match that and the looser
/// domain+verification phrasing.
fn is_domain_not_verified(message: &str) -> bool {
    let message = message.to_lowercase();
    message.contains("not verified") || (message.contains("domain") && message.contains("verif"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockServer;
    use std::time::Duration;

    fn client(timeout: Duration) -> reqwest::Client {
        reqwest::Client::builder().timeout(timeout).build().unwrap()
    }

    async fn send_to(server: &MockServer, http: &reqwest::Client) -> Result<String, CmdError> {
        let request = SendEmailRequest {
            from: "jazz-hornet-42@example.com",
            to: "friend@example.com",
            subject: "Hello",
            html: "<p>Hello</p>",
            text: Some("Hello"),
        };
        send_email(http, server.base_url(), "re_test", &request).await
    }

    #[tokio::test]
    async fn success_returns_the_message_id() {
        let server = MockServer::start(200, r#"{"id":"e_abc123"}"#, None);
        let http = client(Duration::from_secs(5));

        let id = send_to(&server, &http).await.unwrap();

        assert_eq!(id, "e_abc123");
        assert_eq!(server.requests(), 1);
    }

    #[tokio::test]
    async fn every_status_maps_to_its_documented_code() {
        let cases: &[(u16, &str, &str)] = &[
            (400, r#"{"message":"Invalid to field"}"#, "invalid_recipient"),
            (422, r#"{"message":"validation_error"}"#, "invalid_recipient"),
            (401, r#"{"message":"Missing API key"}"#, "unauthorized"),
            (
                403,
                r#"{"message":"The domain is not verified"}"#,
                "domain_not_verified",
            ),
            (403, r#"{"message":"You do not have permission"}"#, "unauthorized"),
            (429, r#"{"message":"Too many requests"}"#, "rate_limited"),
            (408, r#"{"message":"Request timeout"}"#, "network_error"),
            (500, r#"{"message":"Internal error"}"#, "server_error"),
            (503, r#"{"message":"Service unavailable"}"#, "server_error"),
            (404, r#"{"message":"Not found"}"#, "unexpected_error"),
            (418, r#"{"message":"teapot"}"#, "unexpected_error"),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let http = client(Duration::from_secs(5));

            let error = send_to(&server, &http).await.unwrap_err();

            assert_eq!(error.code, *expected, "HTTP {status} body {body}");
        }
    }

    #[tokio::test]
    async fn malformed_success_body_is_unexpected_error() {
        let server = MockServer::start(200, "this is not json", None);
        let http = client(Duration::from_secs(5));

        let error = send_to(&server, &http).await.unwrap_err();

        assert_eq!(error.code, "unexpected_error");
    }

    #[tokio::test]
    async fn success_body_without_id_is_unexpected_error() {
        let server = MockServer::start(200, r#"{"object":"email"}"#, None);
        let http = client(Duration::from_secs(5));

        let error = send_to(&server, &http).await.unwrap_err();

        assert_eq!(error.code, "unexpected_error");
    }

    #[tokio::test]
    async fn timeout_is_network_error() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, Some(Duration::from_millis(800)));
        let http = client(Duration::from_millis(120));

        let error = send_to(&server, &http).await.unwrap_err();

        assert_eq!(error.code, "network_error");
    }

    #[tokio::test]
    async fn connection_failure_is_network_error() {
        let request = SendEmailRequest {
            from: "jazz-hornet-42@example.com",
            to: "friend@example.com",
            subject: "Hello",
            html: "<p>Hello</p>",
            text: None,
        };
        let http = client(Duration::from_secs(5));

        // Port 1 is closed, so the connect fails before any HTTP response.
        let error = send_email(&http, "http://127.0.0.1:1", "re_test", &request)
            .await
            .unwrap_err();

        assert_eq!(error.code, "network_error");
    }

    #[tokio::test]
    async fn sends_authorization_and_user_agent_headers() {
        let server = MockServer::start(200, r#"{"id":"e_1"}"#, None);
        let http = client(Duration::from_secs(5));

        send_to(&server, &http).await.unwrap();

        let request = server.last_request().to_lowercase();
        assert!(request.starts_with("post /emails"), "was: {request}");
        assert!(request.contains("authorization: bearer re_test"));
        assert!(request.contains("user-agent:"));
    }
}
