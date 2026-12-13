# nullinbox server

The nullinbox API is served by the Next.js app in `apps/web`. It logs users in,
stores the web app's mail per user, and proxies Resend requests. It runs on
Vercel at `https://mail.nullinbox.fun`, stores users and web mail in Turso, and
holds the Resend key so no client needs it. See the [service architecture](ARCHITECTURE.md#authenticated-service),
[the web platform](WEB_PLATFORM.md), and the [design
decisions](DESIGN.md#authenticated-proxy-decisions) for why it is shaped this
way.

The route handlers live in `apps/web/app/api`. The shared server modules live in
`apps/web/src/lib/server`. There is no separate server package.

## What it owns

- It authenticates users against hashed passwords stored in Turso.
- It signs a stateless session token and verifies it on every request.
- It exposes a small admin API for managing users. Admin status is read from
  Turso on every request, never trusted from the token alone.
- It proxies receiving and sending to Resend with its own key.
- It stores web accounts, messages, attachments, read state, labels, and delete
  tombstones in the `mail_*` Turso tables, scoped to the signed-in user.
- Turso has no session table.

Native accounts and messages stay on each device. The API owns the web store,
where every account, message, and label is reached through
`mail_accounts.user_id`; another user's id behaves as not found. The raw
receiving proxy remains domain-wide for the native client, which filters
locally.

## Routes

The route handlers use the paths below. The native client uses the base
`https://mail.nullinbox.fun/api`. The web client uses its own origin and an
httpOnly cookie.

| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Reports readiness. Verifies Turso connectivity. |
| `POST` | `/auth/login` | none | Verifies a username and password, returns a signed session token, expiry, the mail domain, and the caller's admin flag. |
| `GET` | `/auth/me` | bearer | Returns the caller's `id`, `username`, and `isAdmin`. |
| `GET` | `/mail/receiving` | bearer | Proxies one cursor-paginated page of received mail. Query: `limit` (values above 100 clamp to 100; invalid values default to 100) and `after`. |
| `GET` | `/mail/receiving/:id` | bearer | Proxies one received message. |
| `POST` | `/mail/sync` | bearer | Pulls provider pages, matches recipients to the caller's accounts, and stores new messages. Returns `{ newMessages, accountIds }`. |
| `GET` | `/mail/accounts` | bearer | Lists the caller's accounts. |
| `POST` | `/mail/accounts` | bearer | Mints an account on `DOMAIN` and returns it with 201. |
| `DELETE` | `/mail/accounts/:id` | bearer | Deletes one of the caller's accounts and its mail. Returns 204. |
| `GET` | `/mail/accounts/:id/messages` | bearer | Lists the caller's messages for one account, newest first. Optional `?mailbox=inbox\|starred\|archive\|sent`; defaults to inbox. |
| `GET` | `/mail/messages/:id` | bearer | Returns one message with body, attachments, and labels. |
| `PATCH` | `/mail/messages/:id` | bearer | Sets any of `isRead`, `isStarred`, `isArchived`. Returns 204. |
| `DELETE` | `/mail/messages/:id` | bearer | Deletes a message and writes a tombstone. Returns 204. |
| `POST` | `/mail/messages/:id/labels` | bearer | Adds a label to a message. Body: `labelId`. Returns 204. |
| `DELETE` | `/mail/messages/:id/labels/:labelId` | bearer | Removes a label from a message. Returns 204. |
| `GET` | `/mail/labels` | bearer | Lists the caller's labels, seeding the starters once. |
| `POST` | `/mail/labels` | bearer | Creates a label. Body: `name`, optional `color`. Returns 201. |
| `DELETE` | `/mail/labels/:id` | bearer | Deletes one of the caller's labels. Returns 204. |
| `GET` | `/mail/drafts` | bearer | Lists the caller's drafts, newest first. |
| `POST` | `/mail/drafts` | bearer | Creates a draft. Body: `accountId`, optional `toAddress`, `subject`, `bodyText`. Returns 201. |
| `PATCH` | `/mail/drafts/:id` | bearer | Updates a draft. Returns the saved draft. |
| `DELETE` | `/mail/drafts/:id` | bearer | Deletes a draft. Returns 204. |
| `POST` | `/mail/send` | bearer | Validates and sends a message. Body: `accountId` or `from`, plus `to`, `subject`, `html`, optional `text`. A send from a server account also stores a copy in Sent. |
| `GET` | `/admin/users` | bearer + admin | Lists users as `{ users: [{ id, username, isAdmin, createdAt }] }`. Never returns a password hash. |
| `POST` | `/admin/users` | bearer + admin | Creates a user. Body: `username`, `password`, optional `isAdmin`. Returns 201 with the new user. |
| `PATCH` | `/admin/users/:id` | bearer + admin | Grants or revokes admin. Body: `isAdmin` (boolean). Returns the updated user. |
| `POST` | `/admin/users/:id/password` | bearer + admin | Resets a user's password. Body: `password`. Returns 204. |
| `DELETE` | `/admin/users/:id` | bearer + admin | Deletes a user. Returns 204. |

The web app adds three session routes outside the mail and admin route handlers.

| Method | Path | Behavior |
| --- | --- | --- |
| `POST` | `/api/session` | Logs in through the login route, sets the `ni_session` httpOnly cookie, and returns the auth status without the token. |
| `GET` | `/api/session` | Reads the cookie, calls `/auth/me`, and returns the auth status. |
| `DELETE` | `/api/session` | Clears the cookie. |

Admin routes require a valid session whose Turso row still has `is_admin = 1`.
A valid token for a non-admin returns `403 forbidden`, and revoking admin takes
effect on the user's next request. An admin cannot demote or delete their own
account; both return `400`.

`POST /auth/login` returns:

```json
{ "token": "<signed JWT>", "expiresAt": "2026-12-06T20:00:00.000Z", "domain": "example.com", "isAdmin": false }
```

Usernames are 1 to 200 characters. Passwords are 1 to 72 UTF-8 bytes, bcrypt's
limit. Creating a user whose username already exists returns
`409 username_taken`.

`POST /mail/send` returns the Resend receipt `{ "id": "<resend id>" }`. When the
body has `accountId`, the API verifies the caller owns that account and sends
from its address. Otherwise it uses `from`, which must parse as an email and
have domain `DOMAIN`; if the caller already has server accounts, `from` must be
one of them. The legacy `from` path keeps native clients working. Off-domain
senders and malformed bodies are rejected before Resend is called. Request
bodies are capped at 2 MB, and the `html` and `text` fields at 1,000,000
characters each.

## Sessions

A session token is an HS256 JWT signed with `SESSION_SECRET`. Its payload carries
the user id and the issued and expiry times. It carries no password and no
password hash. On every request the server verifies the signature and expiry and
loads the user row from Turso, so deleting a user blocks the next request and a
revoked admin loses admin access on their next request. The token itself carries
no admin claim; `is_admin` is read from Turso each time. User ids are never
reused, so a deleted user's token cannot resolve to a later user.
Password changes leave existing tokens valid until they expire. There is no
session table and no per-session revocation; rotate `SESSION_SECRET` to
invalidate every token.

The token lifetime is `SESSION_TTL_SECONDS`, default 43200 seconds (12 hours).

The native clients send the token as `Authorization: Bearer <token>`. The web
app sends it in an httpOnly, Secure, SameSite=Lax `ni_session` cookie. The
protected route handlers accept either the bearer header or the cookie, so page
JavaScript never reads the token. The cookie lifetime matches the token
lifetime.

## Error contract

Every failure returns `{ "error": { "code": string, "message": string } }`. No
response or log contains `RESEND_KEY`, `TURSO_TOKEN`, or `SESSION_SECRET`. The
login response does include the non-secret `DOMAIN`.

| Status | Code | When |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed body (including admin bodies), off-domain `from`, or a Resend 4xx that is not auth-related. |
| 400 | `cannot_demote_self` | An admin tried to revoke their own admin access. |
| 400 | `cannot_delete_self` | An admin tried to delete their own account. |
| 401 | `unauthorized` | Missing, invalid, or expired token; deleted user; bad credentials. |
| 403 | `forbidden` | Authenticated but not an admin. |
| 404 | `not_found` | Unknown route or a Resend 404. |
| 404 | `account_not_found` | The account id is not one of the caller's. |
| 404 | `message_not_found` | The message id is not one of the caller's. |
| 404 | `label_not_found` | The label id is not one of the caller's. |
| 404 | `user_not_found` | An admin route named a user id that does not exist. |
| 409 | `username_taken` | Admin create used a username that already exists. |
| 409 | `label_exists` | The caller already has a label with that name. |
| 413 | `payload_too_large` | Request body exceeds 2 MB. |
| 429 | `too_many_attempts` | Too many failed logins for one client address or one username. |
| 429 | `rate_limited` | Resend returned 429. |
| 500 | `config_error` | A required environment variable is missing or invalid. Lists variable names only. |
| 500 | `internal_error` | Any other unexpected failure. |
| 502 | `upstream_error` | Resend returned 401, 403, or 5xx, or an unexpected body. |
| 503 | `upstream_unavailable` | Resend could not be reached. |

A login failure returns the same `401 unauthorized` body whether the username is
unknown or the password is wrong. Failed logins are throttled in two buckets, per
client address and per username (5 failures per 15 minutes each), so rotating
addresses cannot bypass the username limit. The limiter is in-process, so a
serverless platform running several instances throttles per instance. A shared
limiter would need shared server state beyond the Turso stores, so the
in-process limiter is a deliberate tradeoff for the small, trusted user set.

## Environment variables

The server reads these from the environment. Locally they come from the
repository-root `.env`; on Vercel they come from the project environment.

| Variable | Purpose |
| --- | --- |
| `RESEND_KEY` | Full-access Resend key. Starts with `re_`. |
| `DOMAIN` | Mail domain accepted for sending and receiving. |
| `TURSO_URL` | URL of the shared Turso database. |
| `TURSO_TOKEN` | Auth token for Turso. |
| `SESSION_SECRET` | Secret used to sign session tokens. At least 32 characters, and must differ from `TURSO_TOKEN` and `RESEND_KEY`. |
| `SESSION_TTL_SECONDS` | Optional. Session lifetime. Defaults to 43200. |

The server rejects a `SESSION_SECRET` that equals `TURSO_TOKEN` or `RESEND_KEY`
when it reads the environment.

`apps/web/.env.example` lists the names with no values. Do not put real values
in documentation, logs, tests, or tickets.

## Local development

Install once from the repository root and copy the environment example:

```sh
npm install
cp apps/web/.env.example .env   # then fill in real values
```

Run the Next.js app locally. It loads the root `.env` and serves the web app and
the API at `/api` on port 3000:

```sh
npm run dev --workspace @nullinbox/web
```

Check readiness:

```sh
curl http://localhost:3000/api/health
# {"status":"ok","turso":"ok"}
```

The `GET /health` route verifies Turso connectivity with `TURSO_URL` and
`TURSO_TOKEN` and returns no credential material.

### Tests and the local end-to-end check

```sh
npm run typecheck --workspace @nullinbox/web   # tsc --noEmit
npm test --workspace @nullinbox/web            # route, store, and UI tests, offline with fakes
```

The tests replace the user store and Resend with fakes and run the mail store
against in-memory SQLite, so they need no network and no secrets. Their fixture
values are obvious placeholders, not real credentials. The live smoke tests in
the deployment section exercise the real Turso database and the real Resend key.

## Manual user provisioning

The server exposes no registration endpoint. Create users with the provisioning
script, which hashes the password and upserts the row:

```sh
PROVISION_PASSWORD='...' npm run provision-user --workspace @nullinbox/web -- --username alice
```

The password is read from `PROVISION_PASSWORD`, or `--password`, or piped
standard input, in that order. It is never printed. Re-running with the same
username rotates the password hash, which does not invalidate tokens already
issued. Delete a user to revoke access on the next request:

```sh
npm run provision-user --workspace @nullinbox/web -- --username alice --delete
```

### Bootstrapping the first admin

The admin routes require an existing admin, so the first admin comes from the
provisioning script. Create the first account with `--admin`:

```sh
PROVISION_PASSWORD='...' npm run provision-user --workspace @nullinbox/web -- --username alice --admin
```

`--admin` sets `is_admin = 1` on create or upsert; re-provisioning without it
never silently demotes an admin. Change the flag on any existing user without
supplying a password:

```sh
npm run provision-user --workspace @nullinbox/web -- --username alice --promote
npm run provision-user --workspace @nullinbox/web -- --username alice --demote
```

After that, an admin can create and manage the other users through the admin
routes.

## Turso preparation

1. Create the Turso database and note its `libsql://` URL and auth token.
2. The provisioning script creates the `users` table on first run.
   To create it directly, run the schema in [DATA_MODEL.md](DATA_MODEL.md#user-schema).
3. Provision at least one user with the command above. Add `--admin` for the
   first account, so an admin exists to manage the rest.
4. A database created before the admin flag upgrades on the next run: the
   script adds the `is_admin` column idempotently and keeps every existing row.

## Deploy to Vercel

The maintainer performs the deployment; this repository does not deploy.

1. Create a Vercel project and set its **Root Directory** to `apps/web`. Set the
   **Framework Preset** to **Next.js**. The committed `apps/web/vercel.json`
   pins the framework too, so a project that was created for the old Hono
   deployment does not run the Hono builder and fail with `No entrypoint found`.
2. Add the custom domain `mail.nullinbox.fun`. Point its DNS record at Vercel.
   Keep the Resend DKIM, SPF, and MX records on `nullinbox.fun`.
3. Add these environment variables in the project settings, with production
   values and for every environment you use: `RESEND_KEY`, `DOMAIN`,
   `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET`. Add `SESSION_TTL_SECONDS` only
   to override the default. Keep `DOMAIN` on `nullinbox.fun`.
4. Set the API route to the Node.js runtime. It uses `bcryptjs`, Turso, and the
   Resend fetch path.
5. Deploy with the Vercel CLI (`vercel deploy`) or by connecting the Git
   repository. Preview deployments can use separate Turso credentials if you
   want isolation.
6. Confirm the deployment origin is HTTPS. Clients contain only that origin.

### Production smoke tests

Run these against the deployed origin, replacing `<origin>` and the domain
values with the real ones:

```sh
curl <origin>/api/health
# {"status":"ok","turso":"ok"}

curl -sS -X POST <origin>/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"alice","password":"<password>"}'
# {"token":"...","expiresAt":"...","domain":"nullinbox.fun","isAdmin":false}
```

Then, with the returned token, call `POST /api/mail/accounts` to mint an account,
`GET /api/mail/accounts` to list it, `POST /api/mail/sync`, and
`POST /api/mail/send` with that `accountId`. `POST /api/mail/accounts/import`
with an existing minted address on the domain adopts it (idempotent for the same
owner, `409 address_taken` for another). `GET /api/mail/receiving` without a
token must return 401. A `POST /api/mail/send` with a `from` on another domain
must return 400. A second user must not be able to read the first user's account
or message id. The web app must set the `ni_session` cookie on login and
`GET /api/session` must report the signed-in user.

## Boundaries

- Turso stores users and the `mail_*` tables. It stores no sessions.
- Accounts and mail are server-side and user-scoped for every client: desktop,
  Android, and web. Native does not keep mail on the device beyond the one-time
  import of pre-server accounts.
- The receiving proxy is domain-wide; sync stores only messages addressed to the
  caller's accounts. Stored mail is never returned to another user.
- The server holds `RESEND_KEY`, `TURSO_TOKEN`, and `SESSION_SECRET`. None of
  them reaches a client.
- There is no public registration and no embedded client access code. Expiring
  signed sessions authenticate every request.

## Related docs

- [Architecture](ARCHITECTURE.md)
- [Data model](DATA_MODEL.md)
- [Setup](SETUP.md)
