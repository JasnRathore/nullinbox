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
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`;

const USER_COLUMNS = "id, username, password_hash, is_admin, created_at";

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
      if (!sql.toUpperCase().includes("AUTOINCREMENT")) {
        // Upgrade a table created before AUTOINCREMENT. This preserves rows and
        // ids; existing tokens for surviving users stay valid, and future ids
        // are never reused. It runs only from the provisioning path, not per
        // request.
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
      }
      // Add the admin flag to a table created before it existed. This is
      // idempotent, so every provisioning call can run it safely, and a fresh
      // table created above already carries the column.
      await ensureColumn(client, "users", "is_admin", "INTEGER NOT NULL DEFAULT 0");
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

    async listUsers() {
      const result = await client.execute(
        `SELECT ${USER_COLUMNS} FROM users ORDER BY id`,
      );
      return result.rows.map(mapUser);
    },

    async createUser(username, passwordHash, isAdmin) {
      // Upsert so provisioning can rotate a password. The admin flag only ever
      // rises here; a plain re-provision must not silently demote an admin.
      // Use the explicit promote/demote path to remove admin access.
      await client.execute({
        sql: `INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, ?)
              ON CONFLICT(username) DO UPDATE SET
                password_hash = excluded.password_hash,
                is_admin = MAX(users.is_admin, excluded.is_admin)`,
        args: [username, passwordHash, isAdmin ? 1 : 0],
      });
      const user = await this.getUserByUsername(username);
      if (user === null) {
        throw new Error("The provisioned user could not be read back");
      }
      return user;
    },

    async setAdmin(id, isAdmin) {
      const result = await client.execute({
        sql: "UPDATE users SET is_admin = ? WHERE id = ?",
        args: [isAdmin ? 1 : 0, id],
      });
      return result.rowsAffected > 0 ? this.getUserById(id) : null;
    },

    async setPassword(id, passwordHash) {
      const result = await client.execute({
        sql: "UPDATE users SET password_hash = ? WHERE id = ?",
        args: [passwordHash, id],
      });
      return result.rowsAffected > 0;
    },

    async deleteUser(username) {
      const result = await client.execute({
        sql: "DELETE FROM users WHERE username = ?",
        args: [username],
      });
      return result.rowsAffected > 0;
    },

    async deleteUserById(id) {
      const result = await client.execute({
        sql: "DELETE FROM users WHERE id = ?",
        args: [id],
      });
      return result.rowsAffected > 0;
    },
  };
}

/** Add a column when it is missing. A no-op once the column exists. */
async function ensureColumn(
  client: Client,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  const info = await client.execute(`PRAGMA table_info(${table})`);
  const present = info.rows.some((row) => String(row["name"]) === column);
  if (!present) {
    await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function mapUser(row: Row): UserRow {
  return {
    id: Number(row["id"]),
    username: String(row["username"]),
    passwordHash: String(row["password_hash"]),
    isAdmin: Number(row["is_admin"]) !== 0,
    createdAt: String(row["created_at"]),
  };
}
