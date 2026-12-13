use rand::{rng, RngExt};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::CmdError;
use crate::state::AppState;

/// How many times `add_account` tries a fresh address before giving up. See
/// docs/DESIGN.md decisions 2 and 6.
const MAX_MINT_ATTEMPTS: usize = 5;

/// One minted address. Serializes camelCase to match the `Account` TypeScript
/// type in docs/DATA_MODEL.md.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: i64,
    pub address: String,
    pub name: String,
    pub created_at: String,
}

/// Bundled adjectives, one per minted address. Lowercase ASCII only so the
/// local part stays a valid, readable address.
const ADJECTIVES: [&str; 128] = [
    "amber", "ancient", "apricot", "arctic", "azure", "balmy", "beige", "bitter", "blazing",
    "bold", "breezy", "bright", "brisk", "bronze", "calm", "candid", "cerise", "cheerful",
    "chill", "civic", "clever", "cloudy", "cobalt", "coral", "cosmic", "cozy", "crisp",
    "crimson", "crystal", "curious", "dainty", "dapper", "daring", "dewy", "diligent",
    "dreamy", "dusty", "eager", "early", "earthy", "easy", "elegant", "ember", "emerald",
    "epic", "even", "expert", "faint", "fancy", "fearless", "fiery", "fine", "fierce",
    "fleet", "floral", "foggy", "forest", "frank", "free", "fresh", "frosty", "gentle",
    "giddy", "glacial", "gleaming", "golden", "grand", "grassy", "green", "happy", "hardy",
    "hazel", "hearty", "honest", "hopeful", "humble", "icy", "indigo", "ivory", "jade",
    "jolly", "jovial", "keen", "kind", "kindly", "lanky", "lavish", "lemon", "light",
    "lilac", "lively", "lucky", "lunar", "lush", "mellow", "merry", "mighty", "mild",
    "mint", "misty", "modest", "mossy", "neat", "nimble", "noble", "olive", "opal",
    "orange", "pastel", "peach", "pearl", "plucky", "plum", "polite", "proud", "quick",
    "quiet", "rapid", "regal", "rich", "rosy", "royal", "ruby", "rustic", "saffron",
    "sage", "sandy", "scarlet",
];

/// Bundled nouns, one per minted address.
const NOUNS: [&str; 128] = [
    "acorn", "alder", "ant", "arrow", "aspen", "badger", "bay", "beacon", "bear", "beaver",
    "bee", "bell", "birch", "bird", "bison", "bloom", "boat", "bolt", "branch", "breeze",
    "brick", "brook", "brush", "buck", "bugle", "cactus", "candle", "canoe", "canyon",
    "cardinal", "cedar", "cello", "cherry", "cliff", "cloud", "clover", "coast", "comet",
    "conch", "cove", "crane", "creek", "crest", "crow", "cypress", "daisy", "dawn", "deer",
    "delta", "den", "dingo", "dock", "dove", "dragon", "drum", "dune", "eagle", "earth",
    "echo", "elk", "ember", "falcon", "fern", "ferry", "field", "fig", "finch", "fir",
    "fire", "fjord", "flint", "flower", "flute", "fog", "forest", "fox", "frost", "galaxy",
    "garden", "gate", "gecko", "gem", "glacier", "glen", "globe", "goose", "gorge", "grove",
    "gull", "harbor", "hare", "hawk", "hazel", "heron", "hill", "hollow", "hornet", "horse",
    "inlet", "iris", "island", "ivy", "jade", "jay", "juniper", "kayak", "kite", "koala",
    "lagoon", "lake", "lark", "leaf", "ledge", "lemon", "lily", "lion", "lotus", "lynx",
    "maple", "marsh", "meadow", "mesa", "mint", "mist", "moon", "moss", "moth", "mountain",
];

/// All accounts, oldest first.
pub fn list_accounts(state: &AppState) -> Result<Vec<Account>, CmdError> {
    let conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;

    let mut stmt = conn
        .prepare("SELECT id, address, name, created_at FROM accounts ORDER BY id")
        .map_err(|e| CmdError::database(format!("prepare account list: {e}")))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Account {
                id: row.get(0)?,
                address: row.get(1)?,
                name: row.get(2)?,
                created_at: row.get(3)?,
            })
        })
        .map_err(|e| CmdError::database(format!("read accounts: {e}")))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| CmdError::database(format!("read account row: {e}")))
}

/// Mint a fresh address on the configured domain and store it. Retries up to
/// five times on a UNIQUE conflict, then returns `mint_collision`.
#[allow(dead_code)]
pub fn add_account(state: &AppState) -> Result<Account, CmdError> {
    let domain = {
        let cfg = state
            .config
            .lock()
            .map_err(|_| CmdError::database("config lock poisoned"))?;
        cfg.domain().map(str::to_string)
    }
    .ok_or_else(|| CmdError::config("domain is not configured; finish setup first"))?;

    let conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;
    insert_minted(&conn, &domain, || mint_local_part(&mut rng()))
}

/// Delete an account by id. Its messages cascade through the foreign key.
#[allow(dead_code)]
pub fn delete_account(state: &AppState, id: i64) -> Result<(), CmdError> {
    let conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;

    let deleted = conn
        .execute("DELETE FROM accounts WHERE id = ?1", [id])
        .map_err(|e| CmdError::database(format!("delete account {id}: {e}")))?;
    if deleted == 0 {
        return Err(CmdError::account_not_found(format!("account {id} not found")));
    }
    Ok(())
}

/// Remove every locally stored account after they have been imported into the
/// server store, so the one-time migration does not run again.
pub fn clear_local_accounts(state: &AppState) -> Result<(), CmdError> {
    let conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;
    conn.execute("DELETE FROM accounts", [])
        .map_err(|e| CmdError::database(format!("clear local accounts: {e}")))?;
    Ok(())
}

/// Insert up to `MAX_MINT_ATTEMPTS` freshly minted addresses. `mint` supplies
/// the local part, which keeps the collision path testable without depending on
/// random output.
fn insert_minted<F>(conn: &Connection, domain: &str, mut mint: F) -> Result<Account, CmdError>
where
    F: FnMut() -> String,
{
    for _ in 0..MAX_MINT_ATTEMPTS {
        let local_part = mint();
        let address = format!("{local_part}@{domain}");
        let name = display_name(&local_part);

        match conn.execute(
            "INSERT INTO accounts (address, name) VALUES (?1, ?2)",
            params![address, name],
        ) {
            Ok(_) => return read_account(conn, conn.last_insert_rowid()),
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE =>
            {
                continue;
            }
            Err(e) => return Err(CmdError::database(format!("insert account: {e}"))),
        }
    }

    Err(CmdError::mint_collision(format!(
        "could not mint a unique address after {MAX_MINT_ATTEMPTS} attempts"
    )))
}

fn read_account(conn: &Connection, id: i64) -> Result<Account, CmdError> {
    conn.query_row(
        "SELECT id, address, name, created_at FROM accounts WHERE id = ?1",
        [id],
        |row| {
            Ok(Account {
                id: row.get(0)?,
                address: row.get(1)?,
                name: row.get(2)?,
                created_at: row.get(3)?,
            })
        },
    )
    .map_err(|e| CmdError::database(format!("read account {id}: {e}")))
}

/// `adjective-noun-number`, with the number in 1..=999. The thread RNG is a
/// ChaCha-based CSPRNG, seeded from the OS.
fn mint_local_part(rng: &mut impl RngExt) -> String {
    let adjective = ADJECTIVES[rng.random_range(0..ADJECTIVES.len())];
    let noun = NOUNS[rng.random_range(0..NOUNS.len())];
    let number = rng.random_range(1..=999);
    format!("{adjective}-{noun}-{number}")
}

/// Title-case each hyphen-separated part: `jazz-hornet-42` becomes
/// `Jazz Hornet 42`.
pub fn display_name(local_part: &str) -> String {
    local_part
        .split('-')
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let first = first.to_uppercase().collect::<String>();
                    format!("{first}{}", chars.as_str().to_lowercase())
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, Theme};

    fn temp_db(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("nullinbox-acc-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    fn state_with_domain(name: &str, domain: &str) -> AppState {
        let conn = crate::db::open(&temp_db(name)).unwrap();
        let config = Config {
            stored_domain: Some(domain.into()),
            theme: Theme::System,
            is_admin: false,
        };
        AppState::new(conn, config)
    }

    #[test]
    fn minted_local_part_is_adjective_noun_number() {
        for _ in 0..200 {
            let local_part = mint_local_part(&mut rng());
            let parts: Vec<&str> = local_part.split('-').collect();
            assert_eq!(parts.len(), 3, "unexpected local part {local_part}");
            assert!(ADJECTIVES.contains(&parts[0]), "unknown adjective in {local_part}");
            assert!(NOUNS.contains(&parts[1]), "unknown noun in {local_part}");
            let number: u32 = parts[2].parse().expect("number part parses");
            assert!((1..=999).contains(&number), "number out of range in {local_part}");
        }
    }

    #[test]
    fn name_is_the_title_cased_local_part() {
        assert_eq!(display_name("jazz-hornet-42"), "Jazz Hornet 42");
        assert_eq!(display_name("amber-otter-1"), "Amber Otter 1");
        assert_eq!(display_name(""), "");
    }

    #[test]
    fn insert_retries_after_a_unique_conflict() {
        let conn = crate::db::open(&temp_db("retry")).unwrap();
        conn.execute(
            "INSERT INTO accounts (address, name) VALUES ('jazz-hornet-42@example.com', 'Jazz Hornet 42')",
            [],
        )
        .unwrap();

        let mut attempts = 0;
        let account = insert_minted(&conn, "example.com", || {
            attempts += 1;
            if attempts == 1 {
                "jazz-hornet-42".into()
            } else {
                "quiet-heron-7".into()
            }
        })
        .unwrap();

        assert_eq!(attempts, 2, "the colliding address should trigger one retry");
        assert_eq!(account.address, "quiet-heron-7@example.com");
        assert_eq!(account.name, "Quiet Heron 7");
    }

    #[test]
    fn insert_gives_up_after_five_collisions() {
        let conn = crate::db::open(&temp_db("collide")).unwrap();
        conn.execute(
            "INSERT INTO accounts (address, name) VALUES ('jazz-hornet-42@example.com', 'Jazz Hornet 42')",
            [],
        )
        .unwrap();

        let mut attempts = 0;
        let err = insert_minted(&conn, "example.com", || {
            attempts += 1;
            "jazz-hornet-42".into()
        })
        .unwrap_err();

        assert_eq!(err.code, "mint_collision");
        assert_eq!(attempts, MAX_MINT_ATTEMPTS);

        let stored: i64 = conn
            .query_row("SELECT COUNT(*) FROM accounts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, 1, "no partial rows should be left behind");
    }

    #[test]
    fn add_list_and_delete_account_cascade_messages() {
        let state = state_with_domain("crud", "example.com");

        let account = add_account(&state).unwrap();
        assert!(account.address.ends_with("@example.com"), "{}", account.address);
        let local_part = account.address.split('@').next().unwrap();
        assert_eq!(account.name, display_name(local_part));
        assert!(account.created_at.ends_with('Z'));

        assert_eq!(list_accounts(&state).unwrap().len(), 1);

        {
            let conn = state.db.lock().unwrap();
            conn.execute(
                "INSERT INTO messages
                   (account_id, resend_email_id, from_address, to_address, received_at)
                 VALUES (?1, 'e_1', 'sender@elsewhere.com', ?2, '2026-01-01T00:00:00.000Z')",
                params![account.id, account.address],
            )
            .unwrap();
        }

        delete_account(&state, account.id).unwrap();
        assert!(list_accounts(&state).unwrap().is_empty());

        let messages: i64 = state
            .db
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0))
            .unwrap();
        assert_eq!(messages, 0, "deleting an account must cascade to its messages");

        let err = delete_account(&state, account.id).unwrap_err();
        assert_eq!(err.code, "account_not_found");
    }
}