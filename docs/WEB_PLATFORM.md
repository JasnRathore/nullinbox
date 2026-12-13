# nullinbox web platform

This document is the plan for adding a browser web app, moving the web and API origin to `mail.nullinbox.fun`, and sharing one UI component library between the web app and the native apps. It records the target architecture, the runtime flows, the package boundaries, the migration order, and the manual deployment step that ends the agent-driven work.

Read it with [ARCHITECTURE.md](./ARCHITECTURE.md), [DESIGN.md](./DESIGN.md), [DATA_MODEL.md](./DATA_MODEL.md), [SERVER.md](./SERVER.md), and [SETUP.md](./SETUP.md).

## Goal

nullinbox currently ships a Tauri desktop app and an Android build. Every mail request goes through an API on Vercel. This change adds a web app at `https://mail.nullinbox.fun` and makes that Next.js app the only deployable that serves both the web UI and the API. Minted addresses and received mail stay on `nullinbox.fun`. The web app and the native apps render the same React components from one local package, so a UI change lands once.

The smallest change that meets the goal:

- Implement the API with Next.js route handlers in `apps/web`.
- Extract the current React UI into a shared package. Keep the native and web apps as thin runtimes that provide data through one interface.
- Move the deployed origin to `mail.nullinbox.fun`. Leave the mail domain alone.
- Give the web app a server-side, per-user mail store while the native app keeps its device-local model.

## Scope

In scope:

- A Next.js app in `apps/web` that serves the web UI and implements the API with route handlers under `app/api`.
- A shared component package `@nullinbox/ui` and a shared contract package `@nullinbox/client`.
- A web client adapter backed by the authenticated mail API.
- Server-side, per-user storage of web accounts, messages, read state, labels, and delete tombstones in Turso.
- An httpOnly cookie session for the web app. Native clients keep bearer tokens.
- Domain and deployment changes for `mail.nullinbox.fun`.
- Documentation updates.

Out of scope for this change:

- Cross-device sync between the native app and the web mail store, and account recovery for native devices.
- Web push notifications and background sync after the tab closes.
- Moving the Rust backend out of the Tauri app.
- Native label support. The native adapter keeps compiling because the label methods are optional.


## Decisions

These continue the numbered decisions in [DESIGN.md](./DESIGN.md). Decision 21 is the last authenticated-proxy decision. The web platform decisions start at 22.

### 22. Web framework: Next.js with the App Router

The deployable web app is Next.js. One Vercel project serves the UI and the API. The API is a set of App Router route handlers under `app/api`, backed by shared server modules under `src/lib/server`.

Why: the API needs server-side secrets and Turso access, and the web UI needs an authenticated client. Next.js gives both in one deployment. Astro would still need a server adapter and a separate API surface for the same result. A separate Hono deployable also forced a second framework preset and a second build on Vercel. Next route handlers remove that second surface.

### 23. Domains: web and API on a subdomain, mail on the root

The web app and API origin is `https://mail.nullinbox.fun`. The native API base is `https://mail.nullinbox.fun/api`. The mail domain stays `nullinbox.fun`, so a minted address is still `jazz-hornet-42@nullinbox.fun`.

Why: web traffic and mail identity have different DNS needs. The web app needs an HTTPS host for Vercel. Mail needs Resend DKIM, SPF, and an MX record on the address domain. Splitting them lets the web host change without touching the MX route.

The `mail` subdomain must not receive the Resend MX record. The MX record stays on `nullinbox.fun` because minted addresses use that domain.

### 24. Shared packages: `@nullinbox/client` and `@nullinbox/ui`

Two local packages live under `packages/` in an npm workspace.

`@nullinbox/client` owns the domain types, the `MailClient` interface, the React context, and the theme provider. It has no Tauri import and no browser store import.

`@nullinbox/ui` owns the shadcn primitives, the app components, the icon re-exports, the class-name helper, and the Tailwind theme CSS. It reads data only through `useMailClient()` and `useTheme()`. It has no `@tauri-apps` import.

Why: a UI fix must land once. The `MailClient` interface is the seam between presentation and runtime. The native app provides an adapter over Tauri `invoke` and `listen`. The web app provides an adapter over `fetch` and the authenticated mail API. The components do not know which one they run on.

### 25. Web storage: browser-local IndexedDB (superseded by 29)

The original web client stored accounts, messages, attachments, read state, and deletion tombstones in IndexedDB, minted addresses locally, and filtered domain-wide received mail in the browser. That matched the native device-local model.

This decision is superseded by [29](#29-web-mail-storage-server-side-per-user-turso). The browser now keeps only the mail domain and theme; mail lives on the server, scoped to the signed-in user.

### 26. Web session: httpOnly cookie bridge

The web app logs in through `POST /api/session`. That route calls the same login handler as `POST /api/auth/login`, sets the signed token in an httpOnly, Secure, SameSite=Lax cookie named `ni_session`, and returns the auth status without the token. The protected route handlers accept either the bearer header or the cookie. Native clients keep sending bearer tokens.

Why: browser JavaScript never needs to read the session token. An httpOnly cookie keeps the token out of reach of page scripts. The native path does not change because the API still accepts a bearer token.

### 27. Web polling: a foreground timer

The web client polls `POST /api/mail/sync` every 30 seconds while a session exists and the document is visible. `pollNow` runs the same cycle on demand. Polls are single-flight. Events are delivered through an in-process emitter. The native app keeps its Rust poll loop.

Why: a browser tab cannot run a durable background task without a service worker and push infrastructure. A foreground timer matches the web app's lifetime. The tradeoff is that mail arrives only while the tab is open. The native app remains the way to get mail while the app is closed.

### 28. Migration order: expand, migrate callers, contract

The work runs in three phases.

1. Expand. Add the workspace, the shared packages, and the Next app beside the existing code.
2. Migrate. Point the desktop UI at the shared packages and the shared `MailClient`. Add the web adapter and the web UI. Point the native API base at the new origin.
3. Contract. Delete the legacy Hono package, its Vercel entry, and the old direct Tauri imports once no caller remains.

Why: the shared package changes touch every component. The sequence keeps each step verifiable and removes the old surface in the same wave as the last caller moves.

### 29. Web mail storage: server-side, per-user Turso

The web app's accounts, messages, attachments, read state, labels, label assignments, and delete tombstones live in Turso tables prefixed `mail_`. Every row is reached through `mail_accounts.user_id`, and every read and write is scoped to the signed-in user. The browser keeps only `domain` and `theme` in IndexedDB.

Web account minting and the foreign-mail filter move to the server. The sync endpoint pulls the domain-wide provider list, matches recipients against the caller's accounts, stores the first match, and drops everything else. The API stores one copy per `(account_id, resend_email_id)`, so two users who own different recipient addresses can each receive the same inbound email without sharing a row.

Why: a browser store made mail vanish with site data and gave the server no ownership boundary. Server-side mail keeps accounts and labels across devices and makes "this is my mail" enforceable in SQL rather than in client-side filtering. The cost is a multi-tenant privacy boundary and a sync path on the server. Native storage is deliberately unchanged in this pass; the `MailClient` seam keeps the UI shared, and the label methods are optional so the native adapter still compiles.

## Target architecture

```mermaid
flowchart LR
  subgraph Native
    Tauri[Tauri shell]
    Rust[Rust backend]
    SQLite[(Local SQLite)]
    NativeUI[React UI from @nullinbox/ui]
    Tauri --> Rust
    Rust --> SQLite
    Tauri --> NativeUI
  end

  subgraph Web
    Browser[Browser]
    NextUI[Next.js UI using @nullinbox/ui]
    WebStore[(IndexedDB: domain, theme)]
    Browser --> NextUI
    NextUI --> WebStore
  end

  subgraph Vercel["Vercel: mail.nullinbox.fun"]
    NextAPI[Next.js route handlers under app/api]
    ServerLib[Shared server modules in src/lib/server]
    NextAPI --> ServerLib
  end

  subgraph Data
    Turso[(Turso: users + web mail)]
    Resend[Resend]
  end

  Rust -->|Bearer token| NextAPI
  NextUI -->|httpOnly cookie| NextAPI
  ServerLib --> Turso
  ServerLib --> Resend
```

The native app talks to the API with a bearer token. The web app talks to the API through its own origin with an httpOnly cookie. Both reach the same route handlers.

## Repository layout

```
nullinbox/
  package.json            workspace root and desktop app
  src/                    desktop Vite entry, Tauri adapter, app shell
  src-tauri/              Rust backend
  packages/
    client/               @nullinbox/client
      src/types.ts        Account, MessageSummary, MessageFull, ...
      src/mail-client.ts  MailClient interface, provider, hook
      src/theme.tsx       ThemeProvider, useTheme
      src/index.ts
    ui/                   @nullinbox/ui
      src/components/ui/  shadcn primitives
      src/components/     login, compose, mail view, reading view, admin
      src/lib/            icons, cn
      src/styles/theme.css
      src/index.ts
  apps/
    web/                  @nullinbox/web
      app/                Next.js App Router pages
      app/api/            one route handler per endpoint
      src/lib/server/     environment, Turso stores, Resend, password, token modules
      src/lib/web-client/ device-settings store and web MailClient
      test/server/        route and unit tests
```

The desktop keeps its Vite entry at the repository root so the Tauri paths, `frontendDist`, and `devUrl` do not change. The workspace root is also the desktop package.

## Shared contract

`@nullinbox/client` defines one interface. Both runtimes implement it.

```ts
export interface MailClient {
  getAuthStatus(): Promise<AuthStatus>;
  login(username: string, password: string): Promise<AuthStatus>;
  logout(): Promise<void>;
  refreshAuthStatus(): Promise<AuthStatus>;
  getSettings(): Promise<Settings>;
  setTheme(theme: Theme): Promise<void>;
  listAccounts(): Promise<Account[]>;
  addAccount(): Promise<Account>;
  deleteAccount(id: number): Promise<void>;
  listMessages(accountId: number): Promise<MessageSummary[]>;
  getMessage(id: number): Promise<MessageFull>;
  markRead(id: number, read: boolean): Promise<void>;
  deleteMessage(id: number): Promise<void>;
  pollNow(): Promise<void>;
  sendEmail(
    accountId: number,
    to: string,
    subject: string,
    html: string,
    text?: string,
  ): Promise<SendReceipt>;
  listLabels?(): Promise<Label[]>;
  createLabel?(name: string, color: LabelColor): Promise<Label>;
  deleteLabel?(id: number): Promise<void>;
  setMessageLabel?(messageId: number, labelId: number, on: boolean): Promise<void>;
  adminListUsers(): Promise<AdminUser[]>;
  adminCreateUser(username: string, password: string, isAdmin: boolean): Promise<AdminUser>;
  adminSetAdmin(id: number, isAdmin: boolean): Promise<AdminUser>;
  adminResetPassword(id: number, password: string): Promise<void>;
  adminDeleteUser(id: number): Promise<void>;
  onMailRefresh(handler: (payload: MailRefreshPayload) => void): () => void;
  onPollAuthError(handler: (payload: PollAuthErrorPayload) => void): () => void;
}
```

A failed call rejects with `CmdError`, which keeps the `{ code, message }` shape the UI already branches on. The interface is the only place the UI learns where data comes from.

The label methods are optional. The web adapter implements them over the label and message-label API routes. The native adapter does not, and the shared UI hides label controls when `listLabels` is absent. `MessageSummary.labelIds` is optional for the same reason; callers read `message.labelIds ?? []`.

The provider order in both apps is `MailClientProvider`, then `ThemeProvider`, then the app shell.

## Runtime flows

### Web login

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web UI
  participant N as Next API route
  participant T as Turso
  U->>W: username and password
  W->>N: POST /api/session
  N->>T: read user, verify hash
  T-->>N: user row
  N-->>W: Set-Cookie ni_session (httpOnly), auth status
  W->>W: store domain in IndexedDB config
  W->>N: GET /api/session
  N->>T: load user from the session
  T-->>N: user row
  N-->>W: authenticated, domain, isAdmin
```

### Web poll

```mermaid
sequenceDiagram
  participant W as Web UI
  participant N as Next API route
  participant R as Resend
  participant T as Turso
  loop every 30 s while visible
    W->>N: POST /api/mail/sync
    N->>R: list received mail pages
    R-->>N: page
    N->>T: match recipients to the caller's accounts, store new messages
    N-->>W: newMessages, accountIds
  end
  W->>W: reload affected lists
  W-->>W: emit mail-refresh
```

The sync endpoint holds the tenant boundary. It only matches recipients against the caller's `mail_accounts`, only stores the first match, and skips ids already stored or tombstoned. A provider id that belongs to another user is never returned.

### Web send

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web UI
  participant N as Next API route
  participant T as Turso
  participant R as Resend
  U->>W: compose and send
  W->>N: POST /api/mail/send with accountId
  N->>T: verify the account belongs to the caller
  T-->>N: account address
  N->>R: send from that address
  R-->>N: receipt id
  N-->>W: receipt id
  W-->>U: sent confirmation
```

### Native request

The native path does not change except for the base URL. Rust appends `/auth/login`, `/mail/receiving`, and `/mail/send` to `https://mail.nullinbox.fun/api` and sends its bearer token.

## Web storage model

Accounts, messages, attachments, read state, labels, label assignments, and delete tombstones live in Turso, in the `mail_*` tables in [DATA_MODEL.md](./DATA_MODEL.md#server-mail-schema). The browser store holds only device settings:

- `config`: `domain` and `theme`.

The server applies the foreign-mail rule at ingest. It lowercases and trims each recipient, matches against the signed-in user's accounts, assigns the message to the first matching account, and drops everything else. The browser never receives another user's messages.

HTML sanitization stays a client rendering responsibility. The web app treats `bodyHtml` as untrusted at the boundary and sanitizes it before rendering with a browser sanitizer. The native app keeps sanitizing in Rust with `ammonia`.

## Domain and deployment changes

| Item | Before | After |
| --- | --- | --- |
| Web and API origin | `https://www.nullinbox.fun` (Hono) | `https://mail.nullinbox.fun` (Next.js) |
| Native API base | `https://www.nullinbox.fun` | `https://mail.nullinbox.fun/api` |
| Native override | `HONO_ORIGIN` | `NULLINBOX_API_BASE` |
| Mail domain (`DOMAIN`) | `nullinbox.fun` | `nullinbox.fun` (unchanged) |
| Vercel root directory | `server` | `apps/web` |
| Vercel framework | Hono | Next.js |
| Session transport, web | not applicable | httpOnly `ni_session` cookie |
| Session transport, native | bearer token | bearer token (unchanged) |

DNS changes, applied by the maintainer:

- Point `mail.nullinbox.fun` at Vercel. Use the record Vercel shows for the project domain.
- Keep the Resend DKIM and SPF TXT records on `nullinbox.fun`.
- Keep the Resend MX record on `nullinbox.fun`.
- Do not move the MX record to the `mail` subdomain. Minted addresses are on the root domain.

Vercel changes, applied by the maintainer:

- Set the project root directory to `apps/web`.
- Add `mail.nullinbox.fun` as the project domain.
- Set `RESEND_KEY`, `DOMAIN`, `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET`, and optional `SESSION_TTL_SECONDS` in the project environment.
- Confirm the deployment uses the Node.js runtime for the API route.

## Migration phases and tickets

The work runs in the order below. Each ticket ends in a verifiable state. The Linear project `nullinbox` holds the tickets and their blocking edges.

Phase 1, expand:

- Workspace, shared client package, and shared UI package. Desktop loads the shared UI.
- Native adapter over the `MailClient` interface.
- Next.js app that implements the API with route handlers under `app/api`.

Phase 2, migrate:

- Web session cookie bridge.
- Web `MailClient`, later backed by server-side mail storage.
- Web UI on the shared components.
- Native API base and override rename.

Phase 3, contract:

- Remove the legacy Hono package, its Vercel entry, and the old direct imports.
- Update repository docs.

Phase 4, deployment and live verification, performed by the maintainer:

- Deploy `apps/web` to Vercel at `mail.nullinbox.fun`.
- Run the live smoke tests for web and native.

The Linear project `nullinbox` holds these tickets and their blocking edges.

| Ticket | Work | Blocked by |
| --- | --- | --- |
| JAS-103 | Extract the shared client and UI packages and load them from the desktop app | None |
| JAS-104 | Move the shared UI onto a `MailClient` seam and add the native adapter | JAS-103 |
| JAS-105 | Scaffold the Next.js web app and mount the Hono API at `/api` | JAS-103 |
| JAS-106 | Point the native client at `mail.nullinbox.fun/api` | JAS-105 |
| JAS-107 | Add the httpOnly web session bridge | JAS-105 |
| JAS-108 | Build the IndexedDB store and the web `MailClient` | JAS-103 |
| JAS-109 | Render the shared mail UI in the Next.js web app | JAS-104, JAS-107, JAS-108 |
| JAS-110 | Remove the legacy Hono Vercel entry and direct imports | JAS-105, JAS-107, JAS-106 |
| JAS-111 | Keep the repository docs aligned with the web platform | None |
| JAS-112 | Deploy the web app to Vercel at `mail.nullinbox.fun` | JAS-109, JAS-110, JAS-111 |
| JAS-113 | Run live web and native verification on `mail.nullinbox.fun` | JAS-112 |

JAS-105 and JAS-110 were completed with a pivot. The API started as a Hono app mounted at `/api`. It is now a set of native Next.js route handlers under `apps/web/app/api`, and the Hono package is gone. The shared server modules live in `apps/web/src/lib/server`.

JAS-108's browser mail store was later replaced by server-side, per-user mail storage (decision 29). IndexedDB now keeps only `domain` and `theme`; accounts, messages, labels, read state, and tombstones live in Turso. The web `MailClient` calls the `/api/mail` routes instead of Resend directly.

## Verification

Each ticket carries its own check. The checks that do not need a deployment:

- `npm install` resolves the workspace packages.
- `npm run build` type-checks and builds the desktop frontend.
- `cargo test` passes in `src-tauri`.
- `npm test --workspace server` passes the route and unit tests.
- `npm run build --workspace @nullinbox/web` passes the Next production build.
- Unit tests cover server mail storage against in-memory SQLite, per-user isolation, sync idempotency, tombstones, label CRUD, scoped sending, address minting, and the web adapter.
- A component smoke test with Testing Library and jsdom covers web login, add account, and the empty mail list against a fake `MailClient`.

The checks that need the new deployment and are the stop point:

- `curl https://mail.nullinbox.fun/api/health` returns `{"status":"ok","turso":"ok"}`.
- Web login sets the cookie and `GET /api/session` reports authenticated.
- Web receives a message addressed to a minted account.
- Web sends a message.
- The native app logs in and polls against `https://mail.nullinbox.fun/api`.
- Resend still accepts mail for `nullinbox.fun` and the MX record is unchanged.

## Risks and tradeoffs

- Web mail now survives clearing site data, but it is a separate store from native mail. Moving a native device's accounts to the server and syncing the two stores is future work.
- Every web mail query crosses the authenticated, user-scoped API; a missing ownership check would leak mail across users. The store filters through `mail_accounts.user_id`, and the route tests cover cross-user reads, deletes, and label writes.
- The server sync matches recipients against one user's accounts at a time. Inbound mail addressed to two users is stored once per user, keyed by `(account_id, resend_email_id)`.
- The web app polls only while the tab is open. The native app remains the background client.
- The API route handlers need the Node.js runtime because they use `bcryptjs`, Turso, and the Resend fetch path.
- Two implementations of the account logic exist, Rust for native and TypeScript for web. The `MailClient` interface keeps the UI shared. A shared word list and minting test keep the two implementations aligned.
- The `mail` subdomain must not take the MX record. A wrong MX change would break receiving on the root domain.
- The native app's stored API base changes. An installed build keeps the old base until it updates. The maintainer should keep the old origin reachable until native builds point at the new base.

## Stop point

The agent-driven work stops before the Vercel deployment and DNS changes. The maintainer updates the deployment settings, adds the `mail.nullinbox.fun` domain, and confirms the environment variables. Live verification resumes after that.