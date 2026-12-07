use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::error::CmdError;
use crate::state::AppState;

/// Where the effective API key and domain come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConfigSource {
    Env,
    Sqlite,
}

/// The persisted appearance setting. `System` follows the OS, `Light` and
/// `Dark` override it. See docs/DESIGN.md decision 14.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

impl Theme {
    /// Parse a stored or incoming theme value. Anything other than the three
    /// documented values is rejected with `invalid_theme`.
    pub fn parse(raw: &str) -> Result<Self, CmdError> {
        match raw {
            "system" => Ok(Theme::System),
            "light" => Ok(Theme::Light),
            "dark" => Ok(Theme::Dark),
            other => Err(CmdError::invalid_theme(format!("unknown theme: {other}"))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Theme::System => "system",
            Theme::Light => "light",
            Theme::Dark => "dark",
        }
    }
}

/// The effective config. `stored_*` mirror the `config` table; `env_*` are set
/// only when both `RESEND_KEY` and `DOMAIN` are present and valid. The effective
/// values come from the environment when the override is active, else from the
/// stored values. See docs/ARCHITECTURE.md, "Configuration precedence".
#[derive(Debug, Clone)]
pub struct Config {
    pub stored_api_key: Option<String>,
    pub stored_domain: Option<String>,
    pub env_api_key: Option<String>,
    pub env_domain: Option<String>,
    pub theme: Theme,
}

/// The payload of `get_settings`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: Theme,
}

impl Config {
    pub fn source(&self) -> ConfigSource {
        if self.env_api_key.is_some() && self.env_domain.is_some() {
            ConfigSource::Env
        } else {
            ConfigSource::Sqlite
        }
    }

    pub fn api_key(&self) -> Option<&str> {
        match self.source() {
            ConfigSource::Env => self.env_api_key.as_deref(),
            ConfigSource::Sqlite => self.stored_api_key.as_deref(),
        }
    }

    pub fn domain(&self) -> Option<&str> {
        match self.source() {
            ConfigSource::Env => self.env_domain.as_deref(),
            ConfigSource::Sqlite => self.stored_domain.as_deref(),
        }
    }

    pub fn is_configured(&self) -> bool {
        self.api_key().is_some() && self.domain().is_some()
    }
}

/// The payload of `get_setup_status`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub configured: bool,
    pub domain: Option<String>,
    pub config_source: ConfigSource,
}

/// The payload of `get_auth_status` and `login`. `domain` is the effective mail
/// domain, set from the login response.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub authenticated: bool,
    pub domain: Option<String>,
}

/// Build the effective config at startup: read the stored values from the
/// `config` table, then layer the environment override on top.
pub fn init_config(conn: &Connection) -> Result<Config, CmdError> {
    let theme = read_value(conn, "theme")?
        .as_deref()
        .and_then(|raw| Theme::parse(raw).ok())
        .unwrap_or_default();
    Ok(Config {
        stored_api_key: read_value(conn, "api_key")?,
        stored_domain: read_value(conn, "domain")?,
        env_api_key: validated_env_api_key(),
        env_domain: validated_env_domain(),
        theme,
    })
}

/// Read the persisted appearance setting. Defaults to `system`.
pub fn get_settings(state: &AppState) -> Result<Settings, CmdError> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    Ok(Settings { theme: cfg.theme })
}

/// Validate and persist the appearance setting, then update the in-memory
/// config. An unknown value is rejected with `invalid_theme`.
pub fn set_theme(state: &AppState, raw: &str) -> Result<(), CmdError> {
    let theme = Theme::parse(raw)?;

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        write_value(&conn, "theme", theme.as_str())?;
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    cfg.theme = theme;
    Ok(())
}

pub fn setup_status(state: &AppState) -> Result<SetupStatus, CmdError> {
    let cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    Ok(SetupStatus {
        configured: cfg.is_configured(),
        domain: cfg.domain().map(str::to_string),
        config_source: cfg.source(),
    })
}

/// Whether a session is active and the effective mail domain. See
/// docs/ARCHITECTURE.md, "Authentication flow".
pub fn auth_status(state: &AppState) -> Result<AuthStatus, CmdError> {
    let domain = {
        let cfg = state
            .config
            .lock()
            .map_err(|_| CmdError::database("config lock poisoned"))?;
        cfg.domain().map(str::to_string)
    };
    Ok(AuthStatus {
        authenticated: state.is_authenticated(),
        domain,
    })
}

/// Persist the login domain to the `config` table and the in-memory config, so
/// the existing account-minting path can use it. See docs/ARCHITECTURE.md,
/// "Client integration".
pub fn set_domain(state: &AppState, domain: String) -> Result<(), CmdError> {
    let domain = validate_domain(&domain)?;

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        write_value(&conn, "domain", &domain)?;
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    cfg.stored_domain = Some(domain);
    Ok(())
}

/// Log out: delete the stored session token and clear the in-memory session.
/// Accounts, messages, and the stored domain are left untouched, so the mail
/// list survives the next login. See docs/ARCHITECTURE.md, "Authentication
/// flow".
pub fn logout(state: &AppState) -> Result<(), CmdError> {
    state.clear_session()?;
    state.resume_polling();
    Ok(())
}

/// Validate and persist the API key and domain, then update the in-memory
/// effective config. Under an active `.env` override the effective values do not
/// change; the stored values become effective once the override is removed.
pub fn save_config(state: &AppState, api_key: String, domain: String) -> Result<(), CmdError> {
    let api_key = validate_api_key(&api_key)?;
    let domain = validate_domain(&domain)?;

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| CmdError::config(format!("begin config write: {e}")))?;
        write_value(&tx, "api_key", &api_key)?;
        write_value(&tx, "domain", &domain)?;
        tx.commit()
            .map_err(|e| CmdError::config(format!("commit config write: {e}")))?;
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    cfg.stored_api_key = Some(api_key);
    cfg.stored_domain = Some(domain);
    // Saving settings clears any NeedsAttention pause; the command wrapper then
    // triggers an immediate poll. See docs/ARCHITECTURE.md, "Tauri command
    // surface".
    drop(cfg);
    state.resume_polling();
    Ok(())
}

fn read_value(conn: &Connection, key: &str) -> Result<Option<String>, CmdError> {
    conn.query_row("SELECT value FROM config WHERE key = ?1", [key], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .map_err(|e| CmdError::database(format!("read config {key}: {e}")))
}

fn write_value(conn: &Connection, key: &str, value: &str) -> Result<(), CmdError> {
    conn.execute(
        "INSERT INTO config (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![key, value],
    )
    .map_err(|e| CmdError::config(format!("write config {key}: {e}")))?;
    Ok(())
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn validated_env_api_key() -> Option<String> {
    let raw = env_value("RESEND_KEY")?;
    match validate_api_key(&raw) {
        Ok(key) => Some(key),
        Err(e) => {
            eprintln!("nullinbox: ignoring RESEND_KEY: {}", e.message);
            None
        }
    }
}

fn validated_env_domain() -> Option<String> {
    let raw = env_value("DOMAIN")?;
    match validate_domain(&raw) {
        Ok(domain) => Some(domain),
        Err(e) => {
            eprintln!("nullinbox: ignoring DOMAIN: {}", e.message);
            None
        }
    }
}

/// A key must be non-empty, contain no whitespace, and start with `re_`.
pub fn validate_api_key(raw: &str) -> Result<String, CmdError> {
    let key = raw.trim();
    if key.is_empty() {
        return Err(CmdError::invalid_api_key("API key is empty"));
    }
    if key.chars().any(char::is_whitespace) {
        return Err(CmdError::invalid_api_key("API key must not contain whitespace"));
    }
    if !key.starts_with("re_") {
        return Err(CmdError::invalid_api_key("API key must start with re_"));
    }
    Ok(key.to_string())
}

/// Trim, strip one trailing dot, lowercase, then validate as a DNS name:
/// at least one dot, labels of 1..=63 ASCII letters/digits/hyphens with no
/// leading or trailing hyphen, and a total length of at most 253. This matches
/// the regular expression and length rule in docs/DESIGN.md, decision 5.
pub fn validate_domain(raw: &str) -> Result<String, CmdError> {
    let trimmed = raw.trim();
    let trimmed = trimmed.strip_suffix('.').unwrap_or(trimmed);
    let domain = trimmed.to_lowercase();

    if domain.is_empty() {
        return Err(CmdError::invalid_domain("Domain is empty"));
    }
    if !domain.is_ascii() {
        return Err(CmdError::invalid_domain(
            "Domain must be ASCII (punycode for internationalized names)",
        ));
    }
    if domain.len() > 253 {
        return Err(CmdError::invalid_domain("Domain is longer than 253 characters"));
    }

    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 {
        return Err(CmdError::invalid_domain("Domain must contain at least one dot"));
    }
    for label in labels {
        if label.is_empty() {
            return Err(CmdError::invalid_domain("Domain has an empty label"));
        }
        if label.len() > 63 {
            return Err(CmdError::invalid_domain("Domain label is longer than 63 characters"));
        }
        if label.starts_with('-') || label.ends_with('-') {
            return Err(CmdError::invalid_domain(
                "Domain label must not start or end with a hyphen",
            ));
        }
        if !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(CmdError::invalid_domain("Domain label contains invalid characters"));
        }
    }

    Ok(domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_valid_examples() {
        assert_eq!(validate_domain("Example.COM").unwrap(), "example.com");
        assert_eq!(validate_domain("  example.com.  ").unwrap(), "example.com");
        assert_eq!(validate_domain("inbound.example.com").unwrap(), "inbound.example.com");
        assert_eq!(validate_domain("a-b.co").unwrap(), "a-b.co");
    }

    #[test]
    fn domain_invalid_examples() {
        assert!(validate_domain("").is_err());
        assert!(validate_domain("example").is_err()); // no dot
        assert!(validate_domain("example.").is_err());
        assert!(validate_domain(".example.com").is_err()); // empty label
        assert!(validate_domain("exa mple.com").is_err()); // space
        assert!(validate_domain("exa_mple.com").is_err()); // underscore
        assert!(validate_domain("-example.com").is_err());
        assert!(validate_domain("example-.com").is_err());
        assert!(validate_domain("exämple.com").is_err()); // non-ASCII
        assert!(validate_domain(&("a".repeat(64) + ".com")).is_err());
    }

    #[test]
    fn api_key_examples() {
        assert_eq!(validate_api_key("  re_abc123  ").unwrap(), "re_abc123");
        assert!(validate_api_key("").is_err());
        assert!(validate_api_key("abc").is_err());
        assert!(validate_api_key("re_ab c").is_err());
    }

    fn empty_config() -> Config {
        Config {
            stored_api_key: None,
            stored_domain: None,
            env_api_key: None,
            env_domain: None,
            theme: Theme::System,
        }
    }

    #[test]
    fn theme_values_serialize_and_validate() {
        assert_eq!(Theme::parse("system").unwrap(), Theme::System);
        assert_eq!(Theme::parse("light").unwrap(), Theme::Light);
        assert_eq!(Theme::parse("dark").unwrap(), Theme::Dark);

        for invalid in ["", "sepia", "Dark", " auto "] {
            let err = Theme::parse(invalid).unwrap_err();
            assert_eq!(err.code, "invalid_theme", "value {invalid:?}");
        }

        assert_eq!(serde_json::to_string(&Theme::System).unwrap(), "\"system\"");
        assert_eq!(serde_json::to_string(&Theme::Light).unwrap(), "\"light\"");
        assert_eq!(serde_json::to_string(&Theme::Dark).unwrap(), "\"dark\"");
    }

    #[test]
    fn theme_persists_and_survives_reload() {
        let path = std::env::temp_dir().join(format!("nullinbox-theme-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        // The default is system before anything is stored.
        assert_eq!(get_settings(&state).unwrap().theme, Theme::System);
        assert_eq!(read_value(&state.db.lock().unwrap(), "theme").unwrap(), None);

        set_theme(&state, "dark").unwrap();
        assert_eq!(get_settings(&state).unwrap().theme, Theme::Dark);
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "theme").unwrap().as_deref(), Some("dark"));
        }

        // A fresh config load, as on restart, reads the stored value back.
        let reloaded = init_config(&state.db.lock().unwrap()).unwrap();
        assert_eq!(reloaded.theme, Theme::Dark);

        // An unknown theme is rejected and leaves the stored value untouched.
        let err = set_theme(&state, "sepia").unwrap_err();
        assert_eq!(err.code, "invalid_theme");
        assert_eq!(get_settings(&state).unwrap().theme, Theme::Dark);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn env_override_precedence() {
        let mut cfg = empty_config();
        cfg.stored_api_key = Some("re_stored".into());
        cfg.stored_domain = Some("stored.example.com".into());
        assert_eq!(cfg.source(), ConfigSource::Sqlite);
        assert_eq!(cfg.api_key(), Some("re_stored"));

        // Both env vars present -> env wins.
        cfg.env_api_key = Some("re_env".into());
        cfg.env_domain = Some("env.example.com".into());
        assert_eq!(cfg.source(), ConfigSource::Env);
        assert_eq!(cfg.api_key(), Some("re_env"));
        assert_eq!(cfg.domain(), Some("env.example.com"));

        // Only one env var -> override not active, stored values apply.
        cfg.env_domain = None;
        assert_eq!(cfg.source(), ConfigSource::Sqlite);
        assert_eq!(cfg.domain(), Some("stored.example.com"));
    }

    #[test]
    fn save_config_persists_to_table_and_updates_effective() {
        let path = std::env::temp_dir().join(format!("nullinbox-cfg-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        assert!(!setup_status(&state).unwrap().configured);

        save_config(&state, "re_persist".into(), "Example.COM.".into()).unwrap();

        let status = setup_status(&state).unwrap();
        assert!(status.configured);
        assert_eq!(status.domain.as_deref(), Some("example.com"));
        assert_eq!(status.config_source, ConfigSource::Sqlite);

        // Values are written to the config table, so a restart reloads them.
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "api_key").unwrap().as_deref(), Some("re_persist"));
            assert_eq!(read_value(&conn, "domain").unwrap().as_deref(), Some("example.com"));
        }

        // An invalid save is rejected and leaves the stored values untouched.
        assert!(save_config(&state, "bad".into(), "example.com".into()).is_err());
        assert!(save_config(&state, "re_x".into(), "no-dot".into()).is_err());
        assert_eq!(setup_status(&state).unwrap().domain.as_deref(), Some("example.com"));

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn auth_status_reflects_the_session_and_domain() {
        let path = std::env::temp_dir().join(format!("nullinbox-auth-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        assert!(!auth_status(&state).unwrap().authenticated);
        assert_eq!(auth_status(&state).unwrap().domain, None);

        set_domain(&state, "Example.COM.".into()).unwrap();
        state.set_session("token".into()).unwrap();

        let status = auth_status(&state).unwrap();
        assert!(status.authenticated);
        assert_eq!(status.domain.as_deref(), Some("example.com"));

        // The domain is written to the config table, so a restart reloads it.
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "domain").unwrap().as_deref(), Some("example.com"));
        }
        let reloaded = init_config(&state.db.lock().unwrap()).unwrap();
        assert_eq!(reloaded.domain(), Some("example.com"));

        // An invalid domain is rejected and leaves the stored domain untouched.
        assert_eq!(
            set_domain(&state, "no-dot".into()).unwrap_err().code,
            "invalid_domain"
        );
        assert_eq!(auth_status(&state).unwrap().domain.as_deref(), Some("example.com"));

        // The wire shape is camelCase, matching the frontend type.
        let json = serde_json::to_value(auth_status(&state).unwrap()).unwrap();
        assert_eq!(json["authenticated"], true);
        assert_eq!(json["domain"], "example.com");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn logout_clears_the_session_but_keeps_the_domain() {
        let path = std::env::temp_dir().join(format!("nullinbox-logout-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        set_domain(&state, "example.com".into()).unwrap();
        state.set_session("token".into()).unwrap();
        assert!(auth_status(&state).unwrap().authenticated);

        logout(&state).unwrap();

        let status = auth_status(&state).unwrap();
        assert!(!status.authenticated, "the session is cleared");
        assert_eq!(
            status.domain.as_deref(),
            Some("example.com"),
            "the domain is kept for the next login"
        );
        assert_eq!(state.token(), None);

        let _ = std::fs::remove_file(&path);
    }
}
