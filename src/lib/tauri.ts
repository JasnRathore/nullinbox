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

/** Where the effective API key and domain come from. */
export type ConfigSource = "env" | "sqlite";

export interface SetupStatus {
  configured: boolean;
  domain: string | null;
  configSource: ConfigSource;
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
  code: "invalid_api_key" | "forbidden";
  message: string;
}

/** The payload of a successful `send_email`: the Resend message id. */
export interface SendReceipt {
  id: string;
}

export function getSetupStatus(): Promise<SetupStatus> {
  return invoke<SetupStatus>("get_setup_status");
}

export function saveConfig(apiKey: string, domain: string): Promise<void> {
  return invoke<void>("save_config", { apiKey, domain });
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
 * Send a message from the chosen account. `html` is the rendered body and
 * `text` the plain-text fallback. Resolves to the Resend receipt; sent mail is
 * not stored locally.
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
