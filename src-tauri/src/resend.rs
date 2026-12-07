//! The shared receiving wire types. Sending now runs through the authenticated
//! Hono service (`hono.rs`), so this module no longer talks to Resend directly;
//! it owns the wire shapes and the failure classification that the Hono
//! receiving client and the poll loop reuse.
//!
//! `ReceivedEmail` / `ReceivedList` describe the receiving wire explicitly, and
//! `RetryClass` / `FetchError` classify a failed request into the classes the
//! poll loop acts on. See docs/ARCHITECTURE.md, "Polling loop" and "Wire
//! shapes", and docs/DATA_MODEL.md, "Resend to SQLite mapping".

use serde::Deserialize;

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
