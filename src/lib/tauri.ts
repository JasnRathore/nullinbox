import { invoke } from "@tauri-apps/api/core";

/**
 * Typed wrappers over the Tauri command surface. Every command returns
 * `Result<T, CmdError>`, so a failed call rejects with a `CmdError`. See
 * docs/ARCHITECTURE.md, "Tauri command surface".
 */

/** The wire shape of a command failure. */
export interface CmdError {
  code: string;
  message: string;
}

/** The payload of `get_auth_status` and `login`. */
export interface AuthStatus {
  authenticated: boolean;
  domain: string | null;
  /** Whether the signed-in user is an admin; gates admin mode. */
  isAdmin: boolean;
}

export type Theme = "system" | "light" | "dark";

export interface Settings {
  theme: Theme;
}

export interface Account {
  id: number;
  address: string;
  name: string;
  createdAt: string;
}

/** One row of the mail list for an account. See docs/DATA_MODEL.md. */
export interface MessageSummary {
  id: number;
  accountId: number;
  fromAddress: string;
  subject: string | null;
  receivedAt: string;
  isRead: boolean;
  hasAttachments: boolean;
}

/** One attachment's metadata. `id` is the Resend attachment id. */
export interface AttachmentMeta {
  id: string;
  filename: string;
  contentType: string | null;
  contentDisposition: string | null;
  contentId: string | null;
  size: number | null;
}

/** A message's full content: the summary plus its body and attachments. */
export interface MessageFull extends MessageSummary {
  toAddress: string;
  recipients: string[];
  cc: string | null;
  bcc: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: AttachmentMeta[];
}

/** The payload of the `mail-refresh` event. */
export interface MailRefreshPayload {
  accountId: number | null;
  newMessages: number;
}

/** The payload of the `poll-auth-error` event. */
export interface PollAuthErrorPayload {
  code: "invalid_api_key" | "forbidden" | "session_expired";
  message: string;
}

/** The payload of a successful `send_email`: the Hono/Resend message id. */
export interface SendReceipt {
  id: string;
}

/** One user row from the admin endpoints. */
export interface AdminUser {
  id: number;
  username: string;
  isAdmin: boolean;
  createdAt: string;
}

/** Whether a session is active, and the effective mail domain. */
export function getAuthStatus(): Promise<AuthStatus> {
  return invoke<AuthStatus>("get_auth_status");
}

/**
 * Log in against the Hono service. Resolves to the new auth status; the
 * returned session token is stored in the OS credential store by the backend
 * and is never returned to the frontend.
 */
export function login(username: string, password: string): Promise<AuthStatus> {
  return invoke<AuthStatus>("login", { username, password });
}

/** Delete the stored session. Accounts and messages stay on the device. */
export function logout(): Promise<void> {
  return invoke<void>("logout");
}

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

export function setTheme(theme: Theme): Promise<void> {
  return invoke<void>("set_theme", { theme });
}

export function listAccounts(): Promise<Account[]> {
  return invoke<Account[]>("list_accounts");
}

export function addAccount(): Promise<Account> {
  return invoke<Account>("add_account");
}

export function deleteAccount(id: number): Promise<void> {
  return invoke<void>("delete_account", { id });
}

/** The messages for one account, newest first. */
export function listMessages(accountId: number): Promise<MessageSummary[]> {
  return invoke<MessageSummary[]>("list_messages", { accountId });
}

/** One message's full content. Errors `message_not_found` for an unknown id. */
export function getMessage(id: number): Promise<MessageFull> {
  return invoke<MessageFull>("get_message", { id });
}

/** Set one message's read state. Errors `message_not_found` for an unknown id. */
export function markRead(id: number, read: boolean): Promise<void> {
  return invoke<void>("mark_read", { id, read });
}

/** Permanently delete one message. Errors `message_not_found` for an unknown id. */
export function deleteMessage(id: number): Promise<void> {
  return invoke<void>("delete_message", { id });
}

/**
 * Trigger an immediate poll. Single-flight with the background timer; returns
 * immediately and emits `mail-refresh` when the poll finishes.
 */
export function pollNow(): Promise<void> {
  return invoke<void>("poll_now");
}

/**
 * Send a message from the chosen account through the Hono service. `html` is
 * the rendered body and `text` the plain-text fallback. Resolves to the
 * Hono/Resend receipt; sent mail is not stored locally. An expired session
 * rejects with `unauthorized`.
 */
export function sendEmail(
  accountId: number,
  to: string,
  subject: string,
  html: string,
  text?: string,
): Promise<SendReceipt> {
  return invoke<SendReceipt>("send_email", { accountId, to, subject, html, text });
}

/**
 * Re-read the signed-in user from the service and persist the admin flag.
 * Resolves to the fresh auth status, so the shell can hide admin mode when the
 * service reports the user is no longer an admin. Rejects `unauthorized` when
 * the session has expired.
 */
export function refreshAuthStatus(): Promise<AuthStatus> {
  return invoke<AuthStatus>("refresh_auth_status");
}

/**
 * List every user, for the admin panel. Requires an admin session; a session
 * that is not admin rejects with `forbidden`.
 */
export function adminListUsers(): Promise<AdminUser[]> {
  return invoke<AdminUser[]>("admin_list_users");
}

/** Create a user with a password and optional admin flag. Rejects `username_taken`. */
export function adminCreateUser(
  username: string,
  password: string,
  isAdmin: boolean,
): Promise<AdminUser> {
  return invoke<AdminUser>("admin_create_user", { username, password, isAdmin });
}

/** Grant or revoke admin for a user. Rejects `cannot_demote_self` for the admin's own row. */
export function adminSetAdmin(id: number, isAdmin: boolean): Promise<AdminUser> {
  return invoke<AdminUser>("admin_set_admin", { id, isAdmin });
}

/** Reset a user's password. Rejects `user_not_found` for an unknown id. */
export function adminResetPassword(id: number, password: string): Promise<void> {
  return invoke<void>("admin_reset_password", { id, password });
}

/** Permanently delete a user. Rejects `cannot_delete_self` for the admin's own row. */
export function adminDeleteUser(id: number): Promise<void> {
  return invoke<void>("admin_delete_user", { id });
}
