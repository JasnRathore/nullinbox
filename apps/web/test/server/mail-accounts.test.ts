import { describe, expect, it } from "vitest";

import type { Deps } from "../../src/lib/server/types";
import {
  FakeResendClient,
  FakeUserStore,
  appWith,
  login,
  makeDeps,
  testPasswordHash,
} from "./helpers";

interface WireAccount {
  id: number;
  address: string;
  name: string;
}

interface WireLabel {
  id: number;
  name: string;
  color: string;
}

async function twoUsers(): Promise<{
  deps: Deps;
  resend: FakeResendClient;
  alice: string;
  bob: string;
}> {
  const users = new FakeUserStore();
  users.seed("alice", await testPasswordHash());
  users.seed("bob", await testPasswordHash());
  const resend = new FakeResendClient();
  const deps = makeDeps({ users, resend });

  const alice = await tokenFor(deps, "alice");
  const bob = await tokenFor(deps, "bob");
  return { deps, resend, alice, bob };
}

async function tokenFor(deps: Deps, username: string): Promise<string> {
  const response = await login(deps, username);
  const body = (await response.json()) as { token: string };
  return body.token;
}

function request(
  deps: Deps,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return appWith(deps).request(path, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      authorization: `Bearer ${token}`,
    },
  });
}

async function createAccount(deps: Deps, token: string): Promise<WireAccount> {
  const response = await request(deps, token, "/mail/accounts", { method: "POST" });
  expect(response.status).toBe(201);
  return (await response.json()) as WireAccount;
}

const inbound = (recipients: string[]) => ({
  id: "e_shared",
  from: "sender@example.com",
  to: recipients,
  created_at: "2026-12-09T10:00:00.000Z",
  subject: "Hello",
  text: "Hi",
  html: "<p>Hi</p>",
  attachments: [{ id: "att_1", filename: "note.pdf", size: 12 }],
});

describe("per-user mail accounts", () => {
  it("mints accounts on the configured domain and never lists another user's", async () => {
    const { deps, alice, bob } = await twoUsers();
    const first = await createAccount(deps, alice);
    const second = await createAccount(deps, bob);

    expect(first.address.endsWith("@example.com")).toBe(true);
    expect(second.address).not.toBe(first.address);

    const aliceList = (await (
      await request(deps, alice, "/mail/accounts")
    ).json()) as { accounts: WireAccount[] };
    const bobList = (await (
      await request(deps, bob, "/mail/accounts")
    ).json()) as { accounts: WireAccount[] };
    expect(aliceList.accounts.map((account) => account.id)).toEqual([first.id]);
    expect(bobList.accounts.map((account) => account.id)).toEqual([second.id]);

    // Bob cannot delete Alice's account.
    expect(
      (await request(deps, bob, `/mail/accounts/${first.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
  });

  it("ingests a shared received email into each owner's copy", async () => {
    const { deps, resend, alice, bob } = await twoUsers();
    const aliceAccount = await createAccount(deps, alice);
    const bobAccount = await createAccount(deps, bob);

    const recipients = [aliceAccount.address, bobAccount.address];
    resend.listResponse = {
      object: "list",
      has_more: false,
      data: [{ id: "e_shared", from: "sender@example.com", to: recipients }],
    };
    resend.getResponse = inbound(recipients);

    const aliceSync = (await (
      await request(deps, alice, "/mail/sync", { method: "POST" })
    ).json()) as { newMessages: number; accountIds: number[] };
    const bobSync = (await (
      await request(deps, bob, "/mail/sync", { method: "POST" })
    ).json()) as { newMessages: number; accountIds: number[] };
    expect(aliceSync).toEqual({ newMessages: 1, accountIds: [aliceAccount.id] });
    expect(bobSync).toEqual({ newMessages: 1, accountIds: [bobAccount.id] });

    // The second sync is idempotent for each user.
    const again = (await (
      await request(deps, alice, "/mail/sync", { method: "POST" })
    ).json()) as { newMessages: number };
    expect(again.newMessages).toBe(0);

    const aliceMessages = (await (
      await request(deps, alice, `/mail/accounts/${aliceAccount.id}/messages`)
    ).json()) as { messages: { id: number; toAddress?: string }[] };
    expect(aliceMessages.messages).toHaveLength(1);
    const messageId = aliceMessages.messages[0].id;

    // Bob cannot open, mark, delete or label Alice's message.
    expect(
      (await request(deps, bob, `/mail/messages/${messageId}`)).status,
    ).toBe(404);
    expect(
      (
        await request(deps, bob, `/mail/messages/${messageId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isRead: true }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await request(deps, bob, `/mail/messages/${messageId}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
    expect(
      (await request(deps, bob, `/mail/accounts/${aliceAccount.id}/messages`)).status,
    ).toBe(404);
  });

  it("drops domain mail that matches none of the user's accounts", async () => {
    const { deps, resend, alice } = await twoUsers();
    await createAccount(deps, alice);
    resend.listResponse = {
      object: "list",
      has_more: false,
      data: [{ id: "e_foreign", to: ["nobody@example.com"] }],
    };
    resend.getResponse = inbound(["nobody@example.com"]);

    const body = (await (
      await request(deps, alice, "/mail/sync", { method: "POST" })
    ).json()) as { newMessages: number };
    expect(body.newMessages).toBe(0);
    expect(resend.calls.some((call) => call.type === "get")).toBe(false);
  });

  it("tombstones a delete so the next sync does not reimport it", async () => {
    const { deps, resend, alice } = await twoUsers();
    const account = await createAccount(deps, alice);
    resend.listResponse = {
      object: "list",
      has_more: false,
      data: [{ id: "e_shared", to: [account.address] }],
    };
    resend.getResponse = inbound([account.address]);
    await request(deps, alice, "/mail/sync", { method: "POST" });

    const list = (await (
      await request(deps, alice, `/mail/accounts/${account.id}/messages`)
    ).json()) as { messages: { id: number }[] };
    expect(
      (await request(deps, alice, `/mail/messages/${list.messages[0].id}`, { method: "DELETE" }))
        .status,
    ).toBe(204);

    const again = (await (
      await request(deps, alice, "/mail/sync", { method: "POST" })
    ).json()) as { newMessages: number };
    expect(again.newMessages).toBe(0);
  });
});

describe("per-user labels", () => {
  it("seeds starter labels and keeps them per user", async () => {
    const { deps, alice, bob } = await twoUsers();
    await createAccount(deps, alice);

    const aliceLabels = (await (
      await request(deps, alice, "/mail/labels")
    ).json()) as { labels: WireLabel[] };
    expect(aliceLabels.labels.map((label) => label.name)).toEqual([
      "Clients",
      "Receipts",
      "Newsletters",
      "Personal",
    ]);

    const bobLabels = (await (
      await request(deps, bob, "/mail/labels")
    ).json()) as { labels: WireLabel[] };
    // Seeding is per user: the ids overlap by value only in each user's space.
    expect(
      bobLabels.labels.some((label) => label.id === aliceLabels.labels[0].id),
    ).toBe(false);

    expect(
      (
        await request(deps, bob, `/mail/labels/${aliceLabels.labels[0].id}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);
  });

  it("creates labels and attaches them to a message", async () => {
    const { deps, resend, alice, bob } = await twoUsers();
    const account = await createAccount(deps, alice);
    resend.listResponse = {
      object: "list",
      has_more: false,
      data: [{ id: "e_shared", to: [account.address] }],
    };
    resend.getResponse = inbound([account.address]);
    await request(deps, alice, "/mail/sync", { method: "POST" });

    const labels = (await (
      await request(deps, alice, "/mail/labels")
    ).json()) as { labels: WireLabel[] };
    const created = await request(deps, alice, "/mail/labels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Invoices", color: "pink" }),
    });
    expect(created.status).toBe(201);
    const invoices = (await created.json()) as WireLabel;
    expect(invoices.color).toBe("pink");

    // A duplicate name is rejected case-insensitively.
    expect(
      (
        await request(deps, alice, "/mail/labels", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "invoices", color: "blue" }),
        })
      ).status,
    ).toBe(409);

    const list = (await (
      await request(deps, alice, `/mail/accounts/${account.id}/messages`)
    ).json()) as { messages: { id: number; labelIds: number[] }[] };
    const messageId = list.messages[0].id;
    expect(list.messages[0].labelIds).toEqual([]);

    expect(
      (
        await request(deps, alice, `/mail/messages/${messageId}/labels`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ labelId: invoices.id }),
        })
      ).status,
    ).toBe(204);

    const after = (await (
      await request(deps, alice, `/mail/accounts/${account.id}/messages`)
    ).json()) as { messages: { labelIds: number[] }[] };
    expect(after.messages[0].labelIds).toEqual([invoices.id]);

    // Bob cannot attach Alice's label to anything, or remove it.
    expect(
      (
        await request(deps, bob, `/mail/messages/${messageId}/labels`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ labelId: invoices.id }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(deps, bob, `/mail/messages/${messageId}/labels/${invoices.id}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await request(deps, alice, `/mail/messages/${messageId}/labels/${invoices.id}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(204);
    expect(
      (await (
        await request(deps, alice, `/mail/accounts/${account.id}/messages`)
      ).json()) as { messages: { labelIds: number[] }[] },
    ).toMatchObject({ messages: [{ labelIds: [] }] });

    // Deleting the label removes it from every message.
    expect(
      (await request(deps, alice, `/mail/labels/${invoices.id}`, { method: "DELETE" }))
        .status,
    ).toBe(204);
    expect(
      (await request(deps, alice, `/mail/labels/${invoices.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
  });
});

describe("scoped sending", () => {
  it("sends only from an account the user owns", async () => {
    const { deps, resend, alice, bob } = await twoUsers();
    const own = await createAccount(deps, alice);
    const foreign = await createAccount(deps, bob);

    const rejected = await request(deps, alice, "/mail/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accountId: foreign.id,
        to: "friend@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
      }),
    });
    expect(rejected.status).toBe(404);
    expect(resend.calls.filter((call) => call.type === "send")).toHaveLength(0);

    const sent = await request(deps, alice, "/mail/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accountId: own.id,
        to: "friend@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
      }),
    });
    expect(sent.status).toBe(200);
    expect(resend.calls.find((call) => call.type === "send")).toEqual({
      type: "send",
      input: {
        from: own.address,
        to: "friend@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: undefined,
      },
    });
  });

  it("imports an existing minted address, idempotently and per owner", async () => {
    const { deps, alice, bob } = await twoUsers();
    const address = "opal-grove-617@example.com";
    const body = JSON.stringify({ address });

    const first = await request(deps, alice, "/mail/accounts/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(first.status).toBe(201);
    const account = (await first.json()) as WireAccount;
    expect(account.address).toBe(address);
    expect(account.name).toBe("Opal Grove 617");

    // Re-importing the same address for the same owner is idempotent.
    const again = await request(deps, alice, "/mail/accounts/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as WireAccount).id).toBe(account.id);

    // Another user cannot claim an address that is already owned.
    const taken = await request(deps, bob, "/mail/accounts/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(taken.status).toBe(409);
  });

  it("rejects an import that is not a minted address on the domain", async () => {
    const { deps, alice } = await twoUsers();
    for (const address of ["not-an-address@example.com", "opal-grove-617@other.com"]) {
      const response = await request(deps, alice, "/mail/accounts/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      });
      expect(response.status).toBe(400);
    }
  });
});
