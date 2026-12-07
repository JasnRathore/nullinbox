import { createClient } from "@libsql/client";
import { describe, expect, it } from "vitest";
import { createUserStoreFromClient } from "../src/db.js";

function memoryStore() {
  return createUserStoreFromClient(createClient({ url: ":memory:" }));
}

describe("user store against real SQLite", () => {
  it("never reuses a deleted user's id", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const alice = await store.createUser("alice", "hash");
    await store.deleteUser("alice");
    const bob = await store.createUser("bob", "hash");
    expect(bob.id).not.toBe(alice.id);
    // The deleted user's token id resolves to nobody, not to bob.
    expect(await store.getUserById(alice.id)).toBeNull();
  });

  it("treats usernames case-insensitively and upserts the hash", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const first = await store.createUser("Alice", "hash-1");
    const second = await store.createUser("alice", "hash-2");
    expect(second.id).toBe(first.id);
    expect(second.passwordHash).toBe("hash-2");
    expect(await store.getUserByUsername("ALICE")).not.toBeNull();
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
    const bob = await store.createUser("bob", "hash");
    expect(bob.id).not.toBe(alice?.id);
  });
});
