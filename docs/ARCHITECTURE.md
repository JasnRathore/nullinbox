# nullinbox architecture

nullinbox is a native and web email client that talks to an authenticated API for every piece of mail plumbing. The native app is a Tauri 2 application (a Rust backend plus a React webview) that stores accounts, messages, attachments, read state, and deletion tombstones in local SQLite, and keeps only a signed session token in the operating system credential store. The web app is a Next.js application that stores accounts, messages, read state, labels, and deletion tombstones in Turso through the API, scoped to the signed-in user, and keeps only its session in an httpOnly cookie plus `domain` and `theme` in IndexedDB. Both render the shared components in `@nullinbox/ui`. The API, deployed on Vercel with a Turso store for users and web mail, holds the Resend key and is the only component that calls Resend.

There is no client Resend key and no direct Resend network path. Every client logs in against the API and sends and receives mail through it. The web app and API live at `https://mail.nullinbox.fun`. The mail domain stays `nullinbox.fun`. See [SERVER.md](./SERVER.md) for the service and [WEB_PLATFORM.md](./WEB_PLATFORM.md) for the web platform plan.

## Native client model

One process runs the client. The Rust backend and the React frontend live in the same Tauri app (identifier `com.jasn.nullinbox`).

- Rust runs inside the Tauri process. It owns local SQLite, the API HTTP client, and the signed session token, and it talks to the API over HTTPS.
- React 19 + Vite runs in the Tauri webview. It has no direct network path to Resend or to the API; every call goes through Rust.
- The frontend invokes Rust commands with `invoke`, Tauri's IPC mechanism for calling backend commands. Typed wrappers live in `src/lib/tauri.ts`.
- The session token exists only in the Rust process and in the OS credential store. It never reaches the webview.
- The password reaches Rust only for the duration of a `login` call. It is never stored, and it never reaches the webview after the call returns.

## Web client model

The web app runs in a browser. It renders the same components as the native app and reaches the API over HTTPS on its own origin `https://mail.nullinbox.fun`.

- Next.js serves the UI and implements the API with route handlers under `app/api`. See [WEB_PLATFORM.md](./WEB_PLATFORM.md).
- The server mints accounts and stores messages, attachments, read state, labels, and deletion tombstones in Turso. Every row is scoped by `mail_accounts.user_id`.
- Sync runs server-side. The API matches inbound recipients against the signed-in user's accounts, stores the first match, and drops everything else. The browser keeps only `domain` and `theme` in IndexedDB.
- The web app logs in through `POST /api/session`. The session route calls the same login handler as `POST /api/auth/login`, sets the token in an httpOnly `ni_session` cookie, and returns the auth status without the token. The web JavaScript never reads the token.
- The protected route handlers accept either `Authorization: Bearer <token>` or the `ni_session` cookie. Native clients use bearer tokens. The web app uses the cookie.
- The web app polls every 30 seconds while a session exists and the document is visible. It does not poll after the tab closes.

## Shared packages

The UI is shared. `@nullinbox/client` owns the domain types, the `MailClient` interface, its React provider and hook, and the theme provider. `@nullinbox/ui` owns the shadcn primitives, the app components, the icons, and the Tailwind theme CSS.

The `MailClient` interface is the seam. The native app provides an adapter over Tauri `invoke` and `listen`. The web app provides an adapter over `fetch` and the authenticated mail API. A component reads data only through `useMailClient()`. No shared component imports `@tauri-apps/api`. Label methods are optional on the interface, so the native adapter compiles without a Rust change and the UI hides labels where they are unsupported. See [WEB_PLATFORM.md](./WEB_PLATFORM.md) for the interface and the provider order.

## Module layout

All native backend modules live under `src-tauri/src`. Each line gives the module's responsibility and its state ownership.

- `lib.rs`: Tauri entry point. Builds `AppState`, restores any stored session, registers commands, and spawns the poll task.
- `state.rs`: `AppState` holds the SQLite connection as a `Mutex<rusqlite::Connection>`, the effective config, the reusable `reqwest::Client`, the API base, the in-memory session token, the `SessionStore` that persists it, and the poll single-flight and paused flags. Owns the DB connection, the HTTP client, and the session token.
- `config.rs`: load/save of the `domain` and `theme` config keys, theme validation, auth status, and the login-domain write. Owns no state; reads and writes the `config` table through the shared connection.
- `db.rs`: SQLite connection setup, migrations, shared helper accessors. Owns the schema and connection setup.
- `accounts.rs`: the legacy on-device account store and word-pair address minting, kept for the one-time import of accounts minted before server storage. New accounts are minted by `remote.rs`.
- `mail.rs`: the message and attachment wire types shared with the service, the HTML sanitizer, and the legacy on-device store kept for tests. New mail is read from the service through `remote.rs`.
- `remote.rs`: the server-backed mail layer. Accounts, messages, labels, sync, and send all go through the authenticated `/api/mail` endpoints, so desktop and Android share one store with the web app. Also imports legacy on-device accounts on login.
- `send.rs`: compose and send through the API. Owns outbound sending.
- `api.rs`: the API client, a thin `reqwest` client over the service's REST API. Logs in with `POST /api/auth/login`, reads the signed-in user with `GET /api/auth/me`, and drives the admin endpoints. Owns the wire format and the status-to-code mapping and has no state.
- `http.rs`: builds the one shared `reqwest::Client`. It is configured with an explicit rustls trust store seeded from Mozilla's bundled roots (`webpki-roots`), not reqwest's default platform verifier. The platform verifier panics on Android unless a JVM component is initialized at startup, which aborted the process on the first HTTPS call; verifying in-process keeps one code path on desktop and Android.
- `session.rs`: the `SessionStore` trait and its platform implementations, which persist only the signed session token, never the password. Desktop uses the OS credential store (keyring); Android uses an app-private file, since it has no keyring crate.
- `resend.rs`: the shared receiving wire types and the retry classification the poll loop reads. Sending now runs through the API, so this module no longer talks to Resend directly.
- `error.rs`: `CmdError`, the wire shape every command returns on failure.
- `poll.rs`: the background task. Every 30 s it calls `remote.rs` to sync mail with the service, then emits an event to the frontend. Owns the poll loop and its pause policy.

See [DATA_MODEL.md](./DATA_MODEL.md) for the schema and the shared types, and [STATES.md](./STATES.md) for the state machines.

## Concurrency

`rusqlite::Connection` is `Send` but not `Sync`, so `AppState` wraps it in a `Mutex` to make it shareable across the Tauri runtime. Queries are synchronous and short, and the lock is held only for the duration of a query and never across an `.await`. Transient lock contention is acceptable in v1; a connection pool is the upgrade path if it becomes a problem.

## Migrations

`db.rs` creates the `schema_migrations` table, then applies numbered migrations at startup inside a single transaction and records each one. Migrations are forward-only; there are no down migrations in v1. Migration 1's SQL is exactly the schema block in [DATA_MODEL.md](./DATA_MODEL.md), the `config`, `accounts`, `messages`, and `attachments` tables, the two indexes, and `INSERT INTO schema_migrations (version) VALUES (1)`. `db.rs` creates `schema_migrations` before migration 1 runs.

## Tauri command surface

The frontend invokes these commands via `invoke`. Commands are thin wrappers. They hold no state and delegate to the module that owns the task.

```
get_auth_status() -> { authenticated: boolean, domain: string | null }
login(username: string, password: string) -> { authenticated: boolean, domain: string | null }
logout() -> void

list_accounts() -> Account[]
add_account() -> Account
delete_account(id: number) -> void

list_messages(account_id: number) -> MessageSummary[]
get_message(id: number) -> MessageFull
mark_read(id: number, read: boolean) -> void
delete_message(id: number) -> void

list_labels() -> Label[]
create_label(name: string, color: string) -> Label
delete_label(id: number) -> void
set_message_label(message_id: number, label_id: number, on: boolean) -> void

send_email(account_id: number, to: string, subject: string, html: string, text?: string) -> { id: string }

get_settings() -> { theme: "system" | "light" | "dark" }
set_theme(theme: "system" | "light" | "dark") -> void
poll_now() -> void
```

`login` posts the username and password to `POST /auth/login` on the API. On success it stores the returned session token in the OS credential store, saves the returned mail domain to local config, resumes polling, and starts an immediate poll. It returns the new auth status. The password is not stored.

`logout` deletes the stored session token and clears the in-memory session. The stored domain stays on the device; accounts and messages live on the server.

`get_auth_status` reports whether a session token is present and the effective mail domain.

`send_email` builds the `from` address from the chosen account's minted address, validates that `to` is a non-empty string containing `@`, and sends through the API with the stored session token, returning the Resend message id as `{ id }`. On failure it returns a mapped error: `invalid_recipient`, `unauthorized`, `rate_limited`, `server_error`, `network_error` (a timeout, a connection failure, or an API 503), or `unexpected_error` (any other status or a malformed response). A send against a missing or expired session returns `unauthorized`; the compose draft is parked so re-authenticating does not lose it. Sent mail is not stored locally in v1; only received mail is stored.

`poll_now()` runs the same loop on demand. It is single-flight with the timer and emits `mail-refresh` when it finishes. A manual refresh is allowed while the loop is paused, so the user can retry without logging in again, but it is a no-op when no session is present.

Commands map to modules: `get_auth_status`, `login`, and `logout` to `config.rs` with `api.rs` and `session.rs`; the account, mail, and label commands to `remote.rs`; `send_email` to `remote.rs`; `get_settings` and `set_theme` to `config.rs`; and `poll_now` to `poll.rs`.

Commands return `Result<T, CmdError>`. `CmdError` serializes to `{ code: string, message: string }`, so a failed `invoke` rejects with that object. Examples: `send_email` resolves to `{ id: "..." }` or rejects with `{ code: "unauthorized", message: "..." }`; `add_account` resolves to an `Account` or rejects with `{ code: "mint_collision", message: "..." }`. The full code list is in the send and request error mapping table below.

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

`add_account` mints a local part, retries up to 5 times on a UNIQUE conflict, and returns the new `Account`. If all five attempts collide, it returns the error `mint_collision`. When no login domain is stored yet, it returns `config_error`. The account `name` is derived from the address local part, title-cased (for example, `jazz-hornet-42` becomes `Jazz Hornet 42`).

The `Account`, `MessageSummary`, and `MessageFull` types are defined in [DATA_MODEL.md](./DATA_MODEL.md).

## Polling loop

`lib.rs` spawns the poll task at startup. Each cycle runs only while a session token is present. The loop runs every 30 seconds. Each cycle requests `GET /mail/receiving?limit=100` through the API, newest first, then follows the `has_more` flag by passing `after=<last id>` until `has_more` is false. It also stops early on a page whose every message id is already stored locally or tombstoned. Foreign-mail ids are never known, so the early stop only applies to pages whose ids are all minted messages. The app never tight-loops; a domain that receives a lot of foreign mail may warrant a stored seen-id set in a later version. The poll relies on the unique `resend_email_id` insert for idempotency.

1. `poll.rs` calls `mail.rs` to list received emails through the API.
2. `mail.rs` inspects every recipient in each message's `to` array, lowercased and trimmed, and keeps the message only if some recipient matches a minted account. When several recipients match different accounts, the account of the first matching recipient wins (first-match tie-break). Everything else is dropped silently. This is the foreign-mail rule, detailed in [DATA_MODEL.md](./DATA_MODEL.md). The receiving endpoints return domain-wide results; this local filter is what limits what each installation stores and shows.
3. `mail.rs` skips ids that are already stored or tombstoned, and for each new message calls `GET /mail/receiving/{id}` once to fetch the body and headers. It inserts the message row and its attachment rows in one SQLite transaction, so a failure stores nothing for that message and it is retried on a later cycle. The unique `resend_email_id` keeps the retry idempotent. Missing optional fields are stored as `NULL`.
4. `poll.rs` emits a `mail-refresh` event after the poll finishes.

`poll_now()` triggers the same loop manually from the mail view. Polls are single-flight: a boolean flag in `AppState` guards the loop so only one poll runs at a time, a trigger during a running poll is coalesced into it, and the command returns immediately; the frontend still receives the `mail-refresh` event only when the in-flight poll finishes. The loop state machine is in [STATES.md](./STATES.md).

Failures are classified by the receiving client:

- A network or DNS error, a timeout, an HTTP 408, an HTTP 429, an HTTP 5xx, or a malformed body is transient: the loop logs it and retries on the next 30 s cycle without tight-looping.
- An HTTP 401 means the session token is missing, invalid, or expired. The loop clears the stored token, parks the loop, and emits `poll-auth-error` with code `session_expired`. The frontend returns to the login screen to re-authenticate. A blocked session is not retried until the user logs in again.
- Any other non-2xx is logged and skipped for that cycle without pausing.

The Idle, Polling, Retrying, and Session-expired states are in [STATES.md](./STATES.md).

## Events

The backend emits two Tauri events the frontend listens for.

- `mail-refresh`, emitted after every completed poll, timer or manual. Payload: `{ accountId: number | null, newMessages: number }`. `newMessages` may be 0. `accountId` is the single account that changed when exactly one changed, and `null` when no messages were stored or more than one account changed. Account creation and deletion do not emit `mail-refresh`.
- `poll-auth-error`, emitted when a poll fails with an auth error, meaning an API 401. Payload: `{ code: "session_expired", message: string }`. The frontend clears its attention banner on the next `mail-refresh`, and returns to the login screen when the code is `session_expired`. The mail view subscribes to both events and then calls `poll_now` once on mount, so a startup poll that ran before the webview was listening still surfaces its auth state.

## Storage

Storage is SQLite via `rusqlite`, inside the Tauri process. `AppState` holds the single shared connection. `db.rs` sets `PRAGMA foreign_keys = ON` on that connection at startup; the account and message cascades depend on it. The database file lives in the Tauri app data directory, one file per app install. Since all clients became server-backed, the local database holds only device config (`domain`, `theme`, admin flag); the account and message tables remain for the one-time import of pre-server accounts, after which they are cleared. Mail now lives in Turso and is reached through `remote.rs`.

The schema and the TypeScript types shared with the frontend are in [DATA_MODEL.md](./DATA_MODEL.md).

## API client

`api.rs` is a thin `reqwest` client over the API's REST surface rather than the official `resend-rs` SDK or a direct Resend call: the client must read the raw HTTP status and error body to map each condition to the documented error code, and the base URL is injectable so tests can point it at a local mock server. The client reads the service's `{ "error": { "code", "message" } }` body and surfaces only `message`. HTML bodies are sanitized with the `ammonia` crate before storage; the exact allowlist is in [DATA_MODEL.md](./DATA_MODEL.md). The default API base is `https://mail.nullinbox.fun/api`; the `NULLINBOX_API_BASE` environment override replaces it when set and non-empty (see Configuration). Every request sends a `User-Agent` header and, except for login, `Authorization: Bearer <session-token>`.

- Login: `POST /auth/login` with `{ username, password }`. Returns `{ token, expiresAt, domain }`; the client reads `token` and `domain`.
- List received: `GET /mail/receiving?limit=100&after=<cursor>`, newest first, proxied from Resend. Responses use cursor pagination with `object`, `has_more`, and `data`; the next page passes `after=<last id>`. The client matches recipients case-insensitively client-side, because the service returns domain-wide results and minted addresses are stored lowercase.
- Retrieve one: `GET /mail/receiving/{id}` for the body, headers, and attachments.
- Attachments: the received object carries attachment metadata; raw attachment bytes stay out of the app.
- Send: `POST /mail/send` with `{ from, to, subject, html, text? }`. The service validates the `from` domain and forwards to Resend.
- Errors: a non-2xx response returns `{ "error": { "code": string, "message": string } }`. The client maps the status to the codes below.

The mail domain comes from the last successful login and is stored in the `config` table so local account minting can use it. The session token lives only in the Rust process and the OS credential store. There is no client Resend key.

### Send and request error mapping

`login` and `send_email` map conditions to these error codes:

| Condition | Error code |
| --- | --- |
| `to` empty or missing `@` on send (checked before any request) | `invalid_recipient` |
| API 400 on send (malformed body, off-domain `from`, or a Resend non-auth 4xx) | `invalid_recipient` |
| API 401 on send or login (missing, invalid, or expired session, or bad credentials) | `unauthorized` |
| Send or poll with no stored session token | `unauthorized` |
| API 429 on send or login | `rate_limited` |
| API 502 on send (Resend rejected the request) | `server_error` |
| API 5xx on login | `server_error` |
| API 503 on send (Resend unreachable) | `network_error` |
| Timeout or connection failure | `network_error` |
| Unknown or deleted `account_id` on send | `account_not_found` |
| Any other non-2xx status, or a malformed 2xx body | `unexpected_error` |

The receiving path (`GET /mail/receiving`) does not return these codes to the user. It classifies a failure for the poll loop: an API 401 is an auth failure (`session_expired`), 408/429/5xx/transport failures are transient, and any other non-2xx is logged and skipped for the cycle. The classification lives in `resend.rs`.

### Command error codes

Besides the send and login errors above, commands share a small set of codes:

- `mint_collision`: `add_account` could not find a free address after 5 retries.
- `database_error`: a SQLite read or write failed.
- `config_error`: a config write failed, or `add_account` ran with no login domain stored.
- `migration_error`: a migration failed at startup; the app reports it and does not start the poll task.
- `message_not_found`: `get_message`, `mark_read`, or `delete_message` was called with an id that is not in the database.
- `invalid_theme`: `set_theme` was called with a value other than system, light, or dark.
- `invalid_domain`: the domain from a login response fails the DNS-name validation, so it is not stored.
- `unexpected_error`: a credential-store read or write failed in a way without a more specific code.

Every command returns `Result<T, CmdError>` and uses `database_error` or `config_error` on failure. `add_account` also uses `mint_collision`, `delete_account` and `send_email` use `account_not_found` for an unknown id, the message commands use `message_not_found`, and `set_theme` uses `invalid_theme`. `CmdError` serializes to `{ code: string, message: string }`, so every command failure reaches the frontend as that object. A session-store read, write, or delete failure surfaces as `unexpected_error`.

### Wire shapes

The client deserializes responses with serde, ignores unknown fields, and turns missing optional fields into `None`. A received email in the list response, proxied from Resend and augmented by the service, looks like:

```json
{ "id": "e_123", "from": "sender@example.com", "to": ["jazz-hornet-42@example.com"], "cc": [], "bcc": [], "subject": "Hello", "created_at": "2026-12-06T10:00:00.000Z", "attachments": [{ "id": "att_1", "filename": "note.pdf", "content_type": "application/pdf", "content_disposition": "attachment", "content_id": null, "size": 12345 }] }
```

`GET /mail/receiving/{id}` adds `text`, `html`, `message_id`, `headers`, `received_for`, and `authentication`. An API error response looks like:

```json
{ "error": { "code": "unauthorized", "message": "Authentication required" } }
```

## Configuration

The client stores two config keys in the SQLite `config` table: `domain` (the mail domain returned by the last successful login, used to mint local addresses) and `theme` (`system`, `light`, or `dark`). There is no API-key config and no environment override of the domain or theme. The domain is validated as a DNS name before it is stored.

The API base the native client talks to defaults to `https://mail.nullinbox.fun/api`. The `NULLINBOX_API_BASE` environment variable overrides it when set and non-empty; a trailing slash is stripped. This is a development and test override, so a build can point at a local or staging service. A packaged production build carries the default base and needs no environment.

The server's own configuration is separate and server-only; see [SERVER.md](./SERVER.md) and the server configuration table below.

## Security posture

- No client-side Resend key. The client holds only a signed session token, and the token never reaches the webview.
- No password storage. The password is used for the login request and then discarded.
- No public client surface. The client exposes no HTTP endpoint to attack.
- All Resend traffic runs server-side, from the API. Every client reaches only the API base over HTTPS.
- The native token lives in the OS credential store, and an API 401 clears it and returns the app to login. The web token lives in an httpOnly cookie.

## Authenticated service

Every client is built against the authenticated API in `apps/web`. The route handlers live under `app/api`, and the shared server modules live under `src/lib/server`. This section summarizes the API; see [SERVER.md](./SERVER.md) for its routes, configuration, provisioning, and deployment.

### Components

| Component | Responsibility |
| --- | --- |
| Desktop and Android clients | Authenticate the user, mint accounts locally, store local messages, and render mail. |
| Web client | Authenticate the user, render server-owned accounts and mail, and keep `domain` and `theme` locally. |
| `@nullinbox/ui` | Render the shared React components in the native and web apps. |
| Next.js on Vercel | Serve the web UI and run the API route handlers. |
| API route handlers (`apps/web/app/api`) | Authenticate users, scope mail reads and writes to the caller, and proxy Resend. |
| Turso | Store manually provisioned users and the web `mail_*` tables. |
| Local SQLite | Store accounts, messages, attachments, read state, and deletion tombstones on each native device. |
| IndexedDB | Store `domain` and `theme` in each web browser. |
| Resend | Send and receive mail through requests made only by the API. |

The native app keeps its own local account registry and message store. The API owns the web account registry and mail store, and every query is scoped to the signed-in user.

### Authentication flow

1. The client sends a username and password to `POST /auth/login` over HTTPS.
2. The API verifies the stored password hash and returns an expiring signed session token and the configured mail domain.
3. The client stores the token in the platform session store. It stores the non-secret domain in local config and never stores the password.
4. The client sends the token as `Authorization: Bearer <session-token>` on later requests.
5. The API verifies the token signature and expiry, then checks that the token's user still exists in Turso.

Turso has no session table. Logout discards the token on the client. A stolen token remains usable until it expires unless an administrator deletes the user or rotates the signing secret. There is no per-session revocation.

### HTTP API

The Next.js app serves these routes under `/api`. The native client uses the base `https://mail.nullinbox.fun/api`. The web client uses its own origin and the cookie session.

| Endpoint | Behavior |
| --- | --- |
| `POST /api/auth/login` | Verify a username and password, then return a signed session token, expiry, and mail domain. |
| `GET /api/mail/receiving` | Proxy one cursor-paginated page of received mail from Resend. |
| `GET /api/mail/receiving/:id` | Proxy one received message from Resend. |
| `POST /api/mail/sync` | Pull provider pages, match recipients to the caller's accounts, and store new messages. |
| `GET`/`POST /api/mail/accounts` | List the caller's accounts or mint a new one. |
| `DELETE /api/mail/accounts/:id` | Delete one of the caller's accounts and its mail. |
| `GET /api/mail/accounts/:id/messages` | List the caller's messages for one account. |
| `GET`/`PATCH`/`DELETE /api/mail/messages/:id` | Read a message, set its read state, or delete it. |
| `POST`/`DELETE /api/mail/messages/:id/labels` | Add or remove a label on a message. |
| `GET`/`POST /api/mail/labels` | List or create the caller's labels. |
| `DELETE /api/mail/labels/:id` | Delete one of the caller's labels. |
| `POST /api/mail/send` | Validate the addresses and body, verify account ownership, then send through Resend. |

The mail routes are user-scoped. Every id is joined through `mail_accounts.user_id`, so a message, account, or label owned by another user behaves as not found. The proxy routes remain for the native client, which still filters domain-wide mail locally.

The send endpoint accepts `accountId` or `from`, plus `to`, `subject`, `html`, and optional `text`. When `accountId` is present the API verifies the caller owns it and uses its address. When only `from` is present, the address must equal `DOMAIN`, and it must be one of the caller's server accounts if any exist; the legacy path keeps native clients working while they have no server-side accounts.

### Client integration

Native account creation, message storage, and the polling lifecycle stay in the Rust process. Login supplies the non-secret mail domain that native minting requires, and the native network adapter talks to the authenticated API rather than to Resend.

The web client creates, deletes, and reads accounts through `/api/mail`. Login supplies the domain for display; account minting happens on the server. Sync runs through `/api/mail/sync`, and the web client reloads the affected list when the sync reports new mail.

The native client binary contains the public API base. The web bundle contains no secret. Neither contains a Resend key, Turso credential, session-signing secret, shared application token, or generated build code.

### Server configuration

Set these variables in the Vercel project environment:

| Variable | Purpose |
| --- | --- |
| `DOMAIN` | Mail domain accepted for sending and receiving. |
| `RESEND_KEY` | Full-access Resend key used by the API for sending and receiving. |
| `SESSION_SECRET` | Secret used to sign and verify stateless session tokens. |
| `SESSION_TTL_SECONDS` | Optional. Session lifetime. Defaults to 43200. |
| `TURSO_URL` | URL of the shared Turso database. |
| `TURSO_TOKEN` | Auth token used by the API to access Turso. |

These variables are server-only. They must not use public environment-variable prefixes or appear in client configuration.

### Security rules

- Hash passwords with Argon2id or bcrypt.
- Require HTTPS for every client request.
- Use a strong random `SESSION_SECRET` and short session expiry times.
- Rate-limit login attempts.
- Verify the session signature and expiry on every request.
- Check that the session user still exists in Turso on every request.
- Validate the `from` domain and all request bodies at the API boundary.
- Scope every web mail query to the signed-in user through `mail_accounts.user_id`.
- Treat the provider receiving list as domain-wide input and filter it to the caller's accounts before storing.

CORS, user-agent checks, custom headers, and embedded build codes are not authorization mechanisms. A client code transmitted with each request would be extractable and replayable. The design therefore uses expiring signed sessions instead.

The web mail routes isolate users. Every account, message, label, and label assignment is checked against the caller before it is read or written; an id owned by another user behaves as not found. The proxy receiving routes remain domain-wide for the native client, which filters locally, but they do not expose another user's stored web mail.

### Persistence limits

User records and web mail persist in Turso. Clearing browser site data or switching browsers keeps web accounts, messages, labels, read state, and tombstones. Native accounts and messages stay device-local; reinstalling the native app or changing devices loses them unless the user restores the local database separately. There is no native account or message recovery, and the two stores do not synchronize.

A native device can reimport only messages still available through Resend and matching its local accounts. Native read state, message deletion, and deletion tombstones do not synchronize between devices.

## One owner per state

Every piece of state has one owner. Each task has one way to do it.

- `AppState` owns the DB connection, the HTTP client, the session token, and its `SessionStore`. No other module opens a second connection or a second client.
- `poll.rs` owns the poll loop. It only talks to `mail.rs`.
- `accounts.rs`, `mail.rs`, `send.rs`, `config.rs`, and `api.rs` each own one domain of logic.
- Commands are thin wrappers over those modules. They carry no state and duplicate no logic.

This prevents two owners from writing the same row, keeps each task on one code path, and keeps the app testable.

For the overall app, see [README.md](../README.md).
