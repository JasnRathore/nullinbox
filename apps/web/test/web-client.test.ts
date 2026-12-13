import "fake-indexeddb/auto";
import type {
  Account,
  Label,
  MailRefreshPayload,
  MessageSummary,
  PollAuthErrorPayload,
} from "@nullinbox/client";
import { describe, expect, it } from "vitest";

import { createWebClient } from "../src/lib/web-client/client";
import { selectAccount } from "../src/lib/web-client/foreign";
import {
  ADJECTIVES,
  displayName,
  mintLocalPart,
  NOUNS,
} from "../src/lib/web-client/mint";
import { createMailStore } from "../src/lib/web-client/store";

let dbCounter = 0;
function uniqueDb(): string {
  dbCounter += 1;
  return `nullinbox-test-${Date.now()}-${dbCounter}`;
}

const inbound = {
  id: "e_1",
  from: "sender@example.com",
  to: ["Jazz-Hornet-42@nullinbox.fun"],
  created_at: "2026-12-09T10:00:00.000Z",
  subject: "Hello",
  text: "Hi",
  html: "<p>Hi</p>",
  message_id: "<m@example.com>",
  headers: { from: "sender@example.com" },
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

const createdAt = "2026-12-09T00:00:00.000Z";

interface ApiMessage extends MessageSummary {
  toAddress: string;
  recipients: string[];
  cc: string | null;
  bcc: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: never[];
}

interface ApiState {
  accounts: Account[];
  messages: ApiMessage[];
  labels: Label[];
  pendingSync: number;
  sent: unknown[];
  unauthorized?: boolean;
}

function newState(): ApiState {
  return { accounts: [], messages: [], labels: [], pendingSync: 1, sent: [] };
}

function bodyOf(init?: RequestInit): unknown {
  return JSON.parse(String(init?.body ?? "null")) as unknown;
}

/** A small in-memory stand-in for the server mail API. */
function fakeApi(state: ApiState): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const parts = url.pathname.split("/").filter((part) => part.length > 0);

    if (url.pathname === "/api/session") {
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({
        authenticated: true,
        domain: "nullinbox.fun",
        isAdmin: false,
      });
    }

    if (state.unauthorized) {
      return Response.json(
        { error: { code: "unauthorized", message: "Session expired" } },
        { status: 401 },
      );
    }

    if (url.pathname === "/api/mail/accounts") {
      if (method === "POST") {
        const account: Account = {
          id: state.accounts.length + 1,
          address: "jazz-hornet-42@nullinbox.fun",
          name: "Jazz Hornet 42",
          createdAt,
        };
        state.accounts.push(account);
        return Response.json(account, { status: 201 });
      }
      return Response.json({ accounts: state.accounts });
    }

    if (parts[0] === "api" && parts[1] === "mail" && parts[2] === "accounts") {
      const id = Number(parts[3]);
      if (parts.length === 4 && method === "DELETE") {
        state.accounts = state.accounts.filter((account) => account.id !== id);
        return new Response(null, { status: 204 });
      }
      if (parts.length === 5 && parts[4] === "messages") {
        return Response.json({
          messages: state.messages.filter((message) => message.accountId === id),
        });
      }
    }

    if (url.pathname === "/api/mail/sync" && method === "POST") {
      const account = state.accounts[0];
      if (account !== undefined && state.pendingSync > 0) {
        state.pendingSync -= 1;
        state.messages.push({
          id: state.messages.length + 1,
          accountId: account.id,
          fromAddress: "sender@example.com",
          subject: "Hello",
          receivedAt: createdAt,
          isRead: false,
          hasAttachments: true,
          labelIds: [],
          toAddress: account.address,
          recipients: [account.address],
          cc: null,
          bcc: null,
          bodyText: "Hi",
          bodyHtml: "<p>Hi</p>",
          attachments: [],
        });
        return Response.json({ newMessages: 1, accountIds: [account.id] });
      }
      return Response.json({ newMessages: 0, accountIds: [] });
    }

    if (url.pathname === "/api/mail/send" && method === "POST") {
      state.sent.push(bodyOf(init));
      return Response.json({ id: "sent_1" });
    }

    if (parts[0] === "api" && parts[1] === "mail" && parts[2] === "messages") {
      const id = Number(parts[3]);
      const message = state.messages.find((item) => item.id === id);
      if (message === undefined) {
        return Response.json(
          { error: { code: "message_not_found", message: "No such message" } },
          { status: 404 },
        );
      }
      if (parts.length === 4 && method === "GET") {
        return Response.json(message);
      }
      if (parts.length === 4 && method === "PATCH") {
        const body = bodyOf(init) as { isRead?: boolean };
        message.isRead = body.isRead === true;
        return new Response(null, { status: 204 });
      }
      if (parts.length === 4 && method === "DELETE") {
        state.messages = state.messages.filter((item) => item.id !== id);
        return new Response(null, { status: 204 });
      }
      if (parts.length === 5 && parts[4] === "labels" && method === "POST") {
        const body = bodyOf(init) as { labelId: number };
        message.labelIds = [...new Set([...(message.labelIds ?? []), body.labelId])];
        return new Response(null, { status: 204 });
      }
      if (parts.length === 6 && parts[4] === "labels" && method === "DELETE") {
        const labelId = Number(parts[5]);
        message.labelIds = (message.labelIds ?? []).filter(
          (existing) => existing !== labelId,
        );
        return new Response(null, { status: 204 });
      }
    }

    if (url.pathname === "/api/mail/labels") {
      if (method === "POST") {
        const body = bodyOf(init) as { name: string; color: Label["color"] };
        const label: Label = {
          id: state.labels.length + 1,
          name: body.name,
          color: body.color,
        };
        state.labels.push(label);
        return Response.json(label, { status: 201 });
      }
      return Response.json({ labels: state.labels });
    }

    if (parts[0] === "api" && parts[1] === "mail" && parts[2] === "labels") {
      const id = Number(parts[3]);
      if (parts.length === 4 && method === "DELETE") {
        state.labels = state.labels.filter((label) => label.id !== id);
        for (const message of state.messages) {
          message.labelIds = (message.labelIds ?? []).filter(
            (existing) => existing !== id,
          );
        }
        return new Response(null, { status: 204 });
      }
    }

    return Response.json(
      { error: { code: "not_found", message: "Not found" } },
      { status: 404 },
    );
  };
}

describe("address minting", () => {
  it("mints adjective-noun-number from the shared word lists", () => {
    const parts = mintLocalPart(() => 0).split("-");
    expect(parts).toHaveLength(3);
    expect(ADJECTIVES).toContain(parts[0]);
    expect(NOUNS).toContain(parts[1]);
    const number = Number(parts[2]);
    expect(number).toBeGreaterThanOrEqual(1);
    expect(number).toBeLessThanOrEqual(999);
  });

  it("stays inside the documented number range for any random value", () => {
    for (const value of [0, 0.25, 0.5, 0.75, 0.999999]) {
      const number = Number(mintLocalPart(() => value).split("-")[2]);
      expect(number).toBeGreaterThanOrEqual(1);
      expect(number).toBeLessThanOrEqual(999);
    }
  });

  it("title-cases the local part", () => {
    expect(displayName("jazz-hornet-42")).toBe("Jazz Hornet 42");
    expect(displayName("amber-otter-1")).toBe("Amber Otter 1");
  });
});

describe("foreign-mail rule", () => {
  const accounts = [
    { id: 1, address: "jazz-hornet-42@nullinbox.fun" },
    { id: 2, address: "quiet-heron-7@nullinbox.fun" },
  ];

  it("matches case-insensitively with surrounding whitespace", () => {
    const match = selectAccount(
      ["other@example.com", " Jazz-Hornet-42@nullinbox.fun "],
      accounts,
    );
    expect(match?.accountId).toBe(1);
    expect(match?.address).toBe("jazz-hornet-42@nullinbox.fun");
  });

  it("uses the first matching recipient as the tie-break", () => {
    const match = selectAccount(
      ["quiet-heron-7@nullinbox.fun", "jazz-hornet-42@nullinbox.fun"],
      accounts,
    );
    expect(match?.accountId).toBe(2);
  });

  it("drops mail that matches no account", () => {
    expect(selectAccount(["nobody@nullinbox.fun"], accounts)).toBeNull();
  });
});

describe("browser store", () => {
  it("stores a message, reads it back, marks it read, and tombstones a delete", async () => {
    const store = createMailStore({
      dbName: uniqueDb(),
      sanitize: (html) => html,
      now: () => "2026-12-09T00:00:00.000Z",
    });
    const account = await store.insertAccount("jazz-hornet-42@nullinbox.fun");

    expect(await store.insertMessage(account.id, inbound)).toBe(true);
    expect(await store.insertMessage(account.id, inbound)).toBe(false);

    const list = await store.listMessages(account.id);
    expect(list).toHaveLength(1);
    expect(list[0].hasAttachments).toBe(true);

    const full = await store.getMessage(list[0].id);
    expect(full?.bodyHtml).toBe("<p>Hi</p>");
    expect(full?.attachments).toHaveLength(1);
    expect(full?.attachments[0].id).toBe("att_1");

    await store.markRead(list[0].id, true);
    expect((await store.listMessages(account.id))[0].isRead).toBe(true);

    expect(await store.deleteMessage(list[0].id)).toBe(true);
    expect(await store.listMessages(account.id)).toHaveLength(0);
    expect(await store.isKnown("e_1")).toBe(true);
  });

  it("deletes an account and only that account's mail", async () => {
    const store = createMailStore({ dbName: uniqueDb(), sanitize: (html) => html });
    const first = await store.insertAccount("first-1@nullinbox.fun");
    const second = await store.insertAccount("second-2@nullinbox.fun");

    await store.insertMessage(first.id, {
      ...inbound,
      id: "e_first",
      to: ["first-1@nullinbox.fun"],
    });
    await store.insertMessage(second.id, {
      ...inbound,
      id: "e_second",
      to: ["second-2@nullinbox.fun"],
    });

    expect(await store.deleteAccount(first.id)).toBe(true);
    expect(await store.listMessages(first.id)).toHaveLength(0);
    expect(await store.listMessages(second.id)).toHaveLength(1);
  });
});

describe("web MailClient", () => {
  it("uses the server for accounts, sync, messages, labels and sending", async () => {
    const store = createMailStore({ dbName: uniqueDb(), sanitize: (html) => html });
    const state = newState();
    const client = createWebClient({
      fetchImpl: fakeApi(state),
      store,
      sanitize: (html) => html,
      autoPoll: false,
    });

    const auth = await client.getAuthStatus();
    expect(auth).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: false,
    });

    expect(await client.listAccounts()).toEqual([]);
    const account = await client.addAccount();
    expect(account.address).toBe("jazz-hornet-42@nullinbox.fun");
    expect(account.name).toBe("Jazz Hornet 42");
    expect((await client.listAccounts()).map((item) => item.id)).toEqual([
      account.id,
    ]);

    const refreshes: MailRefreshPayload[] = [];
    client.onMailRefresh((payload) => refreshes.push(payload));

    await client.pollNow();
    expect(refreshes.at(-1)).toEqual({ accountId: account.id, newMessages: 1 });

    const messages = await client.listMessages(account.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      fromAddress: "sender@example.com",
      hasAttachments: true,
      isRead: false,
      labelIds: [],
    });

    await client.markRead(messages[0].id, true);
    expect((await client.listMessages(account.id))[0].isRead).toBe(true);

    const full = await client.getMessage(messages[0].id);
    expect(full.bodyHtml).toBe("<p>Hi</p>");

    await client.pollNow();
    expect(refreshes.at(-1)).toEqual({ accountId: null, newMessages: 0 });

    const receipt = await client.sendEmail(
      account.id,
      "friend@example.com",
      "Hello",
      "<p>Hello</p>",
      "Hello",
    );
    expect(receipt.id).toBe("sent_1");
    expect(state.sent[0]).toMatchObject({
      accountId: account.id,
      to: "friend@example.com",
      subject: "Hello",
    });

    expect(await client.listLabels?.()).toEqual([]);
    const label = await client.createLabel?.("Invoices", "pink");
    expect(label).toEqual({ id: 1, name: "Invoices", color: "pink" });

    await client.setMessageLabel?.(messages[0].id, 1, true);
    expect((await client.listMessages(account.id))[0].labelIds).toEqual([1]);
    await client.setMessageLabel?.(messages[0].id, 1, false);
    expect((await client.listMessages(account.id))[0].labelIds).toEqual([]);

    await client.deleteLabel?.(1);
    expect(await client.listLabels?.()).toEqual([]);

    await client.deleteMessage(messages[0].id);
    expect(await client.listMessages(account.id)).toEqual([]);

    await client.deleteAccount(account.id);
    expect(await client.listAccounts()).toEqual([]);
  });

  it("reports an expired session when a sync gets a 401", async () => {
    const store = createMailStore({ dbName: uniqueDb(), sanitize: (html) => html });
    const state = newState();
    state.unauthorized = true;
    const client = createWebClient({
      fetchImpl: fakeApi(state),
      store,
      sanitize: (html) => html,
      autoPoll: false,
    });
    const errors: PollAuthErrorPayload[] = [];
    client.onPollAuthError((payload) => errors.push(payload));

    await client.getAuthStatus();
    await client.pollNow();

    expect(errors.at(-1)?.code).toBe("session_expired");
  });
});
