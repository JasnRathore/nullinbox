# nullinbox

nullinbox is a desktop email client, Gmail/Outlook-style, built as a Tauri 2 desktop app. You add multiple accounts and switch between them. Adding an account mints a brand-new working email address on the server's mail domain, for example `jazz-hornet-42@example.com`. Minting is local: a CSPRNG picks the words and the number, and no provisioning call is made. That address can send and receive. All email plumbing runs through an authenticated Hono service, which holds the Resend key and proxies every request.

## Features

- Add accounts. Each account mints a fresh address: a random word-pair plus a number, for example `jazz-hornet-42@example.com`. Minting is local, so no provisioning call is needed.
- Username and password login against the Hono service. Only the signed session token is stored, in the OS credential store; the password is never stored.
- Account switcher sidebar.
- Mail list, newest first. The mail list is the list of messages for the selected account.
- Reading view. Reading opens as a separate view.
- Compose and send.
- Mark read and delete. Deletes are permanent, require confirmation, and apply to accounts as well as messages.
- Multiple accounts.
- Dark and light mode. The theme follows the operating system and can be set to system, light, or dark.
- Incoming mail is fetched by polling the authenticated Hono receiving endpoint (`GET /mail/receiving`, cursor paginated) every 30 seconds from a background Rust task.
- HTML bodies are sanitized. Scripts are stripped, and remote images are blocked by default. Plain text is shown as a fallback.
- Attachment metadata only: filename, content type, disposition, size, and content-id. Raw attachment bytes stay out of the app.

Resend's free plan allows 100 emails per day and 3,000 per month, and both sent and received emails count. It also includes 3 verified domains, 10 requests per second, and 30-day data retention. See https://resend.com/docs/knowledge-base/account-quotas-and-limits for the current limits.

## Authenticated proxy server

The client talks to an authenticated server for all mail. The server is a Hono service in `server/`, hosted on Vercel with a Turso database that stores only users. It logs users in and proxies every Resend request with its own key. See [docs/SERVER.md](docs/SERVER.md) for its routes, configuration, manual user provisioning, and deployment steps.

The server has these properties:

- An administrator creates users manually. The service has no public registration endpoint.
- Desktop and Android clients authenticate with a username and password.
- Hono proxies every Resend request. Clients never receive the Resend API key.
- The mail domain, Resend key, session-signing secret, and Turso credentials exist only in Vercel environment variables.
- Email accounts remain local to each device. The server does not preserve or restore account assignments, and there is no server-side account recovery.
- Messages, read state, and deletion tombstones also remain local to each device, and there is no server-side message recovery.
- Every authenticated user can access domain-wide mail through Hono. Local account filtering limits what the app displays, but does not provide isolation between users.
- Clients contain no embedded access codes. Expiring signed sessions authenticate every request.

See [the server documentation](docs/SERVER.md), [design decisions](docs/DESIGN.md#authenticated-proxy-decisions), the [service architecture](docs/ARCHITECTURE.md#authenticated-service), and the [user schema](docs/DATA_MODEL.md#user-schema).

## Future work

These are out of scope for the current release:

- Reply and forward.
- Search.
- Attachments download.
- Folders.
- Drafts.

## Tech stack

- Tauri 2 desktop shell.
- Rust backend inside the Tauri process.
- React 19 and Vite.
- Tailwind CSS, shadcn/ui components, and coolicons icons. coolicons are loaded through `@iconify/react`, and the shadcn/ui components live under `src/components/ui`.
- SQLite via `rusqlite`.
- Resend API for sending and receiving, called only by the Hono service.

The client talks to the Hono service over HTTPS with an expiring signed session token and holds no Resend key. The server owns the key and the mail domain; the client stores the login domain and the theme locally.

## Quick start

1. An administrator deploys and configures the Hono server once (Resend account, verified domain, receiving MX record, Turso, and at least one user). See [docs/SERVER.md](docs/SERVER.md).
2. Install the nullinbox desktop app for your platform and launch it.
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

In development, the client talks to the production Hono origin by default. Set the `HONO_ORIGIN` environment variable to point at another origin, such as a local or staging server. The client has no Resend key and no domain environment override; the domain comes from login. Keep the server's `.env` out of version control; never commit a secret.

```sh
npm install
rustup default stable
npm run build
npm run tauri dev
```

npm scripts from `package.json`:

- `npm run dev`: Vite frontend only, at http://localhost:1420.
- `npm run tauri dev`: the full desktop app, frontend plus Rust backend.
- `npm run build`: type-check with `tsc` and build the frontend.
- `npm run tauri build`: build the desktop installers.
- `npm run preview`: preview a production frontend build.

### Repository structure

- `src/` contains the React frontend. `src/App.tsx` routes between the login screen and the mail view, and returns to login on a `session_expired` event.
  - `src/components/login-screen.tsx`: the username and password login screen.
  - `src/components/layout/`: the sidebar with accounts and the mail list, and the reading view.
  - `src/components/compose.tsx`: the compose and send dialog, which parks an unsent draft across a session-expiry login.
  - `src/components/ui/`: shadcn/ui components.
  - `src/lib/tauri.ts`: typed wrappers over the Tauri command surface.
  - `src/lib/theme.tsx`: the theme provider for system, light, and dark.
- `src-tauri/src/` contains the Rust backend.
  - `lib.rs`: the Tauri entry point. Restores the stored session, registers commands, and spawns the poll task.
  - `state.rs`: `AppState`, holding the mutex-guarded SQLite connection, config, the HTTP client, the Hono origin, and the session token plus its `SessionStore`.
  - `config.rs`: config load and save (domain and theme), theme validation, and auth status.
  - `db.rs`: SQLite setup and migrations.
  - `accounts.rs`: account CRUD and address minting.
  - `mail.rs`: inbound polling, the foreign-mail filter, list, get, mark read, delete.
  - `send.rs`: compose and send through Hono.
  - `hono.rs`: the thin Hono service client for login, receiving, and send.
  - `session.rs`: the platform session token store (OS keyring on desktop, an app-private file on Android).
  - `resend.rs`: the shared receiving wire types and retry classification.
  - `error.rs`: the `CmdError` wire shape.
  - `poll.rs`: the background 30-second poll loop.
- `server/` contains the authenticated Hono service (Vercel plus Turso). See [docs/SERVER.md](docs/SERVER.md).
- `docs/` contains the architecture, design, data model, setup, and states docs.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): system architecture and Tauri command surface.
- [docs/DESIGN.md](docs/DESIGN.md): product design decisions and the design tree.
- [docs/DATA_MODEL.md](docs/DATA_MODEL.md): SQLite schema and shared TypeScript types.
- [docs/SETUP.md](docs/SETUP.md): one-time setup: server configuration, then client login.
- [docs/SERVER.md](docs/SERVER.md): the authenticated server: routes, configuration, user provisioning, and deployment.
- [docs/STATES.md](docs/STATES.md): state machines for the app lifecycle.
