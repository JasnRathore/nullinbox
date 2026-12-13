/**
 * Shared types. The interfaces here are the seams the app depends on:
 * the routes depend on `UserStore` and `ResendClient`, and tests supply fakes.
 */

/** JSON value, the shape of everything the Resend client returns. */
export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

/** Validated server configuration. Values never leave the process. */
export interface Env {
  resendKey: string;
  /** Normalized mail domain: trimmed, no trailing dot, lowercased. */
  domain: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  tursoUrl: string;
  tursoToken: string;
}

/** One row of the Turso `users` table, parsed into the domain model. */
export interface UserRow {
  id: number;
  username: string;
  passwordHash: string;
  isAdmin: boolean;
  createdAt: string;
}

/** Turso access, limited to the operations the service performs. */
export interface UserStore {
  ping(): Promise<void>;
  ensureSchema(): Promise<void>;
  getUserById(id: number): Promise<UserRow | null>;
  getUserByUsername(username: string): Promise<UserRow | null>;
  listUsers(): Promise<UserRow[]>;
  createUser(
    username: string,
    passwordHash: string,
    isAdmin: boolean,
  ): Promise<UserRow>;
  setAdmin(id: number, isAdmin: boolean): Promise<UserRow | null>;
  setPassword(id: number, passwordHash: string): Promise<boolean>;
  deleteUser(username: string): Promise<boolean>;
  deleteUserById(id: number): Promise<boolean>;
}

export interface SendInput {
  /** The server-side account to send from. Preferred over `from`. */
  accountId?: number;
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
}

/** One server-side account, scoped to the user that owns it. */
export interface AccountRow {
  id: number;
  address: string;
  name: string;
  createdAt: string;
}

/** Which mailbox a message belongs to. `starred` is a cross-cutting view. */
export type Mailbox = "inbox" | "starred" | "archive" | "sent";

/** A row of the mail list, scoped by the owning account's user. */
export interface MessageSummaryRow {
  id: number;
  accountId: number;
  fromAddress: string;
  toAddress: string;
  subject: string | null;
  receivedAt: string;
  isRead: boolean;
  isStarred: boolean;
  mailbox: Mailbox;
  hasAttachments: boolean;
  labelIds: number[];
}

/** A message with its body and attachment metadata. */
export interface MessageFullRow extends MessageSummaryRow {
  toAddress: string;
  recipients: string[];
  cc: string | null;
  bcc: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: {
    id: string;
    filename: string;
    contentType: string | null;
    contentDisposition: string | null;
    contentId: string | null;
    size: number | null;
  }[];
}

export type LabelColor = "purple" | "blue" | "green" | "yellow" | "pink" | "grey";

/** A user-owned label. */
export interface LabelRow {
  id: number;
  name: string;
  color: LabelColor;
}

/** A saved draft. Drafts are per user and resume into compose. */
export interface DraftRow {
  id: number;
  accountId: number;
  toAddress: string;
  subject: string;
  bodyText: string;
  updatedAt: string;
}

/** The fields a draft carries when saved. */
export interface DraftInput {
  accountId: number;
  toAddress: string;
  subject: string;
  bodyText: string;
}

/** A sent message to store in the sender's Sent mailbox. */
export interface SentInput {
  resendEmailId: string;
  fromAddress: string;
  to: string[];
  subject: string;
  html: string;
  text?: string;
  sentAt: string;
}

/** The shape of a Resend received message; fields are validated on insert. */
export interface ReceivedDetail {
  id?: unknown;
  from?: unknown;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  text?: unknown;
  html?: unknown;
  message_id?: unknown;
  headers?: unknown;
  created_at?: unknown;
  attachments?: unknown;
}

/** Server-side mail storage, always scoped by the authenticated user id. */
export interface MailStore {
  ensureSchema(): Promise<void>;
  listAccounts(userId: number): Promise<AccountRow[]>;
  getAccount(userId: number, id: number): Promise<AccountRow | null>;
  getAccountByAddress(userId: number, address: string): Promise<AccountRow | null>;
  /** Insert a minted address. Returns null when the address is already taken. */
  insertAccount(userId: number, address: string, name: string): Promise<AccountRow | null>;
  deleteAccount(userId: number, id: number): Promise<boolean>;

  listMessages(
    userId: number,
    accountId: number,
    mailbox?: Mailbox,
  ): Promise<MessageSummaryRow[]>;
  getMessage(userId: number, id: number): Promise<MessageFullRow | null>;
  markRead(userId: number, id: number, read: boolean): Promise<boolean>;
  setStarred(userId: number, id: number, starred: boolean): Promise<boolean>;
  setArchived(userId: number, id: number, archived: boolean): Promise<boolean>;
  deleteMessage(userId: number, id: number): Promise<boolean>;
  /** Store a copy of a sent message in the sender's Sent mailbox. */
  insertSent(userId: number, accountId: number, input: SentInput): Promise<boolean>;
  /** Whether a provider id is stored or tombstoned for one account. */
  isKnown(accountId: number, resendEmailId: string): Promise<boolean>;
  /** Insert a received message. Returns false when it is a duplicate or invalid. */
  insertMessage(
    userId: number,
    accountId: number,
    detail: ReceivedDetail,
  ): Promise<boolean>;

  listDrafts(userId: number): Promise<DraftRow[]>;
  /** Create a draft, or update it when `id` is given. */
  saveDraft(userId: number, id: number | null, input: DraftInput): Promise<DraftRow | null>;
  deleteDraft(userId: number, id: number): Promise<boolean>;

  listLabels(userId: number): Promise<LabelRow[]>;
  /** Seed the starter labels once per user. */
  ensureDefaultLabels(userId: number): Promise<void>;
  /** Create a label. Returns null when the user already has that name. */
  createLabel(userId: number, name: string, color: LabelColor): Promise<LabelRow | null>;
  deleteLabel(userId: number, id: number): Promise<boolean>;
  addMessageLabel(userId: number, messageId: number, labelId: number): Promise<boolean>;
  removeMessageLabel(userId: number, messageId: number, labelId: number): Promise<boolean>;
  /** Remove every account, message, attachment, label and tombstone for a user. */
  deleteUserData(userId: number): Promise<void>;
}

export interface ReceivingListParams {
  limit: number;
  after?: string;
}

/** The Resend surface Hono proxies. Successful calls return the parsed body. */
export interface ResendClient {
  listReceiving(params: ReceivingListParams): Promise<Json>;
  getReceiving(id: string): Promise<Json>;
  sendEmail(input: SendInput): Promise<{ id: string }>;
}

/** Fixed-window limiter for login attempts. */
export interface LoginThrottle {
  check(key: string): boolean;
  fail(key: string): void;
  reset(key: string): void;
}

export interface Deps {
  env: Env;
  users: UserStore;
  mail: MailStore;
  resend: ResendClient;
  throttle: LoginThrottle;
}

/** Signed session token payload. Carries no password material. */
export interface SessionClaims {
  sub: string;
  iat: number;
  exp: number;
}
