/**
 * The domain types shared by every client. See docs/DATA_MODEL.md and
 * docs/WEB_PLATFORM.md.
 */

/** The wire shape of a failed mail call. */
export interface CmdError {
  code: string;
  message: string;
}

/** Whether a session is active, and the effective mail domain. */
export interface AuthStatus {
  authenticated: boolean;
  domain: string | null;
  /** Whether the signed-in user is an admin; gates admin mode. */
  isAdmin: boolean;
  /**
   * The signed-in user's username, shown in the sidebar. Absent while logged
   * out, and on runtimes that do not report it.
   */
  username?: string;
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

/** The labels a message can carry. Colours map to a fixed palette. */
export type LabelColor = "purple" | "blue" | "green" | "yellow" | "pink" | "grey";

/** A user-owned label. Labels are scoped to one user. */
export interface Label {
  id: number;
  name: string;
  color: LabelColor;
}

/** One row of the mail list for an account. */
export interface MessageSummary {
  id: number;
  accountId: number;
  fromAddress: string;
  subject: string | null;
  receivedAt: string;
  isRead: boolean;
  hasAttachments: boolean;
  /** The labels attached to this message. Absent on runtimes without labels. */
  labelIds?: number[];
}

/** One attachment's metadata. `id` is the provider attachment id. */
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

/** The payload of a completed poll. */
export interface MailRefreshPayload {
  accountId: number | null;
  newMessages: number;
}

/** The payload of a poll auth failure. */
export interface PollAuthErrorPayload {
  code: "invalid_api_key" | "forbidden" | "session_expired";
  message: string;
}

/** The receipt of a successful send: the provider message id. */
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
