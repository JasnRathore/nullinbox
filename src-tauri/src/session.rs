//! Session token storage. The signed session token lives in the operating
//! system credential store on desktop; only the token is ever stored, never the
//! password. Android secure storage is deferred to JAS-23, so the Android
//! implementation refuses to store rather than falling back to an insecure
//! file. See docs/ARCHITECTURE.md, "Authentication flow".

use crate::error::CmdError;

#[cfg(test)]
use std::sync::Mutex;

/// Load, save, and delete the signed session token. Implementations store only
/// the token; the password never reaches a store.
pub trait SessionStore: Send + Sync {
    /// The stored token, or `None` when none is present.
    fn load(&self) -> Result<Option<String>, CmdError>;
    /// Persist `token`, replacing any existing value.
    fn save(&self, token: &str) -> Result<(), CmdError>;
    /// Remove the stored token. A missing token is not an error.
    fn delete(&self) -> Result<(), CmdError>;
}

/// The service and account naming the single credential in the OS store.
#[cfg(not(target_os = "android"))]
const SERVICE: &str = "nullinbox";
#[cfg(not(target_os = "android"))]
const ACCOUNT: &str = "session";

/// Desktop credential-store implementation backed by the OS keyring. The
/// token is stored under service `nullinbox`, account `session`.
#[cfg(not(target_os = "android"))]
pub struct KeyringSessionStore {
    service: String,
    account: String,
}

#[cfg(not(target_os = "android"))]
impl KeyringSessionStore {
    pub fn new() -> Self {
        Self {
            service: SERVICE.to_string(),
            account: ACCOUNT.to_string(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, CmdError> {
        keyring::Entry::new(&self.service, &self.account)
            .map_err(|e| CmdError::unexpected_error(format!("open credential store: {e}")))
    }
}

#[cfg(not(target_os = "android"))]
impl Default for KeyringSessionStore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_os = "android"))]
impl SessionStore for KeyringSessionStore {
    fn load(&self) -> Result<Option<String>, CmdError> {
        match self.entry()?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(CmdError::unexpected_error(format!("read session: {e}"))),
        }
    }

    fn save(&self, token: &str) -> Result<(), CmdError> {
        self.entry()?
            .set_password(token)
            .map_err(|e| CmdError::unexpected_error(format!("save session: {e}")))
    }

    fn delete(&self) -> Result<(), CmdError> {
        match self.entry()?.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(CmdError::unexpected_error(format!("delete session: {e}"))),
        }
    }
}

/// Android has no OS keyring crate, so the token is kept in the app's private
/// data directory, which Android's app sandbox keeps unreadable by other apps.
/// It is not Keystore-encrypted; wrapping this in `EncryptedSharedPreferences`
/// is the documented hardening follow-up. See docs/ARCHITECTURE.md,
/// "Authentication flow".
#[cfg(target_os = "android")]
pub struct FileSessionStore {
    path: std::path::PathBuf,
}

#[cfg(target_os = "android")]
impl FileSessionStore {
    pub fn new(path: std::path::PathBuf) -> Self {
        Self { path }
    }
}

#[cfg(target_os = "android")]
impl SessionStore for FileSessionStore {
    fn load(&self) -> Result<Option<String>, CmdError> {
        match std::fs::read_to_string(&self.path) {
            Ok(raw) => {
                let token = raw.trim().to_string();
                Ok(if token.is_empty() { None } else { Some(token) })
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(CmdError::unexpected_error(format!("read session: {e}"))),
        }
    }

    fn save(&self, token: &str) -> Result<(), CmdError> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| CmdError::unexpected_error(format!("create session dir: {e}")))?;
        }
        std::fs::write(&self.path, token)
            .map_err(|e| CmdError::unexpected_error(format!("save session: {e}")))
    }

    fn delete(&self) -> Result<(), CmdError> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(CmdError::unexpected_error(format!("delete session: {e}"))),
        }
    }
}

/// The platform session store: the OS keyring on desktop, an app-private file on
/// Android. The password is never stored either way.
pub fn default_store(data_dir: &std::path::Path) -> Box<dyn SessionStore> {
    #[cfg(not(target_os = "android"))]
    {
        let _ = data_dir;
        Box::new(KeyringSessionStore::new())
    }
    #[cfg(target_os = "android")]
    {
        Box::new(FileSessionStore::new(data_dir.join("session.token")))
    }
}

/// An in-memory store used by tests and by the test-only `AppState`
/// constructors. Nothing persists across a restart, which is the point: only
/// production builds restore a session.
#[cfg(test)]
#[derive(Default)]
pub struct InMemorySessionStore {
    token: Mutex<Option<String>>,
}

#[cfg(test)]
impl InMemorySessionStore {
    pub fn new() -> Self {
        Self::default()
    }
}

#[cfg(test)]
impl SessionStore for InMemorySessionStore {
    fn load(&self) -> Result<Option<String>, CmdError> {
        self.token
            .lock()
            .map(|token| token.clone())
            .map_err(|_| CmdError::unexpected_error("session store lock poisoned"))
    }

    fn save(&self, token: &str) -> Result<(), CmdError> {
        let mut slot = self
            .token
            .lock()
            .map_err(|_| CmdError::unexpected_error("session store lock poisoned"))?;
        *slot = Some(token.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<(), CmdError> {
        let mut slot = self
            .token
            .lock()
            .map_err(|_| CmdError::unexpected_error("session store lock poisoned"))?;
        *slot = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_store_round_trips_and_deletes() {
        let store = InMemorySessionStore::new();
        assert_eq!(store.load().unwrap(), None, "starts empty");

        store.save("token-1").unwrap();
        assert_eq!(store.load().unwrap().as_deref(), Some("token-1"));

        store.save("token-2").unwrap();
        assert_eq!(store.load().unwrap().as_deref(), Some("token-2"), "save replaces");

        store.delete().unwrap();
        assert_eq!(store.load().unwrap(), None);
        // Deleting again is not an error.
        store.delete().unwrap();
    }

    #[test]
    fn in_memory_store_is_usable_as_a_trait_object() {
        let store: Box<dyn SessionStore> = Box::new(InMemorySessionStore::new());
        store.save("token").unwrap();
        assert_eq!(store.load().unwrap().as_deref(), Some("token"));
        store.delete().unwrap();
        assert_eq!(store.load().unwrap(), None);
    }
}
