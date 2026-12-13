import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  AdminUser,
  AuthStatus,
  Draft,
  DraftInput,
  Label,
  LabelColor,
  Mailbox,
  MessageFull,
  MessageSummary,
  SendReceipt,
  Settings,
  Theme,
} from "@nullinbox/client";

/**
 * Typed wrappers over the Tauri command surface. Every command returns
 * `Result<T, CmdError>`, so a failed call rejects with a `CmdError`. See
 * docs/ARCHITECTURE.md, "Tauri command surface".
 */
export type * from "@nullinbox/client";

/** Whether a session is active, and the effective mail domain. */
export function getAuthStatus(): Promise<AuthStatus> {
  return invoke<AuthStatus>("get_auth_status");
}

/**
 * Log in against the API. Resolves to the new auth status; the returned session
 * token is stored in the OS credential store by the backend and is never
 * returned to the frontend.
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

/** The messages for one account in one mailbox, newest first. */
export function listMessages(
  accountId: number,
  mailbox?: Mailbox,
): Promise<MessageSummary[]> {
  return invoke<MessageSummary[]>("list_messages", { accountId, mailbox });
}

/** One message's full content. Errors `message_not_found` for an unknown id. */
export function getMessage(id: number): Promise<MessageFull> {
  return invoke<MessageFull>("get_message", { id });
}

/** Set one message's read state. Errors `message_not_found` for an unknown id. */
export function markRead(id: number, read: boolean): Promise<void> {
  return invoke<void>("mark_read", { id, read });
}

/** Star or unstar one message. Errors `message_not_found` for an unknown id. */
export function setStarred(id: number, starred: boolean): Promise<void> {
  return invoke<void>("set_starred", { id, starred });
}

/** Archive or unarchive one message. Errors `message_not_found` for an unknown id. */
export function setArchived(id: number, archived: boolean): Promise<void> {
  return invoke<void>("set_archived", { id, archived });
}

/** Permanently delete one message. Errors `message_not_found` for an unknown id. */
export function deleteMessage(id: number): Promise<void> {
  return invoke<void>("delete_message", { id });
}

/** The signed-in user's saved drafts, newest first. */
export function listDrafts(): Promise<Draft[]> {
  return invoke<Draft[]>("list_drafts");
}

/** Create a draft when `draft.id` is omitted, or update it otherwise. */
export function saveDraft(draft: DraftInput): Promise<Draft> {
  return invoke<Draft>("save_draft", {
    id: draft.id,
    accountId: draft.accountId,
    toAddress: draft.toAddress,
    subject: draft.subject,
    bodyText: draft.bodyText,
  });
}

/** Delete one draft. Errors `draft_not_found` for an unknown id. */
export function deleteDraft(id: number): Promise<void> {
  return invoke<void>("delete_draft", { id });
}

/** The user's labels. The native client is server-backed, so labels are shared. */
export function listLabels(): Promise<Label[]> {
  return invoke<Label[]>("list_labels");
}

/** Create a user-owned label. */
export function createLabel(name: string, color: LabelColor): Promise<Label> {
  return invoke<Label>("create_label", { name, color });
}

/** Delete a user-owned label. */
export function deleteLabel(id: number): Promise<void> {
  return invoke<void>("delete_label", { id });
}

/** Attach or detach one label on one message. */
export function setMessageLabel(messageId: number, labelId: number, on: boolean): Promise<void> {
  return invoke<void>("set_message_label", { messageId, labelId, on });
}

/**
 * Trigger an immediate poll. Single-flight with the background timer; returns
 * immediately and emits `mail-refresh` when the poll finishes.
 */
export function pollNow(): Promise<void> {
  return invoke<void>("poll_now");
}

/**
 * Send a message from the chosen account through the API. `html` is the
 * rendered body and `text` the plain-text fallback. Resolves to the provider
 * receipt; sent mail is not stored locally. An expired session rejects with
 * `unauthorized`.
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

/** List every user, for the admin panel. Requires an admin session. */
export function adminListUsers(): Promise<AdminUser[]> {
  return invoke<AdminUser[]>("admin_list_users");
}

/** Create a user with a password and optional admin flag. */
export function adminCreateUser(
  username: string,
  password: string,
  isAdmin: boolean,
): Promise<AdminUser> {
  return invoke<AdminUser>("admin_create_user", { username, password, isAdmin });
}

/** Grant or revoke admin for a user. */
export function adminSetAdmin(id: number, isAdmin: boolean): Promise<AdminUser> {
  return invoke<AdminUser>("admin_set_admin", { id, isAdmin });
}

/** Reset a user's password. */
export function adminResetPassword(id: number, password: string): Promise<void> {
  return invoke<void>("admin_reset_password", { id, password });
}

/** Permanently delete a user. */
export function adminDeleteUser(id: number): Promise<void> {
  return invoke<void>("admin_delete_user", { id });
}