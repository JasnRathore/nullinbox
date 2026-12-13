# nullinbox

nullinbox is a desktop and web email client, Gmail/Outlook-style. The native app is a Tauri 2 desktop app, with an Android build. The web app is a Next.js app at `https://mail.nullinbox.fun`. Both render the same React components from `@nullinbox/ui`. You add multiple accounts and switch between them. Adding an account mints a brand-new working email address on the server's mail domain, for example `jazz-hornet-42@nullinbox.fun`. Minting is local: a CSPRNG picks the words and the number, and no provisioning call is made. That address can send and receive. All email plumbing runs through an authenticated API, which holds the Resend key and proxies every request.

The mail domain stays `nullinbox.fun`. The web app and API live on `mail.nullinbox.fun`. See [docs/WEB_PLATFORM.md](docs/WEB_PLATFORM.md) for the web platform plan and the domain split.

## Features

- Native desktop app and browser web app, both rendering the shared `@nullinbox/ui` components.
- Add accounts. Each account mints a fresh address: a random word-pair plus a number, for example `jazz-hornet-42@nullinbox.fun`. Minting is local, so no provisioning call is needed.
- Username and password login against the API. Only the signed session token is stored, in the OS credential store on native and an httpOnly cookie on web; the password is never stored.
- Account switcher sidebar.
- Mail list, newest first. The mail list is the list of messages for the selected account.
- Reading view. Reading opens as a separate view.
- Compose and send.
- Mark read and delete. Deletes are permanent, require confirmation, and apply to accounts as well as messages.
- Multiple accounts.
- Dark and light mode. The theme follows the operating system and can be set to system, light, or dark.
- Incoming mail is fetched by calling the authenticated sync endpoint (`POST /api/mail/sync`) every 30 seconds from a background Rust task. The server matches recipients against the caller's accounts, stores the first match, and the app lists messages from the server.
- HTML bodies are sanitized. Scripts are stripped, and remote images are blocked by default. Plain text is shown as a fallback.
- Attachment metadata only: filename, content type, disposition, size, and content-id. Raw attachment bytes stay out of the app.

Resend's free plan allows 100 emails per day and 3,000 per month, and both sent and received emails count. It also includes 3 verified domains, 10 requests per second, and 30-day data retention. See https://resend.com/docs/knowledge-base/account-quotas-and-limits for the current limits.

## Authenticated proxy server

Both clients talk to an authenticated API for all mail. The deployable is a Next.js app in `apps/web`, hosted on Vercel at `mail.nullinbox.fun` with a Turso database that stores users and the web app's mail. It serves the web UI and implements the API with Next.js route handlers under `app/api`. It logs users in, scopes web mail to the signed-in user, and proxies every Resend request with its own key. See [docs/SERVER.md](docs/SERVER.md) for its routes, configuration, manual user provisioning, and deployment steps.

The server has these properties:

- An administrator creates users manually. The service has no public registration endpoint.
- Desktop, Android, and web clients authenticate with a username and password.
- The API proxies every Resend request. Clients never receive the Resend API key.
- The mail domain, Resend key, session-signing secret, and Turso credentials exist only in Vercel environment variables.
- Desktop, Android, and web all store accounts, messages, labels, read state, and delete tombstones in Turso through the authenticated API, scoped to the signed-in user. A native account minted on-device before this was added is imported into the server store on the next login.
- Web accounts, messages, labels, read state, and deletion tombstones live in Turso. Every read and write is scoped to the signed-in user; another user's ids behave as not found.
- Every client filters on the server: sync stores only messages addressed to one of the caller's accounts.
- Clients contain no embedded access codes. Expiring signed sessions authenticate every request.

See [the server documentation](docs/SERVER.md), [design decisions](docs/DESIGN.md#authenticated-proxy-decisions), the [service architecture](docs/ARCHITECTURE.md#authenticated-service), and the [user schema](docs/DATA_MODEL.md#user-schema).

## Future work

These are out of scope for the current release:

- Reply and forward.
- Search.
- Attachments download.
- Folders.
- Drafts.
- Syncing native device mail with the server-side web store. (Done: all clients are server-backed.)
- Web background push and notifications while the tab is closed.

## Tech stack

- Tauri 2 desktop shell, with an Android build.
- Rust backend inside the Tauri process.
- React 19, Vite, and Next.js.
- Tailwind CSS, shadcn/ui components, and coolicons icons. coolicons are loaded through `@iconify/react`, and the shadcn/ui components live in the shared package `@nullinbox/ui` under `packages/ui/src/components/ui`.
- Local SQLite via `rusqlite` on native for device config only; Turso for accounts, mail, and labels on every client; IndexedDB for the web device settings (`domain`, `theme`).
- Resend API for sending and receiving, called only by the API.

The clients talk to the API over HTTPS and hold no Resend key. The native app sends an expiring signed bearer token and stores it in the platform session store. The web app sends an httpOnly session cookie. The API owns the Resend key and the mail domain; each client stores the login domain and the theme locally.

## Quick start

1. An administrator deploys and configures the API once (Resend account, verified domain, receiving MX record, Turso, and at least one user). See [docs/SERVER.md](docs/SERVER.md).
2. Install the nullinbox desktop app for your platform and launch it, or open the web app at `https://mail.nullinbox.fun`.
3. On first run, the login screen appears. Enter the username and password the administrator provisioned.
4. Add your first account. nullinbox mints an address from the login domain, which can then send and receive.

See [docs/SETUP.md](docs/SETUP.md) for the full one-time setup: server configuration, domain verification, DNS records, login, quotas, and common pitfalls.

## Development

Prerequisites:

- Node.js 20.19 or later (22.12 or later recommended).
- Rust stable, installed with [rustup](https://rustup.rs).
- The Tauri OS prerequisites for your platform: WebView2 on Windows, WebKitGTK on Linux, and the Xcode Command Line Tools on macOS. See the [Tauri prerequisites guide](https://tauri.app/start/prerequisites/).
- Tauri 2 needs the current stable Rust. Run `rustup update` and `rustup default stable` before `npm run tauri dev`.
- The Tauri CLI ships in the project devDependencies (`@tauri-apps/cli`), so `npm install` provides it. A global install with `cargo install tauri-cli --version "^2"` is optional.

### First build

In development, the native client talks to the production API base by default. Set the `NULLINBOX_API_BASE` environment variable to point at another base, such as a local or staging server. The native client has no Resend key and no domain environment override; the domain comes from login. The web app reads the API on its own origin and needs the API environment variables from the root `.env` (the example is `apps/web/.env.example`). Keep `.env` out of version control; never commit a secret.

```sh
npm install
rustup default stable
npm run build
npm run tauri dev
```

npm scripts from the workspace root `package.json`:

- `npm run dev`: Vite frontend only, at http://localhost:1420.
- `npm run tauri dev`: the full desktop app, frontend plus Rust backend.
- `npm run build`: type-check with `tsc` and build the desktop frontend.
- `npm run tauri build`: build the desktop installers.
- `npm run preview`: preview a production frontend build.
- `npm run dev --workspace @nullinbox/web`: the Next.js web app, at http://localhost:3000.
- `npm run build --workspace @nullinbox/web`: the Next.js production build.

### Repository structure

- `src/` contains the desktop React frontend. `src/App.tsx` routes between the login screen and the mail view, and returns to login on a `session_expired` event.
  - `src/lib/tauri.ts`: typed wrappers over the Tauri command surface.
  - `src/lib/native-client.ts`: the `MailClient` adapter over `tauri.ts` and the Tauri event bus.
- `packages/client/` contains `@nullinbox/client`: the domain types, the `MailClient` interface, its React provider and hook, and the theme provider.
- `packages/ui/` contains `@nullinbox/ui`: the shadcn/ui primitives, the app components, the icons, and the Tailwind theme CSS. Both the desktop and web apps render these components.
- `apps/web/` contains `@nullinbox/web`: the Next.js web app. `app/api/` holds one route handler per endpoint. `src/lib/server/` holds the environment, user and mail Turso stores, Resend, password, and token modules. `src/lib/web-client/` holds the device-settings store and the web `MailClient`.
- `src-tauri/src/` contains the Rust backend.
  - `lib.rs`: the Tauri entry point. Restores the stored session, registers commands, and spawns the poll task.
  - `state.rs`: `AppState`, holding the mutex-guarded SQLite connection, config, the HTTP client, the API base, and the session token plus its `SessionStore`.
  - `config.rs`: config load and save (domain and theme), theme validation, and auth status.
  - `db.rs`: SQLite setup and migrations.
  - `accounts.rs`: account CRUD and address minting.
  - `mail.rs`: inbound polling, the foreign-mail filter, list, get, mark read, delete.
  - `send.rs`: compose and send through the API.
  - `api.rs`: the thin API client for login, receiving, and send.
  - `session.rs`: the platform session token store (OS keyring on desktop, an app-private file on Android).
  - `resend.rs`: the shared receiving wire types and retry classification.
  - `error.rs`: the `CmdError` wire shape.
  - `poll.rs`: the background 30-second poll loop.
- `docs/` contains the architecture, design, data model, setup, states, and web platform docs.

## Docs

- [docs/WEB_PLATFORM.md](docs/WEB_PLATFORM.md): the web platform plan, the domain split, the shared packages, and the migration order.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): system architecture and Tauri command surface.
- [docs/DESIGN.md](docs/DESIGN.md): product design decisions and the design tree.
- [docs/DATA_MODEL.md](docs/DATA_MODEL.md): native SQLite schema, the server-side web mail schema, and shared TypeScript types.
- [docs/SETUP.md](docs/SETUP.md): one-time setup: server configuration, DNS, then client login.
- [docs/SERVER.md](docs/SERVER.md): the authenticated API: routes, configuration, user provisioning, and deployment.
- [docs/STATES.md](docs/STATES.md): state machines for the app lifecycle.
