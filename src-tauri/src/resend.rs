//! The Resend API client. Owns the wire format and has no state. See
//! docs/ARCHITECTURE.md, "Resend client".
//!
//! This is a thin client over `reqwest` rather than the official `resend-rs`
//! SDK. The send path must read the raw HTTP status and error body to map each
//! condition to the documented error code, and the base URL must be injectable
//! so tests can point at a local mock server; the SDK hides both behind its own
//! error type and fixed endpoint. docs/_grounding.md explicitly permits a thin
//! `reqwest` client.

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

// --- Receiving -------------------------------------------------------------
//
// `GET /emails/receiving` (cursor paginated) and `GET /emails/receiving/{id}`.
// Failures are classified into the retry classes the poll loop acts on, rather
// than mapped to the send error codes. See docs/ARCHITECTURE.md, "Polling loop"
// and "Wire shapes".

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

/// A classified failure from a receiving request. `status` is absent for a
/// transport failure, which has no HTTP response.
#[derive(Debug, Clone)]
pub struct FetchError {
    pub class: RetryClass,
    pub status: Option<u16>,
    pub message: String,
}

impl FetchError {
    /// A timeout, a connection failure, a DNS error, or a malformed body: retry
    /// on the next cycle.
    pub fn transient(message: impl Into<String>) -> Self {
        Self {
            class: RetryClass::Transient,
            status: None,
            message: message.into(),
        }
    }

    /// A local failure that is not a documented retry class: log and skip this
    /// cycle.
    pub fn other(message: impl Into<String>) -> Self {
        Self {
            class: RetryClass::Other,
            status: None,
            message: message.into(),
        }
    }

    /// Classify a non-2xx response from its status and message. See
    /// `RetryClass`.
    fn from_status(status: u16, body: &str) -> Self {
        let detail = error_detail(body);
        let class = match status {
            401 | 403 => RetryClass::Auth,
            // Resend answers an invalid key on the receiving endpoint with
            // HTTP 400 and "API key is invalid" (a missing key says "Missing
            // API key"), not 401.
            400 | 422 if detail.as_deref().is_some_and(mentions_api_key) => RetryClass::Auth,
            408 | 429 | 500..=599 => RetryClass::Transient,
            _ => RetryClass::Other,
        };
        Self {
            class,
            status: Some(status),
            message: describe(status, detail.as_deref()),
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

/// `GET /emails/receiving?limit=100&after=<cursor>`, newest first. The optional
/// `to` filter is deliberately not sent: minted addresses are matched
/// case-insensitively client-side. `after` is omitted on the first page.
pub async fn list_received(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    after: Option<&str>,
) -> Result<ReceivedList, FetchError> {
    let mut url = format!("{}/emails/receiving?limit=100", base_url.trim_end_matches('/'));
    if let Some(cursor) = after {
        url.push_str("&after=");
        url.push_str(cursor);
    }

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| FetchError::transient(format!("list received failed: {e}")))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| FetchError::transient(format!("list received body failed: {e}")))?;

    if status.is_success() {
        serde_json::from_str::<ReceivedList>(&body)
            .map_err(|e| FetchError::transient(format!("malformed list response: {e}")))
    } else {
        Err(FetchError::from_status(status.as_u16(), &body))
    }
}

/// `GET /emails/receiving/{id}`: the full message, including body, headers, and
/// attachments.
pub async fn get_received(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    id: &str,
) -> Result<ReceivedEmail, FetchError> {
    let url = format!("{}/emails/receiving/{id}", base_url.trim_end_matches('/'));

    let response = http
        .get(url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| FetchError::transient(format!("get received failed: {e}")))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| FetchError::transient(format!("get received body failed: {e}")))?;

    if status.is_success() {
        serde_json::from_str::<ReceivedEmail>(&body)
            .map_err(|e| FetchError::transient(format!("malformed received response: {e}")))
    } else {
        Err(FetchError::from_status(status.as_u16(), &body))
    }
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

/// Whether an error message names the API key, which marks a 400/422 as an
/// auth failure rather than a bad request. Resend says "API key is invalid"
/// and "Missing API key".
pub(crate) fn mentions_api_key(message: &str) -> bool {
    message.to_lowercase().contains("api key")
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

    // --- Receiving ----------------------------------------------------------

    async fn list_from(server: &MockServer, http: &reqwest::Client, after: Option<&str>) -> Result<ReceivedList, FetchError> {
        list_received(http, server.base_url(), "re_test", after).await
    }

    #[tokio::test]
    async fn list_received_parses_the_envelope_and_ignores_unknown_fields() {
        let body = r#"{
            "object": "list",
            "has_more": true,
            "unknown": 1,
            "data": [
                {"id":"e_1","from":"a@x.com","to":["jazz-hornet-42@example.com"],
                 "cc":[], "bcc":[], "subject":"Hi",
                 "created_at":"2026-12-06T10:00:00.000Z",
                 "attachments":[{"id":"att_1","filename":"a.pdf"}]}
            ]
        }"#;
        let server = MockServer::start(200, body, None);
        let http = client(Duration::from_secs(5));

        let parsed = list_from(&server, &http, None).await.unwrap();

        assert!(parsed.has_more);
        assert_eq!(parsed.data.len(), 1);
        assert_eq!(parsed.data[0].id.as_str(), Some("e_1"));
        assert_eq!(
            parsed.data[0].to.as_array().map(Vec::len),
            Some(1)
        );
    }

    #[tokio::test]
    async fn list_received_passes_the_cursor_as_after() {
        let server = MockServer::start(200, r#"{"has_more":false,"data":[]}"#, None);
        let http = client(Duration::from_secs(5));

        list_from(&server, &http, Some("e_cursor")).await.unwrap();

        let line = server.request_lines().pop().unwrap();
        assert!(line.contains("limit=100"), "was: {line}");
        assert!(line.contains("after=e_cursor"), "was: {line}");
    }

    #[tokio::test]
    async fn get_received_reads_the_detail_body() {
        let body = r#"{"id":"e_1","from":"a@x.com","to":["jazz-hornet-42@example.com"],
            "created_at":"2026-12-06T10:00:00.000Z","text":"hi","html":"<p>hi</p>",
            "message_id":"<m@x>","headers":{"from":"a@x.com"}}"#;
        let server = MockServer::start(200, body, None);
        let http = client(Duration::from_secs(5));

        let detail = get_received(&http, server.base_url(), "re_test", "e_1")
            .await
            .unwrap();

        assert_eq!(detail.id.as_str(), Some("e_1"));
        assert_eq!(detail.html.as_str(), Some("<p>hi</p>"));
        assert!(server.request_lines().pop().unwrap().contains("GET /emails/receiving/e_1"));
    }

    #[tokio::test]
    async fn receive_statuses_map_to_the_retry_classes() {
        let cases: &[(u16, RetryClass)] = &[
            (401, RetryClass::Auth),
            (403, RetryClass::Auth),
            (408, RetryClass::Transient),
            (429, RetryClass::Transient),
            (500, RetryClass::Transient),
            (503, RetryClass::Transient),
            (404, RetryClass::Other),
            (422, RetryClass::Other),
        ];

        for (status, expected) in cases {
            let server = MockServer::start(*status, r#"{"message":"x"}"#, None);
            let http = client(Duration::from_secs(5));

            let error = list_from(&server, &http, None).await.unwrap_err();

            assert_eq!(error.class, *expected, "HTTP {status}");
            assert_eq!(error.status, Some(*status));
        }
    }

    #[tokio::test]
    async fn receive_bad_key_messages_park_even_on_a_400_or_422() {
        let cases: &[(u16, &str, RetryClass)] = &[
            (
                400,
                r#"{"statusCode":400,"message":"API key is invalid","name":"validation_error"}"#,
                RetryClass::Auth,
            ),
            (422, r#"{"message":"Missing API key"}"#, RetryClass::Auth),
            (
                400,
                r#"{"message":"Invalid after cursor"}"#,
                RetryClass::Other,
            ),
        ];

        for (status, body, expected) in cases {
            let server = MockServer::start(*status, body, None);
            let http = client(Duration::from_secs(5));

            let error = list_from(&server, &http, None).await.unwrap_err();

            assert_eq!(error.class, *expected, "HTTP {status} body {body}");
            assert_eq!(error.status, Some(*status));
        }
    }

    #[tokio::test]
    async fn receive_connection_failure_is_transient() {
        let http = client(Duration::from_secs(5));

        let error = list_received(&http, "http://127.0.0.1:1", "re_test", None)
            .await
            .unwrap_err();

        assert_eq!(error.class, RetryClass::Transient);
    }
}
