use std::sync::Mutex;

use rusqlite::Connection;

use crate::config::Config;

/// Shared application state. Owns the single SQLite connection and the effective
/// config. The Resend client joins here in a later slice. See docs/ARCHITECTURE.md,
/// "One owner per state".
pub struct AppState {
    pub db: Mutex<Connection>,
    pub config: Mutex<Config>,
}

impl AppState {
    pub fn new(db: Connection, config: Config) -> Self {
        Self {
            db: Mutex::new(db),
            config: Mutex::new(config),
        }
    }
}
