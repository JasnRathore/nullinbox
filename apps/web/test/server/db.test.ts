import { createClient } from "@libsql/client";
import { describe, expect, it } from "vitest";
import { createUserStoreFromClient } from "../../src/lib/server/db";

function memoryStore() {
  return createUserStoreFromClient(createClient({ url: ":memory:" }));
}

describe("user store against real SQLite", () => {
  it("never reuses a deleted user's id", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const alice = await store.createUser("alice", "hash", false);
    await store.deleteUser("alice");
    const bob = await store.createUser("bob", "hash", false);
    expect(bob.id).not.toBe(alice.id);
    // The deleted user's token id resolves to nobody, not to bob.
    expect(await store.getUserById(alice.id)).toBeNull();
  });

  it("treats usernames case-insensitively and upserts the hash", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const first = await store.createUser("Alice", "hash-1", false);
    const second = await store.createUser("alice", "hash-2", false);
    expect(second.id).toBe(first.id);
    expect(second.passwordHash).toBe("hash-2");
    expect(await store.getUserByUsername("ALICE")).not.toBeNull();
  });

  it("creates users with the admin flag and defaults it to false", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const plain = await store.createUser("alice", "hash", false);
    const admin = await store.createUser("bob", "hash", true);
    expect(plain.isAdmin).toBe(false);
    expect(admin.isAdmin).toBe(true);
    const listed = await store.listUsers();
    expect(listed.map((user) => user.isAdmin)).toEqual([false, true]);
  });

  it("promotes but never silently demotes through createUser", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    await store.createUser("alice", "hash", true);
    const reprovisioned = await store.createUser("alice", "hash-2", false);
    expect(reprovisioned.isAdmin).toBe(true);
    const demoted = await store.setAdmin(reprovisioned.id, false);
    expect(demoted?.isAdmin).toBe(false);
  });

  it("sets admin and password by id, and deletes by id", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const alice = await store.createUser("alice", "hash", false);
    expect((await store.setAdmin(alice.id, true))?.isAdmin).toBe(true);
    expect(await store.setAdmin(999, true)).toBeNull();
    expect(await store.setPassword(alice.id, "hash-2")).toBe(true);
    expect((await store.getUserById(alice.id))?.passwordHash).toBe("hash-2");
    expect(await store.setPassword(999, "hash-3")).toBe(false);
    expect(await store.deleteUserById(alice.id)).toBe(true);
    expect(await store.deleteUserById(alice.id)).toBe(false);
  });

  it("upgrades a legacy table to AUTOINCREMENT and preserves rows", async () => {
    const client = createClient({ url: ":memory:" });
    await client.execute(
      `CREATE TABLE users (
        id            INTEGER PRIMARY KEY,
        username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
    );
    await client.execute({
      sql: "INSERT INTO users (username, password_hash) VALUES (?, ?)",
      args: ["alice", "hash"],
    });

    const store = createUserStoreFromClient(client);
    await store.ensureSchema();

    const info = await client.execute(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'",
    );
    expect(String(info.rows[0]["sql"]).toUpperCase()).toContain("AUTOINCREMENT");

    const alice = await store.getUserByUsername("alice");
    expect(alice).not.toBeNull();
    await store.deleteUser("alice");
    const bob = await store.createUser("bob", "hash", false);
    expect(bob.id).not.toBe(alice?.id);
  });

  it("adds is_admin to a pre-admin AUTOINCREMENT table, idempotently", async () => {
    const client = createClient({ url: ":memory:" });
    // The table as it shipped before the admin flag: same shape minus is_admin.
    await client.execute(
      `CREATE TABLE users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
    );
    await client.execute({
      sql: "INSERT INTO users (username, password_hash) VALUES (?, ?)",
      args: ["alice", "hash"],
    });

    const store = createUserStoreFromClient(client);
    await store.ensureSchema();
    // Running again must not fail or duplicate the column.
    await store.ensureSchema();

    const columns = await client.execute("PRAGMA table_info(users)");
    const names = columns.rows.map((row) => String(row["name"]));
    expect(names).toContain("is_admin");

    const alice = await store.getUserByUsername("alice");
    expect(alice?.isAdmin).toBe(false);
    // The upgrade preserved the AUTOINCREMENT guarantee and future admin writes.
    await store.setAdmin(alice?.id ?? 0, true);
    expect((await store.getUserByUsername("alice"))?.isAdmin).toBe(true);
  });
});
