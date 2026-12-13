# nullinbox data model

This document describes how nullinbox stores data. It covers the SQLite schema and the TypeScript types shared with the frontend.

Every client stores accounts, messages, read state, labels, and delete tombstones in Turso through the authenticated API, scoped to the signed-in user. The native Rust process reaches that store through `remote.rs`; the web app reaches it through `src/lib/web-client`. The native app still keeps a small local SQLite database for device config (`domain`, `theme`, admin flag); its account and message tables exist only to import accounts minted before server storage, and are cleared after the import. The browser keeps only device settings in IndexedDB. Mail is fetched from the authenticated API, which proxies Resend and holds the Resend key. The API stores users and mail in Turso; see [User schema](#user-schema) and [Server mail schema](#server-mail-schema). For the module layout and the polling loop, see [ARCHITECTURE.md](ARCHITECTURE.md). Return to the [project overview](../README.md).

## SQLite schema

`AppState` owns the database connection. `db.rs` owns connection setup and migrations. All timestamps are stored as ISO 8601 UTC strings in the format `YYYY-MM-DDTHH:MM:SS.sssZ`, matching the `strftime('%Y-%m-%dT%H:%M:%fZ','now')` defaults in the schema below. The inbound `received_at` comes from Resend's `created_at`, converted to this format in Rust. `db.rs` sets `PRAGMA foreign_keys = ON` on the connection at startup; the cascade deletes below depend on it. The exact schema is:

```sql
CREATE TABLE config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- keys: domain, theme ("system" | "light" | "dark")

CREATE TABLE accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  address    TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  resend_email_id TEXT NOT NULL UNIQUE,
  from_address    TEXT NOT NULL,
  to_address      TEXT NOT NULL,
  recipients      TEXT NOT NULL DEFAULT '[]',   -- JSON array of the original recipient addresses
  cc              TEXT,
  bcc             TEXT,
  subject         TEXT,
  body_text       TEXT,
  body_html       TEXT,
  message_id      TEXT,
  headers         TEXT,            -- JSON
  received_at     TEXT NOT NULL,
  is_read         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE attachments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  resend_attachment_id TEXT NOT NULL,
  message_id   INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  content_type TEXT,
  content_disposition TEXT,
  content_id   TEXT,
  size         INTEGER
);

CREATE INDEX idx_messages_account ON messages(account_id);
CREATE INDEX idx_messages_received ON messages(received_at DESC);

CREATE TABLE schema_migrations (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

### Tables

- `config`: a key-value store for app settings. `config.rs` owns it. It holds the login domain (written on a successful login and used to mint local addresses) and the theme.
- `accounts`: the minted addresses. `accounts.rs` owns it. Each row is one address such as `jazz-hornet-42@example.com`. `name` is derived from the address: the local part title-cased, such as `Jazz Hornet 42` for `jazz-hornet-42@example.com`. Deleting an account cascades to its messages.
- `messages`: inbound mail. `mail.rs` owns it. Each row is one received message addressed to a minted account.
- `attachments`: metadata for message attachments. `mail.rs` owns it. Rows link to a message and cascade on delete.
- `deleted_messages`: tombstones for permanently deleted messages. `mail.rs` owns it. Each row records a `resend_email_id` the poll must never re-store.

### Indexes

- `idx_messages_account` on `messages(account_id)` speeds up listing the messages for one account.
- `idx_messages_received` on `messages(received_at DESC)` speeds up newest-first listing.

### Migrations

At startup, `db.rs` runs one transaction: it creates `schema_migrations` if absent, reads the highest recorded `version`, and applies each pending migration in ascending order, inserting a row with that `version` for each. If any step fails, the transaction rolls back, the app reports the error, and it does not start the poll task. Migration 1 creates `config`, `accounts`, `messages`, `attachments`, the two indexes, and inserts the `version = 1` row. `db.rs` creates `schema_migrations` before migration 1 runs, so it is not part of migration 1. Migration 1's SQL is exactly the schema block above, the four `CREATE TABLE` statements and the two `CREATE INDEX` statements, followed by `INSERT INTO schema_migrations (version) VALUES (1)`.

Migration 2 adds `deleted_messages`, a tombstone for permanently deleted messages:

```sql
CREATE TABLE deleted_messages (
  resend_email_id TEXT PRIMARY KEY,
  deleted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

Deleting a message removes its `messages` row and records its `resend_email_id` here in the same transaction. The poll treats a tombstoned id as known, so a deleted message is never re-imported from Resend's retention window. This is what makes delete permanent.

## Foreign-mail rule

The API returns received mail for the whole domain; each client filters it against its own `accounts`. The domain's MX route catches mail for any address at the domain. A received email can carry several recipients in its `to` array. Minted account addresses are always stored lowercase. The app lowercases and trims each incoming recipient and compares it against the lowercase stored address; the original recipient casing is preserved only in the `recipients` JSON. It stores the message if any recipient matches an address in `accounts`. When several recipients match different accounts, the message is assigned to the first matching account in the order Resend returns the recipients (first-match tie-break). The matched address is stored in `to_address`, the full original recipient list is stored in `recipients` as JSON, and the matching account is stored in `account_id`. Everything that matches no account is dropped silently.

## Frontend types

The frontend and the backend share these types. The schema above is the boundary: the Rust commands return these shapes and the frontend consumes them. The exact types are:

```ts
type Theme = "system" | "light" | "dark";

interface Account {
  id: number;
  address: string;      // e.g. "jazz-hornet-42@example.com"
  name: string;
  createdAt: string;    // ISO
}

interface MessageSummary {
  id: number;
  accountId: number;
  fromAddress: string;
  toAddress?: string;   // primary recipient, shown for Sent
  subject: string | null;
  receivedAt: string;   // ISO
  isRead: boolean;
  isStarred?: boolean;
  mailbox?: "inbox" | "starred" | "archive" | "sent";
  hasAttachments: boolean;
  labelIds?: number[];
}

interface Draft {
  id: number;
  accountId: number;
  toAddress: string;
  subject: string;
  bodyText: string;
  updatedAt: string;    // ISO
}

interface MessageFull extends MessageSummary {
  toAddress: string;
  recipients: string[];
  cc: string | null;
  bcc: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: AttachmentMeta[];
}

interface AttachmentMeta {
  id: string;
  filename: string;
  contentType: string | null;
  contentDisposition: string | null;
  contentId: string | null;
  size: number | null;  // bytes
}
```

### Field mapping

- `Account` maps to `accounts`. `id` maps to `id`, `address` to `address`, `name` to `name`, and `createdAt` to `created_at`. All `accounts` fields are non-null.
- `MessageSummary` maps to `messages`. `accountId` maps to `account_id`, `fromAddress` to `from_address`, `subject` to `subject`, `receivedAt` to `received_at`, and `isRead` to `is_read`. The database stores `is_read` as 0 or 1. `hasAttachments` is derived from the presence of rows in `attachments` for the message. `subject` is nullable; `accountId`, `fromAddress`, `receivedAt`, and `isRead` are non-null.
- `MessageFull` extends `MessageSummary` with the rest of `messages`: `toAddress` maps to the matched `to_address`, `recipients` to the JSON `recipients` column, `cc` to `cc`, `bcc` to `bcc`, `bodyText` to `body_text`, and `bodyHtml` to `body_html`. `cc`, `bcc`, `bodyText`, and `bodyHtml` are nullable; `toAddress` is non-null. `attachments` holds the message's rows in `attachments`.
- `AttachmentMeta` maps to `attachments`. `id` maps to `resend_attachment_id`, `filename` maps to `filename`, `contentType` to `content_type`, `contentDisposition` to `content_disposition`, `contentId` to `content_id`, and `size` to `size`. `filename` is non-null; `contentType`, `contentDisposition`, `contentId`, and `size` are nullable.

Timestamps (`created_at`, `received_at`, and `applied_at`) are stored as ISO 8601 UTC strings in the format `YYYY-MM-DDTHH:MM:SS.sssZ`.

The schema also stores `resend_email_id`, `message_id`, and `headers` on `messages`. These back the Resend integration and are not exposed in the frontend types. The poll loop that fills them is in [ARCHITECTURE.md](ARCHITECTURE.md).

The Rust command structs serialize with `#[serde(rename_all = "camelCase")]` to match the TypeScript field names, and they emit timestamps as validated ISO 8601 UTC strings.

### Resend to SQLite mapping

An inbound Resend email maps to the `messages` row as follows. A missing optional field is stored as `NULL`. `body_html` is stored only after ammonia sanitization, whose allowlist is in Storage notes. `mail.rs` inserts a message row and its attachment rows in one SQLite transaction; if any insert fails the transaction rolls back and the message is retried on a later poll. The fields `id`, `from`, `to`, and `created_at` are required: a received email that omits any of them is skipped and logged, because the row cannot be created without it. The list response is used only for the id and the recipient match; the app fetches the detail object before validating these fields, and it validates the detail object. If the detail object's `id` does not match the requested id, the object is skipped and logged. Before storing, `mail.rs` validates the required fields: `id` is non-empty, `from` contains `@`, `to` is a non-empty array whose entries contain `@`, and `created_at` parses as ISO 8601. An object that fails validation is skipped and logged with the Resend `id` when present, the failing field, and the reason. An attachment without an `id` is skipped and logged on its own. `recipients` is always a JSON array and defaults to `[]`.

- `id` (the receive object's identifier) maps to `resend_email_id`
- `from` maps to `from_address`
- `to` (an array) maps to the matched address in `to_address` and the full list in `recipients`
- `cc` (an array) maps to `cc`, comma-joined
- `bcc` (an array) maps to `bcc`, comma-joined
- `subject` maps to `subject`
- `text` maps to `body_text`
- `html` maps to `body_html`, sanitized before storage
- `message_id` maps to `message_id`
- `headers` maps to `headers`, as JSON
- `created_at` maps to `received_at`, converted to ISO 8601 UTC
- `attachments[]` maps to one row per attachment in `attachments`. Each entry provides `id` (stored as `resend_attachment_id`), `filename`, `content_type`, `content_disposition`, `content_id`, and `size`. The `download_url` and `expires_at` fields are not stored.

### Field validation

Required fields must be present and well formed, or the message is skipped and logged: `id` a non-empty string, `from` a string containing `@`, `to` a non-empty array of strings that contain `@`, and `created_at` a string that parses as ISO 8601.

Optional fields never invalidate the message. A malformed optional value is stored as `NULL` and logged, and the message is still inserted:

- `subject`, `text`, `html`, `message_id`: stored only when they are strings.
- `cc`, `bcc`: stored only when they are arrays of strings. Empty and whitespace-only entries are removed, and the remaining entries are joined with commas. A non-array, an array with a non-string entry, or an array that becomes empty after filtering stores `NULL`.
- `headers`: a JSON object that maps header names to values. It is stored only when it is a JSON object, otherwise `NULL`.
- `attachments`: treated as empty when it is not an array. Each attachment needs a non-empty `id` and a non-empty `filename`, or it is skipped and logged. `content_type`, `content_disposition`, and `content_id` are stored only when they are strings, and `size` only when it is a non-negative integer, otherwise the field is `NULL`.

## Storage notes

- Bodies: `body_text` holds the plain-text body. On native, `body_html` is sanitized with the `ammonia` crate in `mail.rs` before the insert. The web server stores the received HTML as-is and the browser sanitizes it at render time. Kept tags: `p`, `br`, `hr`, `ul`, `ol`, `li`, `h1` through `h6`, `strong`, `b`, `em`, `i`, `u`, `s`, `del`, `small`, `sub`, `sup`, `blockquote`, `pre`, `code`, `a`, `div`, `span`, `center`, `font`, `table`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td`, `caption`, `img`. Kept attributes: `a` keeps `href` and `rel` and always gets `rel="noopener noreferrer"`; `th` and `td` keep `colspan` and `rowspan`; `table` keeps `cellpadding`, `cellspacing`, and `border`; `font` keeps `color`, `face`, and `size`; `img` keeps `src`, `alt`, and `title`; every element keeps the presentational `align`, `valign`, `dir`, `width`, `height`, and `bgcolor`. Allowed URL schemes: `http`, `https`, `mailto`. `script`, `style`, `iframe`, `object`, `embed`, `form`, `picture`, `source`, `svg`, all event-handler attributes, and all inline `style` attributes are stripped. Images are neutralized, not fetched: each `<img>`'s real URL moves to `data-ni-src`, `src` becomes a transparent 1x1 GIF, and `loading="lazy"` and `referrerpolicy="no-referrer"` are added. The reader sees a "Load images" control and the app swaps `data-ni-src` back into `src` only on request. Malformed HTML is repaired by the parser before sanitizing. Plain text is shown as fallback.
- Attachments: v1 stores metadata only including the Resend attachment id (`resend_attachment_id`, `filename`, `content_type`, `content_disposition`, `content_id`, `size`). There is no download and no preview. Raw attachment bytes stay out of the app.
- Timestamps: `created_at`, `received_at`, and `applied_at` are stored as ISO 8601 UTC strings in the format `YYYY-MM-DDTHH:MM:SS.sssZ`.
- Read state: `is_read` defaults to 0, so a stored message starts unread. Opening a message sets it to 1.

## Web storage

The web app no longer keeps mail in IndexedDB. Accounts, messages, attachments, read state, labels, label assignments and delete tombstones live in the Turso tables described in [Server mail schema](#server-mail-schema). Every request carries the session cookie or bearer token, and every query filters through `mail_accounts.user_id`.

IndexedDB keeps two device settings only:

| Store | Key | Fields |
| --- | --- | --- |
| `config` | `key` | `key`, `value` |

The keys are `domain` (learned on login, used for display) and `theme`. A browser that clears site data loses the theme preference but not its mail.

The server applies the foreign-mail rule when it ingests mail: it lowercases and trims each recipient, matches against the signed-in user's accounts only, assigns the message to the first matching account, and drops everything else. The browser receives only messages from its own user's accounts.

HTML sanitization happens when the browser renders a message, because the body is untrusted at the boundary. The native app keeps sanitizing in Rust with `ammonia`.

## Server mail schema

These tables hold the web app's mail. They are separate from the native SQLite tables above, which stay device-local.

```sql
CREATE TABLE mail_accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  address    TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX mail_accounts_address ON mail_accounts(address);
CREATE INDEX mail_accounts_user ON mail_accounts(user_id);

CREATE TABLE mail_messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL REFERENCES mail_accounts(id),
  resend_email_id TEXT NOT NULL,
  from_address    TEXT NOT NULL,
  to_address      TEXT NOT NULL,
  recipients      TEXT NOT NULL DEFAULT '[]',
  cc              TEXT, bcc TEXT, subject TEXT, body_text TEXT, body_html TEXT,
  message_id      TEXT, headers TEXT,
  received_at     TEXT NOT NULL,
  is_read         INTEGER NOT NULL DEFAULT 0,
  is_starred      INTEGER NOT NULL DEFAULT 0,
  mailbox         TEXT NOT NULL DEFAULT 'inbox'
);
CREATE UNIQUE INDEX mail_messages_account_resend
  ON mail_messages(account_id, resend_email_id);
CREATE INDEX mail_messages_account_received
  ON mail_messages(account_id, received_at DESC);

CREATE TABLE mail_drafts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  to_address TEXT NOT NULL DEFAULT '',
  subject    TEXT NOT NULL DEFAULT '',
  body_text  TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX mail_drafts_user ON mail_drafts(user_id, updated_at DESC);

CREATE TABLE mail_attachments (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  resend_attachment_id TEXT NOT NULL,
  message_id           INTEGER NOT NULL REFERENCES mail_messages(id),
  filename             TEXT NOT NULL,
  content_type TEXT, content_disposition TEXT, content_id TEXT, size INTEGER
);
CREATE INDEX mail_attachments_message ON mail_attachments(message_id);

CREATE TABLE mail_deleted_messages (
  account_id      INTEGER NOT NULL,
  resend_email_id TEXT NOT NULL,
  deleted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (account_id, resend_email_id)
);

CREATE TABLE mail_labels (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT 'grey',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX mail_labels_user_name
  ON mail_labels(user_id, name COLLATE NOCASE);

CREATE TABLE mail_message_labels (
  message_id INTEGER NOT NULL REFERENCES mail_messages(id),
  label_id   INTEGER NOT NULL REFERENCES mail_labels(id),
  PRIMARY KEY (message_id, label_id)
);

CREATE TABLE mail_user_state (
  user_id       INTEGER PRIMARY KEY,
  labels_seeded INTEGER NOT NULL DEFAULT 0
);
```

- `mail_accounts` is unique on `address` across the domain. A minted address belongs to exactly one user.
- `mail_messages` is unique on `(account_id, resend_email_id)`, not on the provider id alone. One received email can name recipients owned by different users; each user gets their own copy.
- `mail_deleted_messages` is a per-account tombstone. Deleting a message removes its rows and writes the tombstone in one batch; the sync never reimports a tombstoned id.
- `mail_labels` is scoped by `user_id`. The same name may exist for two users. `name` is unique per user, case-insensitively.
- `mail_message_labels` joins a message to a label. Both sides are checked against the signed-in user before the row is written.
- `mail_user_state.labels_seeded` makes starter-label seeding a once-per-user operation, so deleting every label does not resurrect the defaults.
- `mail_messages.mailbox` is `inbox`, `archive`, or `sent`. Starring sets `is_starred` without moving the message; the Starred view is a query. A send from a server account stores a copy with `mailbox = 'sent'`.
- `mail_drafts` holds one row per saved draft, scoped by `user_id`. Compose autosaves into it and deletes the row on send.

The native client keeps a `response_cache(key, value, updated_at)` SQLite table of the last JSON response per request, so it can render offline; the web client keeps the same cache in IndexedDB. See decision 32.

Starter labels, seeded on the first account or the first label read: `Clients` (purple), `Receipts` (blue), `Newsletters` (green), `Personal` (yellow). Colours are `purple`, `blue`, `green`, `yellow`, `pink`, `grey`.

The web API exposes these through `/api/mail/accounts`, `/api/mail/accounts/:id/messages`, `/api/mail/messages/:id`, `/api/mail/messages/:id/labels`, `/api/mail/labels`, `/api/mail/drafts`, `/api/mail/sync` and `/api/mail/send`. Every read and write is scoped by the authenticated user id; an id owned by someone else behaves as not found.

`/api/mail/send` prefers an `accountId` the user owns. A legacy native client that still sends `from` is accepted while the user has no server-side accounts; once the user has server accounts, `from` must be one of them.

### Relationship to native local storage

The native local `accounts`, `messages`, `attachments`, and `deleted_messages` tables remain unchanged. The web mail tables do not sync to the native app, and the native app's local accounts are not visible to the web app. The `MailClient` seam keeps the UI shared.

Different devices or browsers mint different addresses because web minting is server-side per user, while native minting stays local. Web addresses are unique across the domain. Native addresses are filtered against the domain-wide provider list on the device.

Native session tokens stay in the operating system credential store. The web session token stays in an httpOnly cookie. Neither goes into the mail store. The mail domain returned by login is not secret. Each client stores it in local config so account display and native minting can use it.

Web mail is recoverable while its Turso rows exist: clearing site data or switching browsers keeps accounts, messages, labels, and read state.

## User schema

The native client uses the local SQLite tables above. The web client keeps only device settings in IndexedDB; its mail lives in the `mail_*` Turso tables above. The API in `apps/web` also has one Turso table for manually provisioned users.

```sql
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

`AUTOINCREMENT` is required. A plain `INTEGER PRIMARY KEY` reuses the highest
deleted id, so a deleted user's token could resolve to a later user that reused
the id. `AUTOINCREMENT` never reuses an id, so deleting a user blocks that
user's token for good.

`is_admin` is 0 or 1. The provisioning script adds it idempotently to a table
created before the admin flag existed; existing rows default to 0.

### Authentication rules

- An administrator inserts rows into `users`. The API exposes no public operation that creates a user.
- `is_admin = 1` grants the admin routes. The API reads `is_admin` from Turso on every request and never trusts it from the token, so revoking it takes effect on the user's next request.
- `password_hash` contains an Argon2id or bcrypt hash, never a plaintext password.
- The API signs an expiring session token after verifying the password. The token contains the user ID and expiry, not the password or password hash.
- The API verifies the token signature and expiry on every request. It also checks that the user ID still exists in `users`.
- Deleting a user revokes access on the next request. Password changes do not invalidate existing tokens before they expire.
- Turso has no `sessions` table. Logout deletes the client token without changing Turso.
