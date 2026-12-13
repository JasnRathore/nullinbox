import type {
  Account,
  AdminUser,
  AuthStatus,
  CmdError,
  Label,
  LabelColor,
  MailClient,
  MailRefreshPayload,
  MessageFull,
  MessageSummary,
  PollAuthErrorPayload,
  SendReceipt,
  Settings,
  Theme,
} from "@nullinbox/client";

import { sanitizeHtml } from "./sanitize";
import { createMailStore, type MailStore } from "./store";

export interface WebClientOptions {
  fetchImpl?: typeof fetch;
  /** Device-local config only: the mail domain and theme. */
  store?: MailStore;
  sanitize?: (html: string) => string;
  pollIntervalMs?: number;
  autoPoll?: boolean;
}

const DEFAULT_POLL_MS = 30_000;

function cmdError(code: string, message: string): CmdError {
  return { code, message };
}

/** Read a JSON error body into the shared `{ code, message }` shape. */
async function responseError(response: Response): Promise<CmdError> {
  let code = "unexpected_error";
  let message = `The request failed with status ${response.status}.`;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown };
    };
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
 * The web `MailClient`. Accounts, messages, labels and tombstones live on the
 * server and are scoped to the signed-in user; the browser store keeps only the
 * device theme and the learned mail domain.
 *
 * See docs/WEB_PLATFORM.md decision 29.
 */
export function createWebClient(options: WebClientOptions = {}): MailClient {
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));
  const sanitize = options.sanitize ?? sanitizeHtml;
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

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(path, { credentials: "same-origin", ...init });
    } catch (error) {
      throw networkError(error);
    }
    if (!response.ok) throw await responseError(response);
    return response;
  }

  async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await request(path, init);
    return (await response.json()) as T;
  }

  async function voidRequest(path: string, init: RequestInit = {}): Promise<void> {
    await request(path, init);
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

  async function runSync(): Promise<void> {
    if (!authenticated) return;

    let body: { newMessages?: unknown; accountIds?: unknown };
    try {
      body = await jsonRequest<typeof body>("/api/mail/sync", { method: "POST" });
    } catch (error) {
      if ((error as CmdError).code === "unauthorized") {
        await expireSession();
        return;
      }
      return; // A transient failure; retry on the next cycle.
    }

    const newMessages =
      typeof body.newMessages === "number" ? body.newMessages : 0;
    const accountIds = Array.isArray(body.accountIds)
      ? body.accountIds.filter((id): id is number => typeof id === "number")
      : [];
    emitRefresh({
      accountId: accountIds.length === 1 ? accountIds[0] : null,
      newMessages,
    });
  }

  function pollNow(): Promise<void> {
    if (!authenticated) return Promise.resolve();
    if (inFlight !== null) return inFlight;
    inFlight = runSync().finally(() => {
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
      await voidRequest("/api/session", { method: "DELETE" });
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

    async listAccounts() {
      const body = await jsonRequest<{ accounts: Account[] }>("/api/mail/accounts");
      return body.accounts;
    },

    addAccount() {
      return jsonRequest<Account>("/api/mail/accounts", { method: "POST" });
    },

    async deleteAccount(id) {
      await voidRequest(`/api/mail/accounts/${id}`, { method: "DELETE" });
    },

    async listMessages(accountId) {
      const body = await jsonRequest<{ messages: MessageSummary[] }>(
        `/api/mail/accounts/${accountId}/messages`,
      );
      return body.messages;
    },

    async getMessage(id) {
      const message = await jsonRequest<MessageFull>(`/api/mail/messages/${id}`);
      return {
        ...message,
        bodyHtml:
          message.bodyHtml === null ? null : sanitize(message.bodyHtml),
      };
    },

    async markRead(id, read) {
      await voidRequest(`/api/mail/messages/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isRead: read }),
      });
    },

    async deleteMessage(id) {
      await voidRequest(`/api/mail/messages/${id}`, { method: "DELETE" });
    },

    pollNow,

    async sendEmail(accountId, to, subject, html, text): Promise<SendReceipt> {
      if (!to.includes("@")) {
        throw cmdError("invalid_recipient", "Enter a valid recipient address.");
      }
      return jsonRequest<SendReceipt>("/api/mail/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId, to, subject, html, text }),
      });
    },

    async listLabels(): Promise<Label[]> {
      const body = await jsonRequest<{ labels: Label[] }>("/api/mail/labels");
      return body.labels;
    },

    createLabel(name: string, color: LabelColor): Promise<Label> {
      return jsonRequest<Label>("/api/mail/labels", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, color }),
      });
    },

    async deleteLabel(id) {
      await voidRequest(`/api/mail/labels/${id}`, { method: "DELETE" });
    },

    async setMessageLabel(messageId, labelId, on) {
      if (on) {
        await voidRequest(`/api/mail/messages/${messageId}/labels`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ labelId }),
        });
        return;
      }
      await voidRequest(`/api/mail/messages/${messageId}/labels/${labelId}`, {
        method: "DELETE",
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
      await voidRequest(`/api/admin/users/${id}/password`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
    },

    async adminDeleteUser(id) {
      await voidRequest(`/api/admin/users/${id}`, { method: "DELETE" });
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
