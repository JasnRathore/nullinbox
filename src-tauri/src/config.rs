use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::error::CmdError;
use crate::state::AppState;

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

/// The persisted config: the login domain, the admin flag, and the theme. The
/// domain is set from a successful Hono login and used to mint local account
/// addresses; there is no client Resend credential. See docs/ARCHITECTURE.md,
/// "Authentication flow".
#[derive(Debug, Clone)]
pub struct Config {
    pub stored_domain: Option<String>,
    pub theme: Theme,
    /// Whether the signed-in user was an admin at the last login or `me` read.
    /// Set from the login response and persisted as `is_admin` (`0`/`1`), so
    /// the shell can show admin mode without a request on every start.
    pub is_admin: bool,
}

/// The payload of `get_settings`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: Theme,
}

impl Config {
    /// The stored login domain, if a login has succeeded.
    pub fn domain(&self) -> Option<&str> {
        self.stored_domain.as_deref()
    }
}

/// The payload of `get_auth_status` and `login`. `domain` is the effective mail
/// domain, set from the login response. `isAdmin` is the stored admin flag.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub authenticated: bool,
    pub domain: Option<String>,
    pub is_admin: bool,
}

/// Build the config at startup: read the stored domain, admin flag, and theme
/// from the `config` table.
pub fn init_config(conn: &Connection) -> Result<Config, CmdError> {
    let theme = read_value(conn, "theme")?
        .as_deref()
        .and_then(|raw| Theme::parse(raw).ok())
        .unwrap_or_default();
    let is_admin = read_value(conn, "is_admin")?.as_deref() == Some("1");
    Ok(Config {
        stored_domain: read_value(conn, "domain")?,
        theme,
        is_admin,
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

/// Whether a session is active, the effective mail domain, and whether the
/// signed-in user is an admin. See docs/ARCHITECTURE.md, "Authentication flow".
pub fn auth_status(state: &AppState) -> Result<AuthStatus, CmdError> {
    let (domain, is_admin) = {
        let cfg = state
            .config
            .lock()
            .map_err(|_| CmdError::database("config lock poisoned"))?;
        (cfg.domain().map(str::to_string), cfg.is_admin)
    };
    Ok(AuthStatus {
        authenticated: state.is_authenticated(),
        domain,
        is_admin,
    })
}

/// Persist the login domain and admin flag to the `config` table and the
/// in-memory config together, so the existing account-minting path can use the
/// domain and the shell can show admin mode. See docs/ARCHITECTURE.md, "Client
/// integration".
pub fn set_login(state: &AppState, domain: String, is_admin: bool) -> Result<(), CmdError> {
    let domain = validate_domain(&domain)?;

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        write_value(&conn, "domain", &domain)?;
        write_value(&conn, "is_admin", admin_flag(is_admin))?;
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    cfg.stored_domain = Some(domain);
    cfg.is_admin = is_admin;
    Ok(())
}

/// Persist the admin flag to the `config` table and the in-memory config. Used
/// at login, on logout, and when the server rejects an admin call with
/// `forbidden` (the signed-in user was demoted).
pub fn set_admin(state: &AppState, is_admin: bool) -> Result<(), CmdError> {
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| CmdError::database("database lock poisoned"))?;
        write_value(&conn, "is_admin", admin_flag(is_admin))?;
    }

    let mut cfg = state
        .config
        .lock()
        .map_err(|_| CmdError::database("config lock poisoned"))?;
    cfg.is_admin = is_admin;
    Ok(())
}

/// The stored representation of the admin flag in the `config` table.
fn admin_flag(is_admin: bool) -> &'static str {
    if is_admin { "1" } else { "0" }
}

/// Log out: delete the stored session token, clear the in-memory session, and
/// drop the stored admin flag. Accounts, messages, and the stored domain are
/// left untouched, so the mail list survives the next login; admin mode does
/// not, since it needs a session. See docs/ARCHITECTURE.md, "Authentication
/// flow".
pub fn logout(state: &AppState) -> Result<(), CmdError> {
    state.clear_session()?;
    set_admin(state, false)?;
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

    fn empty_config() -> Config {
        Config {
            stored_domain: None,
            theme: Theme::System,
            is_admin: false,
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
    fn auth_status_reflects_the_session_and_domain() {
        let path = std::env::temp_dir().join(format!("nullinbox-auth-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        assert!(!auth_status(&state).unwrap().authenticated);
        assert_eq!(auth_status(&state).unwrap().domain, None);

        set_login(&state, "Example.COM.".into(), false).unwrap();
        state.set_session("token".into()).unwrap();

        let status = auth_status(&state).unwrap();
        assert!(status.authenticated);
        assert_eq!(status.domain.as_deref(), Some("example.com"));
        assert!(!status.is_admin, "a domain-only write does not grant admin");

        // The domain is written to the config table, so a restart reloads it.
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "domain").unwrap().as_deref(), Some("example.com"));
        }
        let reloaded = init_config(&state.db.lock().unwrap()).unwrap();
        assert_eq!(reloaded.domain(), Some("example.com"));

        // An invalid domain is rejected and leaves the stored domain untouched.
        assert_eq!(
            set_login(&state, "no-dot".into(), false).unwrap_err().code,
            "invalid_domain"
        );
        assert_eq!(auth_status(&state).unwrap().domain.as_deref(), Some("example.com"));

        // The wire shape is camelCase, matching the frontend type.
        let json = serde_json::to_value(auth_status(&state).unwrap()).unwrap();
        assert_eq!(json["authenticated"], true);
        assert_eq!(json["domain"], "example.com");
        assert_eq!(json["isAdmin"], false);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn login_stores_the_admin_flag_and_logout_drops_it() {
        let path = std::env::temp_dir().join(format!("nullinbox-admin-flag-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());
        state.set_session("token".into()).unwrap();

        set_login(&state, "Example.COM.".into(), true).unwrap();

        let status = auth_status(&state).unwrap();
        assert!(status.is_admin, "the login admin flag is reported");
        assert_eq!(status.domain.as_deref(), Some("example.com"));
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "is_admin").unwrap().as_deref(), Some("1"));
        }
        // A restart reloads both the domain and the admin flag.
        let reloaded = init_config(&state.db.lock().unwrap()).unwrap();
        assert!(reloaded.is_admin);
        assert_eq!(reloaded.domain(), Some("example.com"));

        // Logging out drops admin mode but keeps the domain.
        logout(&state).unwrap();
        assert!(!auth_status(&state).unwrap().is_admin);
        assert_eq!(
            auth_status(&state).unwrap().domain.as_deref(),
            Some("example.com")
        );
        {
            let conn = state.db.lock().unwrap();
            assert_eq!(read_value(&conn, "is_admin").unwrap().as_deref(), Some("0"));
        }

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn set_admin_updates_the_stored_flag() {
        let path = std::env::temp_dir().join(format!("nullinbox-set-admin-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        assert!(!auth_status(&state).unwrap().is_admin);
        set_admin(&state, true).unwrap();
        assert!(auth_status(&state).unwrap().is_admin);
        set_admin(&state, false).unwrap();
        assert!(!auth_status(&state).unwrap().is_admin);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn logout_clears_the_session_but_keeps_the_domain() {
        let path = std::env::temp_dir().join(format!("nullinbox-logout-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = crate::db::open(&path).unwrap();
        let state = AppState::new(conn, empty_config());

        set_login(&state, "example.com".into(), false).unwrap();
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
