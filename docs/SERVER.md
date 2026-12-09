# nullinbox server

The nullinbox server is an authenticated Hono service. It logs users in, then
proxies Resend requests for them. It is built to run on Vercel, stores users in
Turso, and holds the Resend key so no client needs it. See the [service
architecture](ARCHITECTURE.md#authenticated-service) and the [design
decisions](DESIGN.md#authenticated-proxy-decisions) for why it is shaped
this way.

The service lives in `server/` at the repository root. It is a separate Node
project with its own `package.json`, so it does not add dependencies to the
desktop app.

## What it owns

- It authenticates users against hashed passwords stored in Turso.
- It signs a stateless session token and verifies it on every request.
- It exposes a small admin API for managing users. Admin status is read from
  Turso on every request, never trusted from the token alone.
- It proxies receiving and sending to Resend with its own key.
- Turso stores users only. There is no account registry, no message store, and
  no session table.

Email accounts and messages stay on each device. Every authenticated user has
domain-wide mail access; local account filtering is not a security boundary.

## Routes

| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Reports readiness. Verifies Turso connectivity. |
| `POST` | `/auth/login` | none | Verifies a username and password, returns a signed session token, expiry, the mail domain, and the caller's admin flag. |
| `GET` | `/auth/me` | bearer | Returns the caller's `id`, `username`, and `isAdmin`. |
| `GET` | `/mail/receiving` | bearer | Proxies one cursor-paginated page of received mail. Query: `limit` (values above 100 clamp to 100; invalid values default to 100) and `after`. |
| `GET` | `/mail/receiving/:id` | bearer | Proxies one received message. |
| `POST` | `/mail/send` | bearer | Validates and sends a message. Body: `from`, `to`, `subject`, `html`, optional `text`. |
| `GET` | `/admin/users` | bearer + admin | Lists users as `{ users: [{ id, username, isAdmin, createdAt }] }`. Never returns a password hash. |
| `POST` | `/admin/users` | bearer + admin | Creates a user. Body: `username`, `password`, optional `isAdmin`. Returns 201 with the new user. |
| `PATCH` | `/admin/users/:id` | bearer + admin | Grants or revokes admin. Body: `isAdmin` (boolean). Returns the updated user. |
| `POST` | `/admin/users/:id/password` | bearer + admin | Resets a user's password. Body: `password`. Returns 204. |
| `DELETE` | `/admin/users/:id` | bearer + admin | Deletes a user. Returns 204. |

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

`POST /mail/send` returns the Resend receipt `{ "id": "<resend id>" }`. The
`from` address must parse as an email and its domain must equal `DOMAIN`; any
`from` on that domain is accepted. Off-domain senders and malformed bodies are
rejected before Resend is called. Request bodies are capped at 2 MB, and the
`html` and `text` fields at 1,000,000 characters each.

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
| 404 | `user_not_found` | An admin route named a user id that does not exist. |
| 409 | `username_taken` | Admin create used a username that already exists. |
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
limiter would need server state outside the users-only Turso boundary, so the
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

`server/.env.example` lists the names with no values. Do not put real values in
documentation, logs, tests, or tickets.

## Local development

Install once and copy the environment example to the repository root:

```sh
cd server
npm install
cp .env.example ../.env   # then fill in real values
```

Run the server locally. It loads the root `.env` and listens on `PORT` (default
8787):

```sh
npm run dev      # watch mode
npm start        # one-shot
```

Check readiness:

```sh
curl http://localhost:8787/health
# {"status":"ok","turso":"ok"}
```

The `GET /health` route verifies Turso connectivity with `TURSO_URL` and
`TURSO_TOKEN` and returns no credential material.

### Tests and the local end-to-end check

```sh
npm run typecheck   # tsc --noEmit
npm test            # unit and route tests, offline with fakes
npm run e2e         # boots the real server against real Turso and Resend
```

The unit tests replace Turso and Resend with fakes, so they need no network and
no secrets. Their fixture values are obvious placeholders, not real
credentials. The end-to-end check provisions a throwaway user in the real Turso
database, boots the real server, and drives login, receiving, and sending over
HTTP with the real Resend key. It prints check names and outcomes only, never an
environment value. It sends one real email, which counts against the Resend
quota. Set `E2E_TO` to redirect that send; it defaults to an address on `DOMAIN`.

## Manual user provisioning

The server exposes no registration endpoint. Create users with the provisioning
script, which hashes the password and upserts the row:

```sh
cd server
PROVISION_PASSWORD='...' npm run provision-user -- --username alice
```

The password is read from `PROVISION_PASSWORD`, or `--password`, or piped
standard input, in that order. It is never printed. Re-running with the same
username rotates the password hash, which does not invalidate tokens already
issued. Delete a user to revoke access on the next request:

```sh
npm run provision-user -- --username alice --delete
```

### Bootstrapping the first admin

The admin routes require an existing admin, so the first admin comes from the
provisioning script. Create the first account with `--admin`:

```sh
PROVISION_PASSWORD='...' npm run provision-user -- --username alice --admin
```

`--admin` sets `is_admin = 1` on create or upsert; re-provisioning without it
never silently demotes an admin. Change the flag on any existing user without
supplying a password:

```sh
npm run provision-user -- --username alice --promote
npm run provision-user -- --username alice --demote
```

After that, an admin can create and manage the other users through the admin
routes.

## Turso preparation

1. Create the Turso database and note its `libsql://` URL and auth token.
2. The script and the end-to-end check create the `users` table on first run.
   To create it directly, run the schema in [DATA_MODEL.md](DATA_MODEL.md#user-schema).
3. Provision at least one user with the command above. Add `--admin` for the
   first account, so an admin exists to manage the rest.
4. A database created before the admin flag upgrades on the next run: the
   script adds the `is_admin` column idempotently and keeps every existing row.

## Deploy to Vercel

The maintainer performs the deployment; this repository does not deploy.

1. Create a Vercel project and set its **Root Directory** to `server`. Vercel
   detects the Hono framework and uses `src/index.ts` as the entry.
2. Add these environment variables in the project settings, with production
   values and for every environment you use: `RESEND_KEY`, `DOMAIN`,
   `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET`. Add `SESSION_TTL_SECONDS` only
   to override the default.
3. Deploy with the Vercel CLI (`vercel deploy`) or by connecting the Git
   repository. Preview deployments can use separate Turso credentials if you
   want isolation.
4. Confirm the deployment origin is HTTPS. Clients contain only that origin.

### Production smoke tests

Run these against the deployed origin, replacing `<origin>`:

```sh
curl <origin>/health
# {"status":"ok","turso":"ok"}

curl -sS -X POST <origin>/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"alice","password":"<password>"}'
# {"token":"...","expiresAt":"...","domain":"...","isAdmin":false}
```

Then, with the returned token, call `GET /mail/receiving` and `POST /mail/send`.
`GET /mail/receiving` without a token must return 401. A `POST /mail/send` with a
`from` on another domain must return 400.

## Boundaries

- Turso stores users only. No account assignments, no messages, no sessions.
- Accounts and messages are device-local and are not restored by the server.
- Every authenticated user has domain-wide mail access. This is an explicit
  trusted-user boundary.
- The server holds `RESEND_KEY`, `TURSO_TOKEN`, and `SESSION_SECRET`. None of
  them reaches a client.
- There is no public registration and no embedded client access code. Expiring
  signed sessions authenticate every request.

## Related docs

- [Architecture](ARCHITECTURE.md)
- [Data model](DATA_MODEL.md)
- [Setup](SETUP.md)
