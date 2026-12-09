import { createContext, useContext, type ReactNode } from "react";

import type {
  Account,
  AdminUser,
  AuthStatus,
  MailRefreshPayload,
  MessageFull,
  MessageSummary,
  PollAuthErrorPayload,
  SendReceipt,
  Settings,
  Theme,
} from "./types";

/**
 * The data seam between the shared UI and a runtime. The native app implements
 * it over Tauri `invoke` and `listen`. The web app implements it over `fetch`
 * and IndexedDB. A component reads data only through `useMailClient()`.
 *
 * See docs/WEB_PLATFORM.md, "Shared contract".
 */
export interface MailClient {
  getAuthStatus(): Promise<AuthStatus>;
  login(username: string, password: string): Promise<AuthStatus>;
  logout(): Promise<void>;
  refreshAuthStatus(): Promise<AuthStatus>;

  getSettings(): Promise<Settings>;
  setTheme(theme: Theme): Promise<void>;

  listAccounts(): Promise<Account[]>;
  addAccount(): Promise<Account>;
  deleteAccount(id: number): Promise<void>;

  listMessages(accountId: number): Promise<MessageSummary[]>;
  getMessage(id: number): Promise<MessageFull>;
  markRead(id: number, read: boolean): Promise<void>;
  deleteMessage(id: number): Promise<void>;

  pollNow(): Promise<void>;
  sendEmail(
    accountId: number,
    to: string,
    subject: string,
    html: string,
    text?: string,
  ): Promise<SendReceipt>;

  adminListUsers(): Promise<AdminUser[]>;
  adminCreateUser(username: string, password: string, isAdmin: boolean): Promise<AdminUser>;
  adminSetAdmin(id: number, isAdmin: boolean): Promise<AdminUser>;
  adminResetPassword(id: number, password: string): Promise<void>;
  adminDeleteUser(id: number): Promise<void>;

  /** Subscribe to a completed poll. Returns an unsubscribe function. */
  onMailRefresh(handler: (payload: MailRefreshPayload) => void): () => void;
  /** Subscribe to a poll auth failure. Returns an unsubscribe function. */
  onPollAuthError(handler: (payload: PollAuthErrorPayload) => void): () => void;
}

const MailClientContext = createContext<MailClient | null>(null);

export function MailClientProvider({
  client,
  children,
}: {
  client: MailClient;
  children: ReactNode;
}) {
  return (
    <MailClientContext.Provider value={client}>{children}</MailClientContext.Provider>
  );
}

export function useMailClient(): MailClient {
  const client = useContext(MailClientContext);
  if (client === null) {
    throw new Error("useMailClient must be used within a MailClientProvider");
  }
  return client;
}
