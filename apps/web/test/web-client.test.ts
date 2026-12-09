import "fake-indexeddb/auto";
import type { MailRefreshPayload, PollAuthErrorPayload } from "@nullinbox/client";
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

interface FakeMailbox {
  list: unknown;
  detail: Record<string, unknown>;
  onSend?: (body: unknown) => void;
}

function fakeFetch(mailbox: FakeMailbox): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input), "http://localhost");

    if (url.pathname === "/api/session") {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({
        authenticated: true,
        domain: "nullinbox.fun",
        isAdmin: false,
      });
    }

    if (url.pathname === "/api/mail/receiving") {
      return Response.json(mailbox.list);
    }

    if (url.pathname.startsWith("/api/mail/receiving/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/mail/receiving/".length));
      const detail = mailbox.detail[id];
      if (detail === undefined) {
        return Response.json(
          { error: { code: "not_found", message: "No such message" } },
          { status: 404 },
        );
      }
      return Response.json(detail);
    }

    if (url.pathname === "/api/mail/send") {
      const body = JSON.parse(String(init?.body ?? "null")) as unknown;
      mailbox.onSend?.(body);
      return Response.json({ id: "sent_1" });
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
  it("polls matching mail, stays idempotent, sends, and emits a refresh", async () => {
    const store = createMailStore({
      dbName: uniqueDb(),
      sanitize: (html) => html,
      now: () => "2026-12-09T00:00:00.000Z",
    });
    const account = await store.insertAccount("jazz-hornet-42@nullinbox.fun");

    const sent: unknown[] = [];
    const fetchImpl = fakeFetch({
      list: {
        has_more: false,
        data: [
          {
            id: "e_1",
            from: "sender@example.com",
            to: ["jazz-hornet-42@nullinbox.fun"],
          },
          {
            id: "e_foreign",
            from: "stranger@example.com",
            to: ["nobody@nullinbox.fun"],
          },
        ],
      },
      detail: { e_1: inbound },
      onSend: (body) => sent.push(body),
    });

    const client = createWebClient({
      fetchImpl,
      store,
      sanitize: (html) => html,
      autoPoll: false,
      random: () => 0.5,
    });
    const refreshes: MailRefreshPayload[] = [];
    client.onMailRefresh((payload) => refreshes.push(payload));

    const auth = await client.getAuthStatus();
    expect(auth).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: false,
    });

    await client.pollNow();
    const messages = await client.listMessages(account.id);
    expect(messages.map((message) => message.fromAddress)).toEqual([
      "sender@example.com",
    ]);
    expect(refreshes.at(-1)).toEqual({ accountId: account.id, newMessages: 1 });

    await client.pollNow();
    expect(await client.listMessages(account.id)).toHaveLength(1);
    expect(refreshes.at(-1)).toEqual({ accountId: null, newMessages: 0 });

    const receipt = await client.sendEmail(
      account.id,
      "friend@example.com",
      "Hello",
      "<p>Hello</p>",
      "Hello",
    );
    expect(receipt.id).toBe("sent_1");
    expect(sent[0]).toMatchObject({
      from: "jazz-hornet-42@nullinbox.fun",
      to: "friend@example.com",
      subject: "Hello",
    });
  });

  it("mints and stores an account on the login domain", async () => {
    const store = createMailStore({ dbName: uniqueDb(), sanitize: (html) => html });
    const client = createWebClient({
      fetchImpl: fakeFetch({ list: { has_more: false, data: [] }, detail: {} }),
      store,
      sanitize: (html) => html,
      autoPoll: false,
      random: () => 0.5,
    });

    await client.getAuthStatus();
    const account = await client.addAccount();

    expect(account.address).toMatch(/^[a-z]+-[a-z]+-\d+@nullinbox\.fun$/);
    expect(account.name).toBe(displayName(account.address.split("@")[0]));
    expect(await client.listAccounts()).toHaveLength(1);
  });

  it("reports an expired session when a poll gets a 401", async () => {
    const store = createMailStore({ dbName: uniqueDb(), sanitize: (html) => html });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/session") {
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({
          authenticated: true,
          domain: "nullinbox.fun",
          isAdmin: false,
        });
      }
      return Response.json(
        { error: { code: "unauthorized", message: "Session expired" } },
        { status: 401 },
      );
    };

    const client = createWebClient({
      fetchImpl,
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