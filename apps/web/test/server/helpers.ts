import { createClient } from "@libsql/client";

import { dispatch } from "../../src/lib/server/handlers";
import { createMailStoreFromClient } from "../../src/lib/server/mail-db";
import { hashPassword } from "../../src/lib/server/password";
import { createLoginThrottle } from "../../src/lib/server/throttle";
import type {
  Deps,
  Env,
  Json,
  MailStore,
  ReceivingListParams,
  ResendClient,
  SendInput,
  UserRow,
  UserStore,
} from "../../src/lib/server/types";

// Fake, non-secret values used only by the offline test suite. None of these
// is a real environment value.
export const TEST_ENV: Env = {
  resendKey: "re_test_fake_key",
  domain: "example.com",
  sessionSecret: "test-fake-session-secret-000000000000000000",
  sessionTtlSeconds: 3600,
  tursoUrl: "libsql://test.invalid",
  tursoToken: "test-fake-turso-token",
};

let cachedHash: string | undefined;
export const TEST_PASSWORD = "correct-horse-battery-staple";
export async function testPasswordHash(): Promise<string> {
  if (cachedHash === undefined) {
    cachedHash = await hashPassword(TEST_PASSWORD);
  }
  return cachedHash;
}

export class FakeUserStore implements UserStore {
  private readonly byId = new Map<number, UserRow>();
  private nextId = 1;
  pingError: Error | null = null;

  seed(username: string, passwordHash: string, isAdmin = false): UserRow {
    const row: UserRow = {
      id: this.nextId++,
      username,
      passwordHash,
      isAdmin,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    this.byId.set(row.id, row);
    return row;
  }

  async ping(): Promise<void> {
    if (this.pingError !== null) {
      throw this.pingError;
    }
  }

  async ensureSchema(): Promise<void> {}

  async getUserById(id: number): Promise<UserRow | null> {
    return this.byId.get(id) ?? null;
  }

  async getUserByUsername(username: string): Promise<UserRow | null> {
    const target = username.toLowerCase();
    for (const row of this.byId.values()) {
      if (row.username.toLowerCase() === target) {
        return row;
      }
    }
    return null;
  }

  async listUsers(): Promise<UserRow[]> {
    return [...this.byId.values()].sort((a, b) => a.id - b.id);
  }

  async createUser(
    username: string,
    passwordHash: string,
    isAdmin: boolean,
  ): Promise<UserRow> {
    const existing = await this.getUserByUsername(username);
    if (existing !== null) {
      existing.passwordHash = passwordHash;
      existing.isAdmin = existing.isAdmin || isAdmin;
      return existing;
    }
    return this.seed(username, passwordHash, isAdmin);
  }

  async setAdmin(id: number, isAdmin: boolean): Promise<UserRow | null> {
    const row = this.byId.get(id);
    if (row === undefined) {
      return null;
    }
    row.isAdmin = isAdmin;
    return row;
  }

  async setPassword(id: number, passwordHash: string): Promise<boolean> {
    const row = this.byId.get(id);
    if (row === undefined) {
      return false;
    }
    row.passwordHash = passwordHash;
    return true;
  }

  async deleteUser(username: string): Promise<boolean> {
    const row = await this.getUserByUsername(username);
    if (row === null) {
      return false;
    }
    this.byId.delete(row.id);
    return true;
  }

  async deleteUserById(id: number): Promise<boolean> {
    return this.byId.delete(id);
  }
}

type ResendCall =
  | { type: "list"; params: ReceivingListParams }
  | { type: "get"; id: string }
  | { type: "send"; input: SendInput };

export class FakeResendClient implements ResendClient {
  readonly calls: ResendCall[] = [];
  listResponse: Json = { object: "list", has_more: false, data: [] };
  getResponse: Json = { id: "e_1", subject: "hello" };
  sendResponse: { id: string } = { id: "e_sent" };
  error: Error | null = null;

  async listReceiving(params: ReceivingListParams): Promise<Json> {
    this.calls.push({ type: "list", params });
    if (this.error !== null) throw this.error;
    return this.listResponse;
  }

  async getReceiving(id: string): Promise<Json> {
    this.calls.push({ type: "get", id });
    if (this.error !== null) throw this.error;
    return this.getResponse;
  }

  async sendEmail(input: SendInput): Promise<{ id: string }> {
    this.calls.push({ type: "send", input });
    if (this.error !== null) throw this.error;
    return this.sendResponse;
  }
}

export function makeDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    env: overrides.env ?? TEST_ENV,
    users: overrides.users ?? new FakeUserStore(),
    mail:
      overrides.mail ??
      createMailStoreFromClient(createClient({ url: ":memory:" })),
    resend: overrides.resend ?? new FakeResendClient(),
    throttle: overrides.throttle ?? createLoginThrottle(),
  };
}

/** A minimal request surface that dispatches through the route table. */
export function appWith(deps: Deps) {
  return {
    request(path: string, init?: RequestInit): Promise<Response> {
      const request = new Request(new URL(path, "http://test.local"), init);
      return dispatch(request, deps);
    },
  };
}

export interface Seeded {
  deps: Deps;
  users: FakeUserStore;
  resend: FakeResendClient;
}

/** A deps bundle with one user `alice` whose password is `TEST_PASSWORD`. */
export async function seededDeps(overrides: Partial<Deps> = {}): Promise<Seeded> {
  const users = new FakeUserStore();
  users.seed("alice", await testPasswordHash());
  const resend = new FakeResendClient();
  const deps = makeDeps({ users, resend, ...overrides });
  return { deps, users, resend };
}

export async function login(
  deps: Deps,
  username = "alice",
  password = TEST_PASSWORD,
): Promise<Response> {
  return appWith(deps).request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

export async function tokenFor(deps: Deps): Promise<string> {
  const response = await login(deps);
  const body = (await response.json()) as { token: string };
  return body.token;
}