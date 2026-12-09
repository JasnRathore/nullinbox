import type {
  Account,
  AdminUser,
  AuthStatus,
  CmdError,
  MailClient,
  MailRefreshPayload,
  MessageFull,
  MessageSummary,
  PollAuthErrorPayload,
  SendReceipt,
  Settings,
  Theme,
} from "@nullinbox/client";

import { selectAccount } from "./foreign";
import { displayName, mintLocalPart } from "./mint";
import { sanitizeHtml } from "./sanitize";
import {
  createMailStore,
  type MailStore,
  type ReceivedDetail,
} from "./store";

export interface WebClientOptions {
  fetchImpl?: typeof fetch;
  store?: MailStore;
  sanitize?: (html: string) => string;
  random?: () => number;
  pollIntervalMs?: number;
  autoPoll?: boolean;
}

const MAX_MINT_ATTEMPTS = 5;
const DEFAULT_POLL_MS = 30_000;
const MAX_PAGES_PER_POLL = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function isConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "ConstraintError"
  );
}

function cmdError(code: string, message: string): CmdError {
  return { code, message };
}

/** Read a JSON error body into the shared `{ code, message }` shape. */
async function responseError(response: Response): Promise<CmdError> {
  let code = "unexpected_error";
  let message = `The request failed with status ${response.status}.`;
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message;
  } catch {
    // Keep the status fallback.
  }
  return cmdError(code, message);
}

function networkError(error: unknown): CmdError {
  return cmdError(
    "network_error",
    error instanceof Error ? error.message : "The network request failed.",
  );
}

/**
 * The web `MailClient`. It calls the same-origin `/api` routes with the
 * httpOnly session cookie and keeps accounts, messages, and tombstones in
 * IndexedDB. See docs/WEB_PLATFORM.md decisions 25 and 27.
 */
export function createWebClient(options: WebClientOptions = {}): MailClient {
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));
  const sanitize = options.sanitize ?? sanitizeHtml;
  const random = options.random ?? Math.random;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
  const autoPoll = options.autoPoll ?? true;
  const store = options.store ?? createMailStore({ sanitize });

  let authenticated = false;
  let domain: string | null = null;

  const refreshHandlers = new Set<(payload: MailRefreshPayload) => void>();
  const authErrorHandlers = new Set<(payload: PollAuthErrorPayload) => void>();

  let inFlight: Promise<void> | null = null;
  let timer: number | null = null;
  let visibilityBound = false;

  async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(path, { credentials: "same-origin", ...init });
    } catch (error) {
      throw networkError(error);
    }
    if (!response.ok) throw await responseError(response);
    return (await response.json()) as T;
  }

  async function applyAuth(status: AuthStatus): Promise<AuthStatus> {
    authenticated = status.authenticated;

    if (status.domain !== null) {
      domain = status.domain;
      await store.setConfig("domain", status.domain);
    } else {
      domain = await store.getConfig("domain");
    }

    if (authenticated) ensureTimer();
    return { ...status, domain };
  }

  async function getAuthStatus(): Promise<AuthStatus> {
    const status = await jsonRequest<AuthStatus>("/api/session");
    return applyAuth(status);
  }

  function emitRefresh(payload: MailRefreshPayload): void {
    for (const handler of refreshHandlers) handler(payload);
  }

  function emitAuthError(payload: PollAuthErrorPayload): void {
    for (const handler of authErrorHandlers) handler(payload);
  }

  async function expireSession(): Promise<void> {
    authenticated = false;
    try {
      await fetchImpl("/api/session", { method: "DELETE", credentials: "same-origin" });
    } catch {
      // The local state is already logged out.
    }
    emitAuthError({
      code: "session_expired",
      message: "Your session expired. Log in again.",
    });
  }

  async function runPoll(): Promise<void> {
    if (!authenticated) return;

    const accounts = await store.listAccounts();
    const changed = new Set<number>();
    let newMessages = 0;
    let after: string | undefined;

    for (let page = 0; page < MAX_PAGES_PER_POLL; page += 1) {
      const query = new URLSearchParams({ limit: "100" });
      if (after !== undefined) query.set("after", after);

      let response: Response;
      try {
        response = await fetchImpl(`/api/mail/receiving?${query.toString()}`, {
          credentials: "same-origin",
        });
      } catch {
        return; // A transient network failure; retry on the next cycle.
      }

      if (response.status === 401) {
        await expireSession();
        return;
      }
      if (!response.ok) return;

      let body: { has_more?: unknown; data?: unknown };
      try {
        body = (await response.json()) as typeof body;
      } catch {
        return;
      }

      const entries = Array.isArray(body.data) ? body.data : [];
      for (const entry of entries) {
        if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0) {
          continue;
        }
        const id = entry.id;
        if (await store.isKnown(id)) continue;

        const match = selectAccount(stringArray(entry.to), accounts);
        if (match === null) continue;

        let detailResponse: Response;
        try {
          detailResponse = await fetchImpl(
            `/api/mail/receiving/${encodeURIComponent(id)}`,
            { credentials: "same-origin" },
          );
        } catch {
          continue;
        }
        if (detailResponse.status === 401) {
          await expireSession();
          return;
        }
        if (!detailResponse.ok) continue;

        let detail: ReceivedDetail;
        try {
          detail = (await detailResponse.json()) as ReceivedDetail;
        } catch {
          continue;
        }

        if (await store.insertMessage(match.accountId, detail)) {
          newMessages += 1;
          changed.add(match.accountId);
        }
      }

      const last = entries[entries.length - 1];
      after = isRecord(last) && typeof last.id === "string" ? last.id : undefined;
      if (body.has_more !== true || after === undefined) break;
    }

    emitRefresh({
      accountId: changed.size === 1 ? [...changed][0] : null,
      newMessages,
    });
  }

  function pollNow(): Promise<void> {
    if (!authenticated) return Promise.resolve();
    if (inFlight !== null) return inFlight;
    inFlight = runPoll().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function ensureTimer(): void {
    if (!autoPoll || typeof window === "undefined" || timer !== null) return;

    timer = window.setInterval(() => {
      if (authenticated && document.visibilityState === "visible") {
        void pollNow().catch(() => {});
      }
    }, pollIntervalMs);

    if (!visibilityBound) {
      visibilityBound = true;
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && authenticated) {
          void pollNow().catch(() => {});
        }
      });
    }
  }

  async function mintAndInsert(): Promise<Account> {
    const addressDomain = domain ?? (await store.getConfig("domain"));
    if (addressDomain === null || addressDomain.length === 0) {
      throw cmdError("config_error", "Log in first so the app learns the mail domain.");
    }

    for (let attempt = 0; attempt < MAX_MINT_ATTEMPTS; attempt += 1) {
      const localPart = mintLocalPart(random);
      const address = `${localPart}@${addressDomain}`;
      try {
        return await store.insertAccount(address, displayName(localPart));
      } catch (error) {
        if (isConstraintError(error)) continue;
        throw cmdError("database_error", "Could not save the new account.");
      }
    }

    throw cmdError(
      "mint_collision",
      `Could not mint a unique address after ${MAX_MINT_ATTEMPTS} attempts.`,
    );
  }

  return {
    async getAuthStatus() {
      return getAuthStatus();
    },

    async refreshAuthStatus() {
      return getAuthStatus();
    },

    async login(username, password) {
      const status = await jsonRequest<AuthStatus>("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      return applyAuth(status);
    },

    async logout() {
      let response: Response;
      try {
        response = await fetchImpl("/api/session", {
          method: "DELETE",
          credentials: "same-origin",
        });
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
      authenticated = false;
    },

    async getSettings(): Promise<Settings> {
      const stored = await store.getConfig("theme");
      const theme: Theme =
        stored === "light" || stored === "dark" || stored === "system"
          ? stored
          : "system";
      return { theme };
    },

    async setTheme(theme) {
      if (theme !== "system" && theme !== "light" && theme !== "dark") {
        throw cmdError("invalid_theme", `Unknown theme: ${String(theme)}`);
      }
      await store.setConfig("theme", theme);
    },

    listAccounts() {
      return store.listAccounts();
    },

    addAccount() {
      return mintAndInsert();
    },

    async deleteAccount(id) {
      if (!(await store.deleteAccount(id))) {
        throw cmdError("account_not_found", "That account no longer exists.");
      }
    },

    listMessages(accountId) {
      return store.listMessages(accountId);
    },

    async getMessage(id) {
      const message: MessageFull | null = await store.getMessage(id);
      if (message === null) {
        throw cmdError("message_not_found", "That message no longer exists.");
      }
      return message;
    },

    async markRead(id, read) {
      if (!(await store.markRead(id, read))) {
        throw cmdError("message_not_found", "That message no longer exists.");
      }
    },

    async deleteMessage(id) {
      if (!(await store.deleteMessage(id))) {
        throw cmdError("message_not_found", "That message no longer exists.");
      }
    },

    pollNow,

    async sendEmail(accountId, to, subject, html, text): Promise<SendReceipt> {
      const account = await store.getAccount(accountId);
      if (account === null) {
        throw cmdError("account_not_found", "That account no longer exists.");
      }
      if (!to.includes("@")) {
        throw cmdError("invalid_recipient", "Enter a valid recipient address.");
      }

      return jsonRequest<SendReceipt>("/api/mail/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: account.address,
          to,
          subject,
          html,
          text,
        }),
      });
    },

    adminListUsers() {
      return jsonRequest<{ users: AdminUser[] }>("/api/admin/users").then(
        (body) => body.users,
      );
    },

    adminCreateUser(username, password, isAdminFlag) {
      return jsonRequest<AdminUser>("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password, isAdmin: isAdminFlag }),
      });
    },

    adminSetAdmin(id, isAdminFlag) {
      return jsonRequest<AdminUser>(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isAdmin: isAdminFlag }),
      });
    },

    async adminResetPassword(id, password) {
      let response: Response;
      try {
        response = await fetchImpl(`/api/admin/users/${id}/password`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password }),
        });
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
    },

    async adminDeleteUser(id) {
      let response: Response;
      try {
        response = await fetchImpl(`/api/admin/users/${id}`, {
          method: "DELETE",
          credentials: "same-origin",
        });
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
    },

    onMailRefresh(handler) {
      refreshHandlers.add(handler);
      return () => refreshHandlers.delete(handler);
    },

    onPollAuthError(handler) {
      authErrorHandlers.add(handler);
      return () => authErrorHandlers.delete(handler);
    },
  };
}