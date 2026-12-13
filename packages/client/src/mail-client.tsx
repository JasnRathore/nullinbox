import { createContext, useContext, type ReactNode } from "react";

import type {
  Account,
  AdminUser,
  AuthStatus,
  Draft,
  DraftInput,
  Label,
  LabelColor,
  Mailbox,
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
 * it over Tauri `invoke` and `listen`. The web app implements it over `fetch`;
 * only device settings stay in IndexedDB. A component reads data only through
 * `useMailClient()`.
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

  listMessages(accountId: number, mailbox?: Mailbox): Promise<MessageSummary[]>;
  getMessage(id: number): Promise<MessageFull>;
  markRead(id: number, read: boolean): Promise<void>;
  deleteMessage(id: number): Promise<void>;

  /** Starring and archive are optional capabilities, like labels. */
  setStarred?(id: number, starred: boolean): Promise<void>;
  setArchived?(id: number, archived: boolean): Promise<void>;

  /** Drafts are an optional capability. */
  listDrafts?(): Promise<Draft[]>;
  saveDraft?(draft: DraftInput): Promise<Draft>;
  deleteDraft?(id: number): Promise<void>;

  /**
   * Labels are an optional capability. The web runtime stores them on the
   * server; a runtime that cannot label leaves these undefined and the UI hides
   * the label controls. See docs/DATA_MODEL.md.
   */
  listLabels?(): Promise<Label[]>;
  createLabel?(name: string, color: LabelColor): Promise<Label>;
  deleteLabel?(id: number): Promise<void>;
  setMessageLabel?(messageId: number, labelId: number, on: boolean): Promise<void>;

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
