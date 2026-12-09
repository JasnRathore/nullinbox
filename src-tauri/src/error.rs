use serde::Serialize;

/// The wire shape every command returns on failure.
///
/// Serializes to `{ code, message }`, so a failed `invoke` rejects with that
/// object. See docs/ARCHITECTURE.md, "Command error codes".
#[derive(Debug, Clone, Serialize)]
pub struct CmdError {
    pub code: String,
    pub message: String,
}

impl CmdError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn database(message: impl Into<String>) -> Self {
        Self::new("database_error", message)
    }

    pub fn config(message: impl Into<String>) -> Self {
        Self::new("config_error", message)
    }

    pub fn migration(message: impl Into<String>) -> Self {
        Self::new("migration_error", message)
    }

    pub fn invalid_domain(message: impl Into<String>) -> Self {
        Self::new("invalid_domain", message)
    }

    pub fn invalid_theme(message: impl Into<String>) -> Self {
        Self::new("invalid_theme", message)
    }

    pub fn account_not_found(message: impl Into<String>) -> Self {
        Self::new("account_not_found", message)
    }

    pub fn mint_collision(message: impl Into<String>) -> Self {
        Self::new("mint_collision", message)
    }

    pub fn message_not_found(message: impl Into<String>) -> Self {
        Self::new("message_not_found", message)
    }

    // The admin error codes. See docs/SERVER.md for the service contract each
    // one covers.

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new("forbidden", message)
    }

    pub fn user_not_found(message: impl Into<String>) -> Self {
        Self::new("user_not_found", message)
    }

    pub fn username_taken(message: impl Into<String>) -> Self {
        Self::new("username_taken", message)
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new("invalid_request", message)
    }

    // The send error codes. See docs/ARCHITECTURE.md, "Send and request error
    // mapping", for the exact condition each one covers.

    pub fn invalid_recipient(message: impl Into<String>) -> Self {
        Self::new("invalid_recipient", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new("unauthorized", message)
    }

    pub fn rate_limited(message: impl Into<String>) -> Self {
        Self::new("rate_limited", message)
    }

    pub fn network_error(message: impl Into<String>) -> Self {
        Self::new("network_error", message)
    }

    pub fn server_error(message: impl Into<String>) -> Self {
        Self::new("server_error", message)
    }

    pub fn unexpected_error(message: impl Into<String>) -> Self {
        Self::new("unexpected_error", message)
    }
}

impl std::fmt::Display for CmdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CmdError {}
