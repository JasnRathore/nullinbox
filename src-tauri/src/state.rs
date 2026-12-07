use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

use crate::config::Config;
use crate::error::CmdError;
use crate::hono;
use crate::resend;
use crate::session::SessionStore;
#[cfg(test)]
use crate::session::InMemorySessionStore;

/// Shared application state. Owns the single SQLite connection, the effective
/// config, the reusable HTTP client, and the signed session token. The API key
/// for the legacy send path is not held here; `send.rs` reads it from the
/// effective config at call time. The session token is the only credential held
/// for the Hono receive path. See docs/ARCHITECTURE.md, "One owner per state"
/// and "Authentication flow".
///
/// The poll loop's single-flight flag and its NeedsAttention pause live here,
/// so both the timer and `poll_now` see the same state. See
/// docs/ARCHITECTURE.md, "Polling loop".
pub struct AppState {
    pub db: Mutex<Connection>,
    pub config: Mutex<Config>,
    pub http: reqwest::Client,
    pub resend_base_url: String,
    /// The Hono origin used by the login and receiving paths.
    pub hono_origin: String,
    /// The signed session token, mirrored from the session store. Never the
    /// password.
    session_token: Mutex<Option<String>>,
    /// Where the session token is persisted. The keyring in production; an
    /// in-memory store in tests.
    session_store: Box<dyn SessionStore>,
    /// True while one poll is in flight; a trigger is coalesced into it.
    poll_running: AtomicBool,
    /// True while parked in NeedsAttention after an auth failure.
    poll_paused: AtomicBool,
}

impl AppState {
    /// In-memory session store, for tests. Production uses
    /// [`AppState::with_session_store`] with the OS credential store.
    #[cfg(test)]
    pub fn new(db: Connection, config: Config) -> Self {
        Self::with_session_store(db, config, Box::new(InMemorySessionStore::new()))
    }

    /// Build state whose Resend client points at `base_url`. Tests point this
    /// at a local mock server. The Hono origin comes from `HONO_ORIGIN`/the
    /// default and the session store is in memory.
    #[cfg(test)]
    pub fn with_resend_base_url(db: Connection, config: Config, base_url: String) -> Self {
        Self::with_stores(
            db,
            config,
            base_url,
            hono::origin(),
            Box::new(InMemorySessionStore::new()),
        )
    }

    /// Build state whose Hono origin points at `origin`, for tests that exercise
    /// the login and receiving paths against a local mock server.
    #[cfg(test)]
    pub fn with_hono_origin(db: Connection, config: Config, origin: String) -> Self {
        Self::with_stores(
            db,
            config,
            resend::DEFAULT_BASE_URL.to_string(),
            origin,
            Box::new(InMemorySessionStore::new()),
        )
    }

    /// Build production state with the OS credential store. The caller loads any
    /// stored token and calls [`AppState::restore_session`] before use.
    pub fn with_session_store(
        db: Connection,
        config: Config,
        session_store: Box<dyn SessionStore>,
    ) -> Self {
        Self::with_stores(
            db,
            config,
            resend::DEFAULT_BASE_URL.to_string(),
            hono::origin(),
            session_store,
        )
    }

    /// The full constructor: every injectable piece of state is supplied here,
    /// and the other constructors fill in the production or test defaults.
    pub fn with_stores(
        db: Connection,
        config: Config,
        resend_base_url: String,
        hono_origin: String,
        session_store: Box<dyn SessionStore>,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("build the http client");
        Self {
            db: Mutex::new(db),
            config: Mutex::new(config),
            http,
            resend_base_url,
            hono_origin,
            session_token: Mutex::new(None),
            session_store,
            poll_running: AtomicBool::new(false),
            poll_paused: AtomicBool::new(false),
        }
    }

    /// The signed session token, if any. `None` means unauthenticated.
    pub fn token(&self) -> Option<String> {
        self.session_token.lock().ok().and_then(|token| token.clone())
    }

    /// Set the in-memory token without touching the session store. Used at
    /// startup to restore a token the store already holds.
    pub fn restore_session(&self, token: String) {
        if let Ok(mut slot) = self.session_token.lock() {
            *slot = Some(token);
        }
    }

    /// Persist the token to the session store, then mirror it in memory. A store
    /// failure leaves the session unset.
    pub fn set_session(&self, token: String) -> Result<(), CmdError> {
        self.session_store.save(&token)?;
        let mut slot = self
            .session_token
            .lock()
            .map_err(|_| CmdError::unexpected_error("session lock poisoned"))?;
        *slot = Some(token);
        Ok(())
    }

    /// Delete the stored token and clear the in-memory token. The store is
    /// cleared even if the in-memory lock is poisoned, and vice versa.
    pub fn clear_session(&self) -> Result<(), CmdError> {
        let result = self.session_store.delete();
        if let Ok(mut slot) = self.session_token.lock() {
            *slot = None;
        }
        result
    }

    /// Whether a session token is present. The receive path gates on this.
    pub fn is_authenticated(&self) -> bool {
        self.session_token
            .lock()
            .map(|token| token.is_some())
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

    /// Park the loop in NeedsAttention after an auth failure (a 401).
    pub fn pause_polling(&self) {
        self.poll_paused.store(true, Ordering::SeqCst);
    }

    /// Clear the NeedsAttention pause. Called on a successful cycle and by
    /// `save_config`.
    pub fn resume_polling(&self) {
        self.poll_paused.store(false, Ordering::SeqCst);
    }
}
