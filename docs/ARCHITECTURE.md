# nullinbox architecture

nullinbox is a Tauri 2 desktop email client. All email plumbing runs in Rust inside the Tauri process. There is no Node runtime, no second process, no webhook, and no public URL. The React 19 frontend runs in the embedded webview.

The Rust backend owns the Resend API key, the SQLite database handle, and every network call. The frontend only renders UI and calls the backend through typed Tauri commands.

## Single-process model

One process runs everything. The Rust backend and the React frontend live in the same Tauri app (identifier `com.jasn.nullinbox`).

- Rust runs inside the Tauri process. It talks to Resend directly.
- React 19 + Vite runs in the Tauri webview. It has no direct network path to Resend.
- The frontend invokes Rust commands with `invoke`, Tauri's IPC mechanism for calling backend commands. Typed wrappers live in `src/lib/tauri.ts`.
- The Resend API key exists only in the Rust process. It never reaches the webview.

## Module layout

All backend modules live under `src-tauri/src`. Each line gives the module's responsibility and its state ownership.

- `lib.rs`: Tauri entry point. Manages `AppState`, registers commands, spawns the poll task. Owns the app lifecycle and the poll task.
- `state.rs`: `AppState` holds the SQLite connection as a `Mutex<rusqlite::Connection>`, the Resend client, and config (API key + domain + theme). Owns the DB connection and the Resend client.
- `config.rs`: load/save of config (`api_key`, `domain`, `theme`) from the `config` table; first-run detection. Owns no state; reads and writes the `config` table through the shared connection.
- `db.rs`: SQLite connection setup, migrations, shared helper accessors. Owns the schema and connection setup.
- `accounts.rs`: account CRUD and the word-pair address minting (`jazz-hornet-42@example.com`). Owns account rows and the minting rule.
- `mail.rs`: polling inbound (list received emails, store new ones), list/get/mark-read/delete messages. Owns message rows and the foreign-mail filter.
- `send.rs`: compose + send via Resend. Owns outbound sending.
- `poll.rs`: background task: every 30 s, calls `mail.rs` to fetch and store new inbound mail, then emits a refresh event to the frontend. Owns the poll loop and only talks to `mail.rs`.
- `resend.rs`: the Resend API client, a thin `reqwest` client over Resend's REST API. Sends mail with `POST /emails` and reads received mail with `GET /emails/receiving`. Owns the wire format and has no state.

See [DATA_MODEL.md](./DATA_MODEL.md) for the schema and the shared types, and [STATES.md](./STATES.md) for the state machines.

## Concurrency

`rusqlite::Connection` is `Send` but not `Sync`, so `AppState` wraps it in a `Mutex` to make it shareable across the Tauri runtime. Queries are synchronous and short, and the lock is held only for the duration of a query and never across an `.await`. Transient lock contention is acceptable in v1; a connection pool is the upgrade path if it becomes a problem.

## Migrations

`db.rs` creates the `schema_migrations` table, then applies numbered migrations at startup inside a single transaction and records each one. Migrations are forward-only; there are no down migrations in v1. Migration 1's SQL is exactly the schema block in [DATA_MODEL.md](./DATA_MODEL.md), the `config`, `accounts`, `messages`, and `attachments` tables, the two indexes, and `INSERT INTO schema_migrations (version) VALUES (1)`. `db.rs` creates `schema_migrations` before migration 1 runs.

## Tauri command surface

The frontend invokes these commands via `invoke`. Commands are thin wrappers. They hold no state and delegate to the module that owns the task.

```
get_setup_status() -> { configured: bool, domain: string | null, configSource: "env" | "sqlite" }
save_config(api_key: string, domain: string) -> void

list_accounts() -> Account[]
add_account() -> Account
delete_account(id: number) -> void

list_messages(account_id: number) -> MessageSummary[]
get_message(id: number) -> MessageFull
mark_read(id: number, read: boolean) -> void
delete_message(id: number) -> void

send_email(account_id: number, to: string, subject: string, html: string, text?: string) -> { id: string }

get_settings() -> { theme: "system" | "light" | "dark" }
set_theme(theme: "system" | "light" | "dark") -> void
poll_now() -> void
```

`send_email` builds the `from` address from the chosen account's minted address, validates that `to` is a non-empty string containing `@`, sends through Resend, and returns the Resend message id as `{ id }`. On failure it returns a mapped error: `invalid_recipient`, `domain_not_verified`, `unauthorized`, `rate_limited`, `network_error` (a timeout or connection failure), `server_error` (a Resend 5xx), or `unexpected_error` (any other 4xx or a malformed response). Sent mail is not stored locally in v1; only received mail is stored.

`poll_now()` runs the same loop on demand. It is single-flight with the timer and emits `mail-refresh` when it finishes. The `send_email` error strings come from the Resend client's HTTP status handling, described in the Resend client section.

Commands map to modules: `get_setup_status` and `save_config` to `config.rs`; the account commands to `accounts.rs`; the mail commands to `mail.rs`; `send_email` to `send.rs`; `get_settings` and `set_theme` to `config.rs`; and `poll_now` to `poll.rs`.

Commands return `Result<T, CmdError>`. `CmdError` serializes to `{ code: string, message: string }`, so a failed `invoke` rejects with that object. Examples: `send_email` resolves to `{ id: "..." }` or rejects with `{ code: "domain_not_verified", message: "..." }`; `add_account` resolves to an `Account` or rejects with `{ code: "mint_collision", message: "..." }`. The full code list is in the send and request error mapping table below.

```rust
#[derive(serde::Serialize)]
pub struct CmdError {
    pub code: String,
    pub message: String,
}

#[tauri::command]
async fn send_email(
    state: tauri::State<'_, AppState>,
    account_id: i64,
    to: String,
    subject: String,
    html: String,
    text: Option<String>,
) -> Result<send::SendReceipt, CmdError> {
    send::send_email(&state, account_id, to, subject, html, text).await
}
```

`SendReceipt` is `{ id: String }`. Every command has this shape: a thin `#[tauri::command]` wrapper that takes `State<'_, AppState>` and delegates to its module, returning `Result<T, CmdError>`.

`add_account` mints a local part, retries up to 5 times on a UNIQUE conflict, and returns the new `Account`. If all five attempts collide, it returns the error `mint_collision`. The account `name` is derived from the address local part, title-cased (for example, `jazz-hornet-42` becomes `Jazz Hornet 42`).

`save_config` overwrites the stored API key and domain, clears any NeedsAttention pause, and triggers an immediate poll. The auth error clears only after the next successful poll.

The `Account`, `MessageSummary`, and `MessageFull` types are defined in [DATA_MODEL.md](./DATA_MODEL.md).

## Polling loop

`lib.rs` spawns the poll task at startup. The loop runs every 30 seconds. Each cycle requests `GET /emails/receiving?limit=100`, newest first, then follows the `has_more` flag by passing `after=<last id>` until `has_more` is false. It also stops early on a page whose every message id is already stored locally. Foreign-mail ids are not stored, so the early stop only applies to pages whose ids are all minted messages. The app still stops after the first page that contains only already-stored minted ids, and it never tight-loops; a domain that receives a lot of foreign mail may warrant a stored seen-id set in a later version. The poll relies on the unique `resend_email_id` insert for idempotency.

1. `poll.rs` calls `mail.rs` to list received emails from Resend.
2. `mail.rs` inspects every recipient in each message's `to` array, lowercased and trimmed, and keeps the message only if some recipient matches a minted account. When several recipients match different accounts, the account of the first matching recipient wins (first-match tie-break). Everything else is dropped silently. This is the foreign-mail rule, detailed in [DATA_MODEL.md](./DATA_MODEL.md).
3. `mail.rs` skips ids that are already stored, and for each new message calls `GET /emails/receiving/{id}` once to fetch the body and headers. It inserts the message row and its attachment rows in one SQLite transaction, so a failure stores nothing for that message and it is retried on a later cycle. The unique `resend_email_id` keeps the retry idempotent. Missing optional fields are stored as `NULL`.
4. `poll.rs` emits a `mail-refresh` event after the poll finishes.

`poll_now()` triggers the same loop manually from Settings. Polls are single-flight: a boolean flag in `AppState` guards the loop so only one poll runs at a time, a trigger during a running poll is coalesced into it, and the command returns immediately; the frontend still receives the `mail-refresh` event only when the in-flight poll finishes. The loop state machine is in [STATES.md](./STATES.md).

Failures are classified. A network or DNS error, a timeout, an HTTP 5xx, an HTTP 429, or an HTTP 408 is transient: the loop logs it and retries on the next 30 s cycle without tight-looping. An HTTP 401 or 403 means the key is bad or missing: the loop emits an auth-error event and pauses in NeedsAttention until settings change. Resend also reports an invalid or missing key on the receiving endpoint as HTTP 400 with "API key is invalid" or "Missing API key", so a 400 or 422 whose message names the API key is treated as an auth failure too. Any other 4xx is logged and skipped for that cycle without pausing. The Polling, Retrying, and NeedsAttention states are in [STATES.md](./STATES.md). In short, a successful poll returns to Idle, a transient failure passes through Retrying, and a bad key parks in NeedsAttention. A boolean flag in `AppState` keeps the loop single-flight, so the transitions are safe.

## Events

The backend emits two Tauri events the frontend listens for.

- `mail-refresh`, emitted after every completed poll, timer or manual. Payload: `{ accountId: number | null, newMessages: number }`. `newMessages` may be 0. `accountId` is the single account that changed when exactly one changed, and `null` when no messages were stored or more than one account changed. Account creation and deletion do not emit `mail-refresh`.
- `poll-auth-error`, emitted when a poll fails with an auth error: a 401 or 403, or a 400/422 whose message names the API key. Payload: `{ code: "invalid_api_key" | "forbidden", message: string }`. The frontend clears it when a later poll succeeds. The mail view subscribes to both events and then calls `poll_now` once on mount, so a startup poll that ran before the webview was listening still surfaces its auth state.

## Storage

Storage is SQLite via `rusqlite`, inside the Tauri process. `AppState` holds the single shared connection. `db.rs` sets `PRAGMA foreign_keys = ON` on that connection at startup; the account and message cascades depend on it. The database file lives in the Tauri app data directory, one file per app install.

The schema and the TypeScript types shared with the frontend are in [DATA_MODEL.md](./DATA_MODEL.md).

## Resend client

`resend.rs` is a thin `reqwest` client over Resend's REST API rather than the official `resend-rs` SDK: the send path must read the raw HTTP status and error body to map each condition to the documented error code, and the base URL is injectable so tests can point it at a local mock server. HTML bodies are sanitized with the `ammonia` crate; the exact allowlist is in [DATA_MODEL.md](./DATA_MODEL.md). The API base URL is `https://api.resend.com`, and every request sends `Authorization: Bearer <key>` and a `User-Agent` header; Resend rejects requests without a `User-Agent` with HTTP 403.

- Send: `POST /emails` with `{ from, to, subject, html, text? }`. Returns `{ id }`.
- List received: `GET /emails/receiving?limit=100&after=<cursor>`, newest first. Responses use cursor pagination with `object`, `has_more`, and `data`; the next page passes `after=<last id>`. An optional `to` filter takes up to 20 comma-separated addresses and matches exactly and case-sensitively. The app fetches without that filter and matches case-insensitively client-side, because minted addresses are stored lowercase and a match must ignore the sender's casing.
- Retrieve one: `GET /emails/receiving/{id}` for the body, headers, and attachments.
- Attachments: `GET /emails/receiving/{id}/attachments/{attachment_id}` returns a metadata record whose `download_url` is valid for one hour (not fetched in v1).
- Errors: a non-2xx response returns a JSON error body such as `{ "statusCode": 422, "name": "validation_error", "message": "..." }`. The client surfaces the HTTP status and maps it to the retry classes described in the polling section.

The API key and the domain are entered on the first-run setup screen and stored in the `config` table. The key lives only in the Rust process. It is never sent to the frontend and never stored client-side.

### Send and request error mapping

`send_email` and the client map conditions to these error codes:

| Condition | Error code |
| --- | --- |
| `to` empty or missing `@`, or HTTP 400 or 422 | `invalid_recipient` |
| HTTP 401 | `unauthorized` |
| HTTP 403 with a domain-not-verified message | `domain_not_verified` |
| Other HTTP 403 | `unauthorized` |
| HTTP 429 | `rate_limited` |
| HTTP 5xx | `server_error` |
| HTTP 408 | `network_error` |
| Timeout or connection failure | `network_error` |
| Unknown or deleted `account_id` on send | `account_not_found` |
| Send when the API key or domain is not configured in `config` | `not_configured` |
| Any other 4xx that is not 401, 403, or 429, or malformed JSON | `unexpected_error` |

`account_not_found` is returned when `send_email` gets an `account_id` that is not in the database. `not_configured` is returned when the API key or domain is missing from `config`. Domain-verification failures come only from Resend as the 403 `domain_not_verified` row; the app does not perform a local domain-verification check.

### Command error codes

Besides the send errors above, commands share a small set of codes:

- `mint_collision`: `add_account` could not find a free address after 5 retries.
- `database_error`: a SQLite read or write failed.
- `config_error`: a config write failed.
- `migration_error`: a migration failed at startup; the app reports it and does not start the poll task.
- `message_not_found`: `get_message`, `mark_read`, or `delete_message` was called with an id that is not in the database.
- `invalid_theme`: `set_theme` was called with a value other than system, light, or dark.
- `invalid_api_key`: `save_config` was called with a key that is empty, contains whitespace, or does not start with `re_`.
- `invalid_domain`: `save_config` was called with a domain that fails the DNS-name validation.

Every command returns `Result<T, CmdError>` and uses `database_error` or `config_error` on failure. `add_account` also uses `mint_collision`, `delete_account` and `send_email` use `account_not_found` for an unknown id, the message commands use `message_not_found`, and `set_theme` uses `invalid_theme`. `CmdError` serializes to `{ code: string, message: string }`, so every command failure reaches the frontend as that object.

### Wire shapes

The client deserializes responses with serde, ignores unknown fields, and turns missing optional fields into `None`. A received email in the list response looks like:

```json
{ "id": "e_123", "from": "sender@example.com", "to": ["jazz-hornet-42@example.com"], "cc": [], "bcc": [], "subject": "Hello", "created_at": "2026-12-06T10:00:00.000Z", "attachments": [{ "id": "att_1", "filename": "note.pdf", "content_type": "application/pdf", "content_disposition": "attachment", "content_id": null, "size": 12345 }] }
```

`GET /emails/receiving/{id}` adds `text`, `html`, `message_id`, `headers`, `received_for`, and `authentication`. An error response looks like:

```json
{ "statusCode": 403, "name": "validation_error", "message": "The domain is not verified" }
```

## Configuration precedence

The effective API key and domain come from the `.env` override when `RESEND_KEY` and `DOMAIN` are both set; otherwise they come from the SQLite `config` table. `get_setup_status` returns configured true in either case, so the setup screen is skipped under the override. While the override is present, Settings shows the values as read-only, and `save_config` writes the SQLite config without changing the effective values. The frontend reads `configSource` from `get_setup_status` to decide whether the Settings key and domain fields are editable; they are read-only when the source is `env`. Removing the environment variables makes the stored config effective again. The override is honored in any build when both variables are present; a packaged build ships no `.env`, so production uses the stored config.

## Security posture

- No CORS exposure. The app exposes no public HTTP surface, so there is no browser CORS boundary to relax.
- No client-side key. The API key never reaches the webview or any JavaScript.
- No public URL. There is no webhook and no tunnel, so there is no network endpoint to attack.
- All Resend traffic runs server to server, from the Rust process.

## Authenticated service

The desktop client implements the direct-Resend architecture above. The following architecture is implemented by the Hono service in `server/`; see [SERVER.md](./SERVER.md) for its routes, configuration, and deployment.

### Components

| Component | Responsibility |
| --- | --- |
| Desktop and Android clients | Authenticate the user, create local accounts, store local messages, and render mail. |
| Hono on Vercel | Authenticate users and proxy Resend requests. |
| Turso | Store manually provisioned users. |
| Local SQLite | Store accounts, messages, attachments, read state, and deletion tombstones on each device. |
| Resend | Send and receive mail through requests made only by Hono. |

Hono has no account registry and no message store. Every device keeps its own account addresses and mail state.

### Authentication flow

1. The client sends a username and password to `POST /auth/login` over HTTPS.
2. Hono verifies the stored password hash and returns an expiring signed session token and the configured mail domain.
3. The client stores the token in the operating system credential store. It stores the non-secret domain in local config and never stores the password.
4. The client sends the token as `Authorization: Bearer <session-token>` on later requests.
5. Hono verifies the token signature and expiry, then checks that the token's user still exists in Turso.

Turso has no session table. Logout discards the token on the client. A stolen token remains usable until it expires unless an administrator deletes the user or rotates the signing secret. There is no per-session revocation.

### HTTP API

| Endpoint | Behavior |
| --- | --- |
| `POST /auth/login` | Verify a username and password, then return a signed session token, expiry, and mail domain. |
| `GET /mail/receiving` | Proxy one cursor-paginated page of received mail from Resend. |
| `GET /mail/receiving/:id` | Proxy one received message from Resend. |
| `POST /mail/send` | Validate the addresses and body, then send through Resend. |

The receiving endpoints return domain-wide results to every authenticated user. Each client applies its existing local account filter before storing and displaying messages.

The send endpoint accepts `from`, `to`, `subject`, `html`, and optional `text`. Hono parses `from` and requires its domain to equal `DOMAIN`. Any authenticated user can send from any address on that domain. Hono does not accept a user ID or local account ID.

### Client integration

The existing local account creation, message storage, and polling lifecycle remain in place. Login supplies the non-secret mail domain that local account minting requires. The network adapter changes from direct Resend calls to authenticated Hono calls. Account creation and deletion remain local operations and do not call Hono.

The client binary contains the public Hono origin. It contains no Resend key, Turso credential, session-signing secret, shared application token, or generated build code.

### Server configuration

Set these variables in the Vercel project environment:

| Variable | Purpose |
| --- | --- |
| `DOMAIN` | Mail domain accepted for sending and receiving. |
| `RESEND_KEY` | Full-access Resend key used by Hono for sending and receiving. |
| `SESSION_SECRET` | Secret used to sign and verify stateless session tokens. |
| `TURSO_URL` | URL of the shared Turso database. |
| `TURSO_TOKEN` | Auth token used by Hono to access Turso. |

These variables are server-only. They must not use public environment-variable prefixes or appear in client configuration.

### Security rules

- Hash passwords with Argon2id or bcrypt.
- Require HTTPS for every client request.
- Use a strong random `SESSION_SECRET` and short session expiry times.
- Rate-limit login attempts.
- Verify the session signature and expiry on every request.
- Check that the session user still exists in Turso on every request.
- Validate the `from` domain and all request bodies at the Hono boundary.
- Treat every authenticated user as trusted with domain-wide mail access.

CORS, user-agent checks, custom headers, and embedded build codes are not authorization mechanisms. A client code transmitted with each request would be extractable and replayable. The design therefore uses expiring signed sessions instead.

This service authenticates users but does not isolate their mail. Without account assignments, Hono cannot determine which addresses belong to a user. Local filtering controls what each installation displays. It does not prevent an authenticated user from calling the API for other domain-wide mail.

### Persistence limits

User records persist in Turso. Email accounts do not persist on the server. Reinstalling the app or changing devices loses local accounts unless the user restores the local database separately.

Messages remain device-local. A new device can import only messages still available through Resend and matching its newly created local accounts. Read state, message deletion, and deletion tombstones do not synchronize between devices.

## One owner per state

Every piece of state has one owner. Each task has one way to do it.

- `AppState` owns the DB connection and the Resend client. No other module opens a second connection or a second client.
- `poll.rs` owns the poll loop. It only talks to `mail.rs`.
- `accounts.rs`, `mail.rs`, `send.rs`, and `config.rs` each own one domain of logic.
- Commands are thin wrappers over those modules. They carry no state and duplicate no logic.

This prevents two owners from writing the same row, keeps each task on one code path, and keeps the app testable.

For the overall app, see [README.md](../README.md).
