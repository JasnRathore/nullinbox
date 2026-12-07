import { createClient } from "@libsql/client/web";
import type { Client, Row } from "@libsql/client/web";
import type { Env, UserRow, UserStore } from "./types.js";

/**
 * The `users` table. This matches the user schema in docs/DATA_MODEL.md: a
 * case-insensitive unique username, a password hash, and a creation timestamp.
 *
 * `AUTOINCREMENT` matters for security, not just tidiness. A plain
 * `INTEGER PRIMARY KEY` aliases the rowid and reuses the highest deleted id, so
 * a deleted user's still-valid token could resolve to a later user that reused
 * the id. `AUTOINCREMENT` never reuses an id, so deleting a user truly blocks
 * that user's token. Turso stores users only; there is no session table.
 */
export const USERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`;

const USER_COLUMNS = "id, username, password_hash, created_at";

/** A store backed by the configured Turso database. */
export function createUserStore(env: Env): UserStore {
  return createUserStoreFromClient(
    createClient({ url: env.tursoUrl, authToken: env.tursoToken }),
  );
}

/** A store over an existing client. Used by the real-SQLite tests. */
export function createUserStoreFromClient(client: Client): UserStore {
  return {
    async ping() {
      await client.execute("SELECT 1");
    },

    async ensureSchema() {
      const existing = await client.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'",
      );
      const sql = existing.rows.length > 0 ? String(existing.rows[0]["sql"] ?? "") : "";
      if (sql === "") {
        await client.execute(USERS_SCHEMA);
        return;
      }
      if (sql.toUpperCase().includes("AUTOINCREMENT")) {
        return;
      }
      // Upgrade a table created before AUTOINCREMENT. This preserves rows and
      // ids; existing tokens for surviving users stay valid, and future ids are
      // never reused. It runs only from the provisioning path, not per request.
      await client.batch(
        [
          "ALTER TABLE users RENAME TO users_legacy",
          USERS_SCHEMA,
          `INSERT INTO users (id, username, password_hash, created_at)
             SELECT id, username, password_hash, created_at FROM users_legacy`,
          "DROP TABLE users_legacy",
        ],
        "write",
      );
    },

    async getUserById(id) {
      const result = await client.execute({
        sql: `SELECT ${USER_COLUMNS} FROM users WHERE id = ?`,
        args: [id],
      });
      return result.rows.length > 0 ? mapUser(result.rows[0]) : null;
    },

    async getUserByUsername(username) {
      const result = await client.execute({
        sql: `SELECT ${USER_COLUMNS} FROM users WHERE username = ?`,
        args: [username],
      });
      return result.rows.length > 0 ? mapUser(result.rows[0]) : null;
    },

    async createUser(username, passwordHash) {
      await client.execute({
        sql: `INSERT INTO users (username, password_hash) VALUES (?, ?)
              ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash`,
        args: [username, passwordHash],
      });
      const user = await this.getUserByUsername(username);
      if (user === null) {
        throw new Error("The provisioned user could not be read back");
      }
      return user;
    },

    async deleteUser(username) {
      const result = await client.execute({
        sql: "DELETE FROM users WHERE username = ?",
        args: [username],
      });
      return result.rowsAffected > 0;
    },
  };
}

function mapUser(row: Row): UserRow {
  return {
    id: Number(row["id"]),
    username: String(row["username"]),
    passwordHash: String(row["password_hash"]),
    createdAt: String(row["created_at"]),
  };
}
