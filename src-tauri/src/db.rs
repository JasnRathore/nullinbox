use std::path::Path;

use rusqlite::Connection;

use crate::error::CmdError;

/// Migration 1: the exact schema block from docs/DATA_MODEL.md. The four tables
/// and two indexes only; `schema_migrations` is created by the runner before
/// migrations run, and its version row is inserted by the runner after this SQL.
const MIGRATION_1: &str = r#"
CREATE TABLE config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  address    TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  resend_email_id TEXT NOT NULL UNIQUE,
  from_address    TEXT NOT NULL,
  to_address      TEXT NOT NULL,
  recipients      TEXT NOT NULL DEFAULT '[]',
  cc              TEXT,
  bcc             TEXT,
  subject         TEXT,
  body_text       TEXT,
  body_html       TEXT,
  message_id      TEXT,
  headers         TEXT,
  received_at     TEXT NOT NULL,
  is_read         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE attachments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  resend_attachment_id TEXT NOT NULL,
  message_id   INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  content_type TEXT,
  content_disposition TEXT,
  content_id   TEXT,
  size         INTEGER
);

CREATE INDEX idx_messages_account ON messages(account_id);
CREATE INDEX idx_messages_received ON messages(received_at DESC);
"#;

/// Migration 2: tombstones for deleted messages. A deleted `resend_email_id`
/// is recorded here so the poll treats it as known and never re-imports it
/// within Resend's retention window. See docs/ARCHITECTURE.md, "Polling loop".
const MIGRATION_2: &str = r#"
CREATE TABLE deleted_messages (
  resend_email_id TEXT PRIMARY KEY,
  deleted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
"#;

/// Migration 3: a response cache so the native client renders its last known
/// mail while offline or before the network answers. See docs/DESIGN.md
/// decision 32.
const MIGRATION_3: &str = r#"
CREATE TABLE response_cache (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
"#;

/// Numbered, forward-only migrations. Each entry is `(version, sql)`.
const MIGRATIONS: &[(i64, &str)] = &[(1, MIGRATION_1), (2, MIGRATION_2), (3, MIGRATION_3)];

/// Open the database at `path`, enable foreign keys, and run all pending
/// migrations. `AppState` owns the returned connection.
pub fn open(path: &Path) -> Result<Connection, CmdError> {
    let mut conn = Connection::open(path)
        .map_err(|e| CmdError::database(format!("open database: {e}")))?;

    // The account and message cascade deletes depend on this being on.
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| CmdError::database(format!("enable foreign keys: {e}")))?;

    migrate(&mut conn)?;
    Ok(conn)
}

/// Create `schema_migrations` if absent, then apply every migration newer than
/// the recorded version in a single transaction. Any failure rolls back.
pub fn migrate(conn: &mut Connection) -> Result<(), CmdError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version    INTEGER PRIMARY KEY,
           applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         );",
    )
    .map_err(|e| CmdError::migration(format!("create schema_migrations: {e}")))?;

    let current: i64 = conn
        .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| {
            r.get(0)
        })
        .map_err(|e| CmdError::migration(format!("read schema version: {e}")))?;

    let tx = conn
        .transaction()
        .map_err(|e| CmdError::migration(format!("begin migration: {e}")))?;

    for (version, sql) in MIGRATIONS {
        if *version > current {
            tx.execute_batch(sql)
                .map_err(|e| CmdError::migration(format!("apply migration {version}: {e}")))?;
            tx.execute("INSERT INTO schema_migrations (version) VALUES (?1)", [version])
                .map_err(|e| CmdError::migration(format!("record migration {version}: {e}")))?;
        }
    }

    tx.commit()
        .map_err(|e| CmdError::migration(format!("commit migrations: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("nullinbox-db-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn migration_creates_schema_and_records_version() {
        let path = temp_db("schema");
        let conn = open(&path).unwrap();

        let version: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 3);

        for table in [
            "config",
            "accounts",
            "messages",
            "attachments",
            "deleted_messages",
            "response_cache",
        ] {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "missing table {table}");
        }

        let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1, "foreign keys must be on");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn migration_2_records_a_tombstone_table_with_a_timestamp_default() {
        let path = temp_db("tombstone");
        let conn = open(&path).unwrap();

        // The migration row for version 2 exists and the table accepts a row
        // whose `deleted_at` comes from the schema default.
        conn.execute(
            "INSERT INTO deleted_messages (resend_email_id) VALUES ('e_1')",
            [],
        )
        .unwrap();
        let deleted_at: String = conn
            .query_row(
                "SELECT deleted_at FROM deleted_messages WHERE resend_email_id = 'e_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            deleted_at.ends_with('Z') && deleted_at.len() == 24,
            "deleted_at default is ISO 8601: {deleted_at}"
        );

        let applied: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 2",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(applied, 1);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn migrations_are_idempotent() {
        let path = temp_db("idempotent");
        {
            let mut conn = Connection::open(&path).unwrap();
            migrate(&mut conn).unwrap();
        }
        // A second open must not re-apply migrations or fail.
        let conn = open(&path).unwrap();
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 3);
        let _ = std::fs::remove_file(&path);
    }
}
