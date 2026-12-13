# nullinbox: product design

This document records the design tree for nullinbox. It lists every settled decision and the reasoning behind each one, plus the experience-first principle, the core loop, and the out-of-scope list for v1.

Back to the [project overview](../README.md).

## The experience-first principle

nullinbox ships less and ships better. Every feature must serve the core loop or get out of the way. A feature earns its place by naming the user need it serves. If a feature does not serve the core loop, it is out of scope for v1.

## The core loop

The central workflow is switch account, read mail, send mail. Everything else in the app exists to make that loop fast and reliable.

1. Switch account: the sidebar lists the user's minted addresses. One click selects an account.
2. Read mail: the mail list shows the selected account's mail, newest first. Opening a message marks it read and shows it in the reading view.
3. Send mail: compose opens as a dialog over the reading surface. Sending returns the user to the reading loop.

## The design tree

Each decision is a settled choice. The why is written in plain language.

### 1. Form factor: Tauri 2 desktop app

The app is a Tauri 2 desktop app using the existing scaffold: React 19, Vite, Rust, identifier `com.jasn.nullinbox`, window title "nullinbox".

Why: a desktop app owns its data and its polling loop, so mail arrives without the user opening a browser tab. The scaffold already exists, so no platform choice is needed at the start.

### 2. "Add account creates a new email" means a minted address

Adding an account mints a fresh address on the server's mail domain, for example `jazz-hornet-42@example.com`. The address can both send and receive. Minting is local: two bundled static word lists in `accounts.rs` (about 128 adjectives and 128 nouns) supply one word of each, plus an integer 1..=999, all chosen with the `rand` crate's CSPRNG; the local part is `adjective-noun-number`, and the insert retries up to 5 times on a UNIQUE conflict. If all five attempts still collide, minting fails and the app returns an error so the user can try again. No provisioning API call is needed.

Why: the core promise of nullinbox is that a new identity costs one click. Local minting means the address exists instantly, and it works immediately because Resend accepts mail for any address at a verified domain.

### 3. Backend: all Rust inside the Tauri process

The backend is Rust inside the Tauri process. There is no Node runtime in the client, no second client process, and no public webhook URL. The Rust process owns local SQLite, the API HTTP client, and the signed session token. There is no Resend key in the client: it logs in against the API with a username and password, stores only the returned session token in the operating system credential store, and sends and receives mail through the API. The password is used for the login request and then discarded; it is never stored.

Why: the Resend key belongs on the server, where a distributed binary cannot expose it. The client holds a short-lived session token in the OS credential store instead, and never sees the key or keeps the password.

### 4. Storage: SQLite via rusqlite

All data lives in SQLite through `rusqlite`, inside the Tauri process.

Why: a single local file needs no database server and no network. It matches the desktop form factor and keeps every byte on the user's machine.

### 5. Domain: the server's mail domain

The mail domain is fixed on the server and returned by a successful login. The app trims whitespace, strips one trailing dot, lowercases the domain, and validates it as a DNS name before storing it: at least one dot, each label 1 to 63 characters of letters, digits, or hyphens, no label starting or ending with a hyphen, no empty labels, and a total length of at most 253 characters. Internationalized names must be given in ASCII punycode; non-ASCII input is rejected with an error. The equivalent regular expression, applied after trimming and lowercasing, is `^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`, with a separate total-length check of 253 characters. The domain's DNS records, including the receiving MX record, are configured for the server outside the app; see [SETUP.md](SETUP.md). The caveat: putting Resend's MX record at the root routes all mail for that domain through Resend and replaces any existing mailbox there. Receiving also needs the domain's MX record pointed at Resend, which is separate from verifying the domain for sending.

Why: the server holds the Resend key and the mail domain, so the user supplies only a username and password. Local minting still needs the domain, so login returns it and the app stores it.

### 6. Minted address style: random word-pair plus number

Minted addresses look like `jazz-hornet-42@example.com`. They are human-readable, collision-safe, and never require the user to invent an alias. Minting picks one adjective, one noun, and an integer 1..=999 from two bundled static word lists in `accounts.rs` (about 128 adjectives and 128 nouns) with the `rand` crate's CSPRNG, forming the local part `adjective-noun-number`; the insert retries up to 5 times on a UNIQUE conflict. If all five attempts still collide, minting fails and the app returns an error so the user can try again.

Why: a person has to read and share these addresses. Word pairs are easy to say and type, and the number removes collisions.

### 7. Receiving model: polling every 30 seconds

A background Rust task polls the authenticated API receiving endpoint every 30 seconds. No webhooks, no tunnels, and no direct Resend call from the client.

Why: polling is simple and well within Resend's limits. It needs no public URL and no extra infrastructure to host, and routing it through the API keeps the Resend key on the server.

### 8. v1 scope: core only

v1 ships the account switcher sidebar, mail list, reading view, compose and send, mark read, delete, multiple accounts, and dark plus light mode. Reply/forward, search, attachments download, folders, and drafts are out of scope.

Why: the core loop works with a small surface. A small surface is easier to build, easier to test, and easier to get right.

### 9. Layout: two panes, reading as a separate view

The sidebar holds accounts and the mail list in one column. Reading opens as a separate view. There is no persistent three-pane layout.

Why: a third persistent pane crowds small windows and steals attention. A dedicated reading view keeps the message the focus, and the sidebar stays one click away.

### 10. Foreign mail: dropped silently

The domain's MX route catches mail for any address at the domain, and the API returns received mail for the whole domain. The app only stores and shows messages addressed to addresses it minted. Everything else is dropped silently.

Why: the user should never see mail meant for someone else. Silent drops keep the mail list honest and private without exposing foreign mail.

### 11. Delete semantics: permanent delete with confirmation

Deleting a message or an account is permanent and asks for confirmation. There is no trash folder in v1.

Why: a trash folder adds state and moves the loop further from the user. Permanent delete with a confirm dialog is simple and predictable, and the dialog is the safeguard against mistakes.

### 12. Attachments: metadata only in v1

v1 stores filename, content type, content disposition, size, and content-id. There is no download and no preview. Raw attachment bytes stay out of the app. Downloading or rendering attachment contents is intentionally out of scope for v1; the metadata is enough to show that a message carries a file.

Why: metadata arrives with the email at no extra cost, and it tells the user a message carries a file. Fetching and storing raw bytes adds storage and security surface that v1 does not need.

### 13. HTML rendering: sanitized, remote images blocked

Email HTML is sanitized, scripts are stripped, and remote images are blocked by default. Plain text is the fallback.

Why: email HTML is untrusted input. Sanitizing and blocking remote content protects the user from scripts and from leaks through image requests.

### 14. Theme: follows the OS with a persisted override

The app follows `prefers-color-scheme` by default. The user can override with system, light, or dark, and the choice persists in the `config` table.

Why: matching the OS feels native, and the override gives the user control for low light, projectors, or preference. Persisting it means the choice survives restarts.

### 15. UI stack: React 19, Tailwind, shadcn/ui, coolicons

The UI uses the scaffolded React 19, Tailwind CSS, shadcn/ui components, and coolicons icons.

Why: the stack is already in the scaffold, is consistent, and produces clean components quickly. Reusing it avoids a new dependency debate.

### 16. Login screen instead of setup

On first launch the app shows a login screen that asks for a username and password. The backend posts them to the API, stores the returned session token in the operating system credential store, and saves the returned mail domain in local config. There is no API-key or domain field in the client, and no environment override of them.

Why: the server holds the Resend key and the mail domain. A username and password gets the user to a working mail list without putting a secret in the client.

## Authenticated proxy decisions

The following decisions define the authenticated proxy. The clients and the API in `apps/web` implement all of the decisions below together; decisions 1 through 16 describe the client, and decisions 17 through 21 describe the service boundary.

### 17. Email accounts: local to each device

Email accounts keep the current local lifecycle. Each device mints addresses and stores them in its own SQLite database. Login returns the non-secret mail domain that local minting requires. The API does not store account assignments or restore accounts after a reinstall or device change.

Why: the team requires user authentication but not account persistence. Keeping accounts local avoids a shared account registry and preserves the existing account model.

### 18. Authentication: manually provisioned users and signed sessions

An administrator creates users directly in Turso. The API exposes no public registration endpoint. A user logs in with a username and password. The API verifies the password hash and returns an expiring signed session token. Turso has no session table, so the session is stateless. Logout deletes the token on the client. The API checks that the user still exists on each request, which allows an administrator to revoke access by deleting the user.

Why: the initial user set is small and trusted. Manual provisioning prevents open signup without adding an administrative UI. Signed sessions authenticate requests without requiring a session table or placing a shared secret in a client binary.

### 19. Resend access: an authenticated domain-wide proxy

The API holds the Resend API key and makes every Resend request. Any authenticated user can list received mail for the domain and send from any address on that domain. Clients keep their existing local recipient filter and choose their own local `from` addresses. The API validates that every `from` address belongs to the configured mail domain.

Why: users should need only their username and password. A Resend key in a distributed binary would remain extractable even with a small trusted user group. The native client still has no server-side account assignments, so it filters domain-wide mail locally. For web mail, decision 29 adds account ownership and a per-user store.

### 20. Deployment: Vercel with server-side environment variables

The API runs on Vercel behind its public HTTPS domain. Vercel stores the mail domain, Resend key, session-signing secret, Turso URL, and Turso auth token as server-side environment variables. Client binaries contain only the public API origin and no access codes.

Why: this deployment keeps credentials out of desktop and Android packages. HTTPS hides requests from outside network observers. An embedded code could not hide from a device owner or prove that a request came from a genuine binary, so it would add complexity without dependable security.

### 21. Storage boundary: shared users and local mail state (superseded for web by 29)

Turso stores users and, for the web app, per-user mail. The native client stores accounts, messages, attachments, read state, and deletion tombstones in its local SQLite database. A new native device starts with no local accounts and can fetch only messages that remain within Resend's retention period after accounts are created locally.

Why: native mail stays device-local, while the web app needs accounts and labels that survive clearing site data. Decision 29 defines the web store and its ownership boundary.

## Web platform decisions

Decisions 22 through 29 define the web platform and the shared UI. The full plan, flows, and migration order live in [WEB_PLATFORM.md](./WEB_PLATFORM.md).

### 22. Web framework: Next.js with the App Router

The deployable web app is Next.js. It serves the UI and implements the API with Next.js route handlers under `app/api`. Why: one deployment serves the authenticated UI and the API, and the route handlers share the server modules and tests. Astro would still need a server adapter and a separate API surface.

### 23. Domains: web and API on a subdomain, mail on the root

The web app and API origin is `https://mail.nullinbox.fun`. The mail domain stays `nullinbox.fun`, so minted addresses keep that domain. Why: the web host needs an HTTPS Vercel origin, and mail needs the Resend DKIM, SPF, and MX records on the address domain. Splitting them lets the web host change without touching the MX route.

### 24. Shared packages: `@nullinbox/client` and `@nullinbox/ui`

The UI is one local package. The data contract is another. `@nullinbox/client` owns the domain types, the `MailClient` interface, the React provider, and the theme provider. `@nullinbox/ui` owns the primitives and the app components and reads data only through `useMailClient()`. Why: a UI change lands once, and neither app imports the other's runtime.

### 25. Web storage: browser-local IndexedDB (superseded by 29)

The original web app stored accounts, messages, attachments, read state, and tombstones in IndexedDB and filtered domain-wide mail locally. Decision 29 supersedes it: web mail now lives in Turso, scoped to the signed-in user, and the browser keeps only `domain` and `theme`.

### 26. Web session: httpOnly cookie bridge

The web app logs in through `/api/session`, which sets the signed token in an httpOnly, Secure, SameSite=Lax cookie. A proxy adds the bearer token to API requests. Native clients keep bearer tokens. Why: page scripts never read the token, and the native path does not change.

### 27. Web polling: a foreground timer

The web app polls every 30 seconds while a session exists and the document is visible. Events use an in-process emitter. Why: a browser tab cannot run a durable background task without a service worker and push. The native app remains the background client.

### 28. Migration order: expand, migrate callers, contract

Add the workspace and the Next app beside the old code, move the callers to the shared packages and the Next route handlers, then delete the legacy Hono mount, Vercel entry, and direct imports. Why: the shared package change touches every component, and each phase ends in a check.

### 29. Web mail storage: server-side, per-user Turso

The web app's accounts, messages, attachments, read state, labels, label assignments, and delete tombstones live in Turso tables prefixed `mail_`. Every query is scoped through `mail_accounts.user_id`. The API mints web addresses, applies the server-side recipient filter during sync, and accepts `accountId` on send after verifying ownership. The browser keeps only `domain` and `theme` in IndexedDB.

Why: browser-local mail disappeared with site data and left ownership unenforced. Server-side per-user storage lets accounts and labels survive a browser change and makes the mailbox boundary a SQL condition. Native devices keep local storage in this pass; label methods are optional on `MailClient`, so the native adapter still compiles.

### 30. UI direction: the Notion variant, built from the design canvas

The shared UI renders the Notion variant recorded in `context.md`: light-first neutral grey, token-only theming under `--nm-*`, a 252px sidebar and one content column on desktop, and a first-class mobile layout (large title, account pill, bottom tabs, sheets) chosen with a `(min-width: 768px)` media hook. The shell carries no app name, wordmark, or window chrome; admin and log out live in the sidebar overflow menu and in mobile Settings. Labels stay manual. Search is real: it loads every account's list, filters by the submitted query, and highlights matches.

Why: the person chose this direction and it was designed in full (15 frames, 63 interactions). Keeping the mapping in `context.md` means the UI can be built without reopening the canvas, and the decision is recorded where the other platform choices live.

### 31. Native mail storage: server-backed, shared with web

Desktop and Android now read and write accounts, messages, labels, read state, and delete tombstones through the authenticated `/api/mail` endpoints, the same per-user Turso store the web app uses. The local SQLite database keeps only device config (`domain`, `theme`, admin flag). An account minted on-device before this change is imported into the server store on the next login through `POST /api/mail/accounts/import`, after which the local account rows are cleared; existing local messages are not migrated and are re-synced from the provider.

Why: a device-local account list meant an address minted on the desktop did not exist on Android or the web, and mail could not move between devices. One shared store makes accounts and mail portable and gives every client the same labels, read state, and delete tombstones.

### 32. Mailboxes and local-first reads

Inbox, Starred, Sent, Archive, and Drafts are real. Messages carry `is_starred` and a `mailbox` (`inbox` or `archive`; sent mail is stored with `mailbox = 'sent'`). Starring is cross-cutting and does not move a message. Archiving removes it from the inbox; unarchiving returns it. A send stores a copy in Sent. Drafts are saved per user, autosaved in compose, resumed into compose, and deleted on send. See `docs/DATA_MODEL.md`.

Both clients are local-first on reads. The web client answers `listAccounts`, `listMessages`, `listLabels`, and `listDrafts` from an IndexedDB response cache first and revalidates from the server in the background, emitting a refresh only when the value changed. The native client caches the same responses in a `response_cache` SQLite table and falls back to it on a network failure. Star, archive, and read apply optimistically in the UI; a web write that fails on the network is queued in memory and replayed when the browser reports online. The cache is cleared on login, logout, and session expiry so one account never shows another's mail.

Why: opening a mailbox should paint immediately, survive a dead connection, and feel instant when starring or archiving. A read-through cache with optimistic writes gives that without the conflict and ordering machinery of a durable offline write queue.

## User flows

This section walks the core flows and names the user need each feature serves.

### Login

On first launch the app shows the login screen. The user enters a username and password; the backend stores the returned session token in the OS credential store and the mail domain in local config, and the app becomes ready. A later launch with a stored session starts ready and skips the login screen.

User need: get to a working mail list with the least friction. Decision: 16.

### Account switcher sidebar

The sidebar lists the user's minted addresses. One click switches the mail list to that account. The account menu offers add account and delete account. After deleting the selected account, selection moves to the first remaining account, or to an empty state if none remain; the empty state shows a prompt to add an account.

User need: keep separate mail flows for each minted address without logging in or out. Decision: 8, 9.

### Adding an account mints an address

Add account creates a fresh word-pair address on the server's mail domain, for example `jazz-hornet-42@example.com`. It can send and receive while a session is active, once the domain is verified and its DNS records have propagated.

User need: a new private identity at the cost of one click, with nothing to invent. Decision: 2, 6.

### Mail list

The selected account's messages appear newest first with sender, subject, and read state.

User need: know what arrived and scan it quickly. Decision: 8.

### Reading as a separate view

Opening a message marks it read and shows it in the reading view. The view renders sanitized HTML with remote images blocked, and plain text as fallback.

User need: focused reading of untrusted mail without risk. Decision: 9, 13.

### Compose and send

Compose opens as a dialog. The user picks the sending account, writes a subject and body, and sends through the API. If the session has expired, the draft is kept and the app returns to login so the user can re-authenticate and retry.

User need: send a fresh message from a minted address. Decision: 8, 16.

### Mark read and delete

Messages can be marked read or unread. Deleting a message is permanent and asks for confirmation. Deleting an account is permanent too and removes its messages.

User need: keep the mail list tidy and predictable, with a safeguard against mistakes. Decision: 8, 11.

### Theme

The app follows the OS theme. The override menu offers system, light, and dark, and the choice persists.

User need: comfortable reading in any light, matching the machine or overriding it. Decision: 14.

### Attachments

Messages with attachments show metadata only: filename, content type, content disposition, and size.

User need: know a message carries a file, even though downloading is out of scope. Decision: 12.

### Foreign mail

Mail addressed to anything but the user's minted addresses is dropped silently. The service returns domain-wide mail; only the local account filter decides what is stored and shown.

User need: only ever see mail meant for the user. Decision: 10.

## Out of scope for v1

These are explicitly not in v1. They are future work, not missing features.

- Reply and forward: a reply needs quoting and in-reply-to semantics on top of send. A fresh message covers the core loop, so reply and forward can wait.
- Search: search needs indexing and a query surface. The newest-first mail list covers the v1 reading loop.
- Attachments download: raw bytes are fetched separately with short-lived URLs and add storage and security surface. v1 shows metadata only.
- Folders: folders add hierarchy and move operations. Delete is the only organizational tool v1 needs.
- Drafts: drafts persist half-written mail. Compose and send in one step keeps the loop tight, so drafts can wait.

## Future work

The out-of-scope list above is the future work for the current release. Client behavior traces to decisions 1 through 16. The authenticated service boundary traces to decisions 17 through 21.
