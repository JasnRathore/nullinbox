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

    pub fn invalid_api_key(message: impl Into<String>) -> Self {
        Self::new("invalid_api_key", message)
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
}

impl std::fmt::Display for CmdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CmdError {}
