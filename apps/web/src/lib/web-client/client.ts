import type {
  Account,
  AdminUser,
  AuthStatus,
  CmdError,
  Label,
  LabelColor,
  Draft,
  DraftInput,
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

  // ---------------------------------------------------------------------------
  // Local-first cache. Reads answer from IndexedDB first (instant, offline
  // capable) and revalidate from the server in the background. Writes apply
  // optimistically in the UI; a network failure is retried once the browser is
  // back online. See docs/DESIGN.md decision 32.
  // ---------------------------------------------------------------------------
  const cacheGet = store.getCache
    ? <T,>(key: string): Promise<T | null> => store.getCache!<T>(key)
    : undefined;
  const cacheSet = store.setCache ? (key: string, value: unknown) => store.setCache!(key, value) : undefined;
  const cacheClearPrefix = store.clearCachePrefix
    ? (prefix: string) => store.clearCachePrefix!(prefix)
    : undefined;

  /** Revalidations in flight, so a revalidate storm collapses to one request. */
  const pendingRevalidate = new Map<string, Promise<unknown>>();

  type WriteOp = { run: () => Promise<void>; resolve: () => void; reject: (e: unknown) => void };
  const writeQueue: WriteOp[] = [];
  let flushing = false;

  async function flushWrites(): Promise<void> {
    if (flushing) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    flushing = true;
    try {
      while (writeQueue.length > 0) {
        if (typeof navigator !== "undefined" && navigator.onLine === false) break;
        const op = writeQueue[0];
        try {
          await op.run();
          writeQueue.shift();
          op.resolve();
        } catch (error) {
          if ((error as CmdError)?.code === "network_error") break; // stays queued
          writeQueue.shift();
          op.reject(error);
        }
      }
    } finally {
      flushing = false;
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", () => void flushWrites());
  }

  /**
   * Run a write, retrying a network failure later when the browser is online.
   * The caller's optimistic UI is already applied; a queued write only fails the
   * promise on a non-network error.
   */
  function retryableWrite(run: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const op: WriteOp = { run, resolve, reject };
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        writeQueue.push(op);
        return;
      }
      void run()
        .then(resolve)
        .catch((error: unknown) => {
          if ((error as CmdError)?.code === "network_error") {
            writeQueue.push(op);
            return;
          }
          reject(error);
        });
    });
  }

  async function readCache<T>(key: string): Promise<T | null> {
    if (!cacheGet) return null;
    try {
      return await cacheGet<T>(key);
    } catch {
      return null;
    }
  }

  async function writeCache(key: string, value: unknown): Promise<void> {
    if (!cacheSet) return;
    try {
      await cacheSet(key, value);
    } catch {
      // A cache write failure must never surface to the caller.
    }
  }

  async function invalidate(prefix: string): Promise<void> {
    if (cacheClearPrefix) {
      try {
        await cacheClearPrefix(prefix);
      } catch {
        // Ignore.
      }
    }
  }

  /**
   * Cache-first read with background revalidation. `key` scopes the value;
   * `fetchFresh` performs the network call. Revalidation emits a mail refresh
   * only when the response actually changed, so the UI can repaint without a
   * request storm.
   */
  async function cachedRead<T>(
    key: string,
    fetchFresh: () => Promise<T>,
    refreshAccountId: number | null,
  ): Promise<T> {
    const revalidate = (): Promise<T> => {
      const running = pendingRevalidate.get(key) as Promise<T> | undefined;
      if (running) return running;
      const promise = fetchFresh()
        .then(async (fresh) => {
          const previous = await readCache<T>(key);
          const changed =
            previous !== null && JSON.stringify(previous) !== JSON.stringify(fresh);
          await writeCache(key, fresh);
          if (changed) emitRefresh({ accountId: refreshAccountId, newMessages: 0 });
          return fresh;
        })
        .finally(() => pendingRevalidate.delete(key));
      pendingRevalidate.set(key, promise);
      return promise;
    };

    const cached = await readCache<T>(key);
    if (cached !== null) {
      void revalidate().catch(() => {});
      return cached;
    }
    return revalidate();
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
    await invalidate("");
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
      await invalidate("");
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
      await invalidate("");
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
      return cachedRead<Account[]>(
        "accounts",
        async () => {
          const body = await jsonRequest<{ accounts: Account[] }>("/api/mail/accounts");
          return body.accounts;
        },
        null,
      );
    },

    async addAccount() {
      const account = await jsonRequest<Account>("/api/mail/accounts", { method: "POST" });
      await invalidate("accounts");
      return account;
    },

    async deleteAccount(id) {
      await voidRequest(`/api/mail/accounts/${id}`, { method: "DELETE" });
      await Promise.all([invalidate("accounts"), invalidate(`messages:${id}:`)]);
    },

    async listMessages(accountId, mailbox) {
      const mb = mailbox ?? "inbox";
      return cachedRead<MessageSummary[]>(
        `messages:${accountId}:${mb}`,
        async () => {
          const query = mailbox !== undefined ? `?mailbox=${mailbox}` : "";
          const body = await jsonRequest<{ messages: MessageSummary[] }>(
            `/api/mail/accounts/${accountId}/messages${query}`,
          );
          return body.messages;
        },
        accountId,
      );
    },

    async getMessage(id) {
      return cachedRead<MessageFull>(
        `message:${id}`,
        async () => {
          const message = await jsonRequest<MessageFull>(`/api/mail/messages/${id}`);
          return {
            ...message,
            bodyHtml: message.bodyHtml === null ? null : sanitize(message.bodyHtml),
          };
        },
        null,
      );
    },

    async markRead(id, read) {
      await invalidate("messages:");
      await invalidate(`message:${id}`);
      await retryableWrite(() =>
        voidRequest(`/api/mail/messages/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isRead: read }),
        }),
      );
    },

    async setStarred(id, starred) {
      await invalidate("messages:");
      await invalidate(`message:${id}`);
      await retryableWrite(() =>
        voidRequest(`/api/mail/messages/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isStarred: starred }),
        }),
      );
    },

    async setArchived(id, archived) {
      await invalidate("messages:");
      await invalidate(`message:${id}`);
      await retryableWrite(() =>
        voidRequest(`/api/mail/messages/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isArchived: archived }),
        }),
      );
    },

    async deleteMessage(id) {
      await invalidate("messages:");
      await invalidate(`message:${id}`);
      await retryableWrite(() => voidRequest(`/api/mail/messages/${id}`, { method: "DELETE" }));
    },

    async listDrafts(): Promise<Draft[]> {
      return cachedRead<Draft[]>(
        "drafts",
        async () => {
          const body = await jsonRequest<{ drafts: Draft[] }>("/api/mail/drafts");
          return body.drafts;
        },
        null,
      );
    },

    async saveDraft(draft: DraftInput): Promise<Draft> {
      const { id, ...fields } = draft;
      const saved =
        id === undefined
          ? await jsonRequest<Draft>("/api/mail/drafts", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(fields),
            })
          : await jsonRequest<Draft>(`/api/mail/drafts/${id}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(fields),
            });
      await invalidate("drafts");
      return saved;
    },

    async deleteDraft(id) {
      await voidRequest(`/api/mail/drafts/${id}`, { method: "DELETE" });
      await invalidate("drafts");
    },

    pollNow,

    async sendEmail(accountId, to, subject, html, text): Promise<SendReceipt> {
      if (!to.includes("@")) {
        throw cmdError("invalid_recipient", "Enter a valid recipient address.");
      }
      const receipt = await jsonRequest<SendReceipt>("/api/mail/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId, to, subject, html, text }),
      });
      await Promise.all([invalidate("messages:"), invalidate("drafts")]);
      return receipt;
    },

    async listLabels(): Promise<Label[]> {
      return cachedRead<Label[]>(
        "labels",
        async () => {
          const body = await jsonRequest<{ labels: Label[] }>("/api/mail/labels");
          return body.labels;
        },
        null,
      );
    },

    createLabel(name: string, color: LabelColor): Promise<Label> {
      return jsonRequest<Label>("/api/mail/labels", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, color }),
      }).then(async (label) => {
        await invalidate("labels");
        return label;
      });
    },

    async deleteLabel(id) {
      await voidRequest(`/api/mail/labels/${id}`, { method: "DELETE" });
      await Promise.all([invalidate("labels"), invalidate("messages:")]);
    },

    async setMessageLabel(messageId, labelId, on) {
      if (on) {
        await voidRequest(`/api/mail/messages/${messageId}/labels`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ labelId }),
        });
      } else {
        await voidRequest(`/api/mail/messages/${messageId}/labels/${labelId}`, {
          method: "DELETE",
        });
      }
      await invalidate("messages:");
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
