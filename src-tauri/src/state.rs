use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

use crate::config::Config;
use crate::resend;

/// Shared application state. Owns the single SQLite connection, the effective
/// config, and the reusable Resend HTTP client. The API key is not held here;
/// `send.rs` reads it from the effective config at call time. See
/// docs/ARCHITECTURE.md, "One owner per state".
///
/// The poll loop's single-flight flag and its NeedsAttention pause live here,
/// so both the timer and `poll_now` see the same state. See
/// docs/ARCHITECTURE.md, "Polling loop".
pub struct AppState {
    pub db: Mutex<Connection>,
    pub config: Mutex<Config>,
    pub http: reqwest::Client,
    pub resend_base_url: String,
    /// True while one poll is in flight; a trigger is coalesced into it.
    poll_running: AtomicBool,
    /// True while parked in NeedsAttention after a 401 or 403.
    poll_paused: AtomicBool,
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
            poll_running: AtomicBool::new(false),
            poll_paused: AtomicBool::new(false),
        }
    }

    /// Whether an effective API key and domain are configured.
    pub fn is_configured(&self) -> bool {
        self.config
            .lock()
            .map(|cfg| cfg.is_configured())
            .unwrap_or(false)
    }

    /// Claim the single-flight slot. Returns false when a poll is already in
    /// flight, so the caller coalesces into it.
    pub fn try_begin_poll(&self) -> bool {
        self.poll_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    /// Release the single-flight slot.
    pub fn end_poll(&self) {
        self.poll_running.store(false, Ordering::SeqCst);
    }

    /// Whether the loop is parked in NeedsAttention.
    pub fn is_paused(&self) -> bool {
        self.poll_paused.load(Ordering::SeqCst)
    }

    /// Park the loop in NeedsAttention after a 401 or 403.
    pub fn pause_polling(&self) {
        self.poll_paused.store(true, Ordering::SeqCst);
    }

    /// Clear the NeedsAttention pause. Called on a successful cycle and by
    /// `save_config`.
    pub fn resume_polling(&self) {
        self.poll_paused.store(false, Ordering::SeqCst);
    }
}
