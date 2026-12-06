use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

use crate::config::Config;
use crate::resend;

/// Shared application state. Owns the single SQLite connection, the effective
/// config, and the reusable Resend HTTP client. The API key is not held here;
/// `send.rs` reads it from the effective config at call time. See
/// docs/ARCHITECTURE.md, "One owner per state".
pub struct AppState {
    pub db: Mutex<Connection>,
    pub config: Mutex<Config>,
    pub http: reqwest::Client,
    pub resend_base_url: String,
}

impl AppState {
    pub fn new(db: Connection, config: Config) -> Self {
        Self::with_resend_base_url(db, config, resend::DEFAULT_BASE_URL.to_string())
    }

    /// Build state whose Resend client points at `base_url`. Production uses the
    /// default; tests point this at a local mock server.
    pub fn with_resend_base_url(db: Connection, config: Config, base_url: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("build the resend http client");
        Self {
            db: Mutex::new(db),
            config: Mutex::new(config),
            http,
            resend_base_url: base_url,
        }
    }
}
