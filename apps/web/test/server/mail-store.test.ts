import { createClient } from "@libsql/client";
import { afterEach, describe, expect, it } from "vitest";

import { createMailStoreFromClient } from "../../src/lib/server/mail-db";
import type { MailStore } from "../../src/lib/server/types";

const DETAIL = {
  id: "e_1",
  from: "sender@example.com",
  to: ["jazz-hornet-42@example.com"],
  created_at: "2026-12-09T10:00:00.000Z",
  subject: "Hello",
  text: "Hi",
  html: "<p>Hi</p>",
  message_id: "<m@example.com>",
  attachments: [
    {
      id: "att_1",
      filename: "note.pdf",
      content_type: "application/pdf",
      content_disposition: "attachment",
      size: 12,
    },
  ],
};

const stores: MailStore[] = [];

function memoryStore(): MailStore {
  const store = createMailStoreFromClient(createClient({ url: ":memory:" }));
  stores.push(store);
  return store;
}

afterEach(() => {
  stores.length = 0;
});

describe("mail store against real SQLite", () => {
  it("scopes accounts and messages by user", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const alice = await store.insertAccount(1, "alice-1@example.com", "Alice 1");
    const bob = await store.insertAccount(2, "bob-2@example.com", "Bob 2");
    expect(alice).not.toBeNull();
    expect(bob).not.toBeNull();

    expect(await store.insertMessage(1, alice?.id ?? 0, DETAIL)).toBe(true);
    expect((await store.listMessages(1, alice?.id ?? 0)).length).toBe(1);
    // Bob cannot list or read Alice's account.
    expect(await store.listMessages(2, alice?.id ?? 0)).toEqual([]);
    expect(await store.getMessage(2, 1)).toBeNull();
    expect(await store.markRead(2, 1, true)).toBe(false);
    expect(await store.deleteMessage(2, 1)).toBe(false);
  });

  it("stores, labels, filters, and tombstones a message", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const account = await store.insertAccount(1, "jazz-hornet-42@example.com", "Jazz");
    const accountId = account?.id ?? 0;

    await store.ensureDefaultLabels(1);
    const labels = await store.listLabels(1);
    expect(labels.map((label) => label.name)).toEqual([
      "Clients",
      "Receipts",
      "Newsletters",
      "Personal",
    ]);

    expect(await store.insertMessage(1, accountId, DETAIL)).toBe(true);
    // The unique (account, provider id) pair makes a reinsert a no-op.
    expect(await store.insertMessage(1, accountId, DETAIL)).toBe(false);

    const list = await store.listMessages(1, accountId);
    expect(list).toHaveLength(1);
    expect(list[0].hasAttachments).toBe(true);
    expect(list[0].labelIds).toEqual([]);

    const full = await store.getMessage(1, list[0].id);
    expect(full?.bodyHtml).toBe("<p>Hi</p>");
    expect(full?.toAddress).toBe("jazz-hornet-42@example.com");
    expect(full?.attachments).toHaveLength(1);
    expect(full?.attachments[0].id).toBe("att_1");

    const clients = labels[0];
    expect(await store.addMessageLabel(1, list[0].id, clients.id)).toBe(true);
    expect((await store.listMessages(1, accountId))[0].labelIds).toEqual([
      clients.id,
    ]);

    // A label from another user cannot be attached.
    await store.ensureDefaultLabels(2);
    const bobLabel = (await store.listLabels(2))[0];
    expect(await store.addMessageLabel(1, list[0].id, bobLabel.id)).toBe(false);

    await store.markRead(1, list[0].id, true);
    expect((await store.listMessages(1, accountId))[0].isRead).toBe(true);

    expect(await store.deleteMessage(1, list[0].id)).toBe(true);
    expect(await store.listMessages(1, accountId)).toHaveLength(0);
    expect(await store.isKnown(accountId, "e_1")).toBe(true);
    // A tombstoned provider id is never reimported.
    expect(await store.insertMessage(1, accountId, DETAIL)).toBe(false);
  });

  it("deletes an account's mail without touching another account", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const first = await store.insertAccount(1, "first-1@example.com", "First 1");
    const second = await store.insertAccount(1, "second-2@example.com", "Second 2");
    const firstId = first?.id ?? 0;
    const secondId = second?.id ?? 0;

    await store.insertMessage(1, firstId, { ...DETAIL, id: "e_first" });
    await store.insertMessage(1, secondId, { ...DETAIL, id: "e_second" });

    expect(await store.deleteAccount(2, firstId)).toBe(false);
    expect(await store.deleteAccount(1, firstId)).toBe(true);
    expect(await store.listMessages(1, firstId)).toEqual([]);
    expect(await store.listMessages(1, secondId)).toHaveLength(1);
  });

  it("removes every mail row for one user without touching another", async () => {
    const client = createClient({ url: ":memory:" });
    const store = createMailStoreFromClient(client);
    stores.push(store);
    await store.ensureSchema();

    const alice = await store.insertAccount(1, "alice-1@example.com", "Alice 1");
    const bob = await store.insertAccount(2, "bob-2@example.com", "Bob 2");
    await store.insertMessage(1, alice?.id ?? 0, DETAIL);
    await store.insertMessage(2, bob?.id ?? 0, { ...DETAIL, id: "e_bob" });
    await store.ensureDefaultLabels(1);
    await store.ensureDefaultLabels(2);
    const aliceLabel = (await store.listLabels(1))[0];
    const bobLabel = (await store.listLabels(2))[0];
    const aliceMessage = (await store.listMessages(1, alice?.id ?? 0))[0];
    const bobMessage = (await store.listMessages(2, bob?.id ?? 0))[0];
    await store.addMessageLabel(1, aliceMessage.id, aliceLabel.id);
    await store.addMessageLabel(2, bobMessage.id, bobLabel.id);

    await store.deleteUserData(1);

    const counts = await client.execute({
      sql: `SELECT
              (SELECT COUNT(*) FROM mail_accounts WHERE user_id = 1) AS alice_accounts,
              (SELECT COUNT(*) FROM mail_labels WHERE user_id = 1) AS alice_labels,
              (SELECT COUNT(*) FROM mail_messages) AS messages,
              (SELECT COUNT(*) FROM mail_attachments) AS attachments,
              (SELECT COUNT(*) FROM mail_message_labels) AS links,
              (SELECT COUNT(*) FROM mail_accounts WHERE user_id = 2) AS bob_accounts,
              (SELECT COUNT(*) FROM mail_labels WHERE user_id = 2) AS bob_labels`,
      args: [],
    });
    const row = counts.rows[0];
    expect(Number(row?.["alice_accounts"])).toBe(0);
    expect(Number(row?.["alice_labels"])).toBe(0);
    expect(Number(row?.["messages"])).toBe(1);
    expect(Number(row?.["attachments"])).toBe(1);
    expect(Number(row?.["links"])).toBe(1);
    expect(Number(row?.["bob_accounts"])).toBe(1);
    expect(Number(row?.["bob_labels"])).toBe(4);
  });

  it("keeps labels scoped to their owner", async () => {
    const store = memoryStore();
    await store.ensureSchema();
    const alice = await store.createLabel(1, "Clients", "purple");
    expect(alice?.name).toBe("Clients");
    // The same name is a conflict for the same user, case-insensitively.
    expect(await store.createLabel(1, "clients", "blue")).toBeNull();
    // A different user may reuse the name.
    const bob = await store.createLabel(2, "clients", "green");
    expect(bob?.name).toBe("clients");

    expect(await store.listLabels(1)).toHaveLength(1);
    expect(await store.listLabels(2)).toHaveLength(1);
    expect(await store.deleteLabel(2, alice?.id ?? 0)).toBe(false);
    expect(await store.deleteLabel(1, alice?.id ?? 0)).toBe(true);
    expect(await store.listLabels(1)).toEqual([]);
  });
});
