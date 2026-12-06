# nullinbox

nullinbox is a desktop email client, Gmail/Outlook-style, built as a Tauri 2 desktop app. You add multiple accounts and switch between them. Adding an account mints a brand-new working email address on a domain you own, for example `jazz-hornet-42@example.com`. Minting is local: a CSPRNG picks the words and the number, and no provisioning call is made. That address can send and receive. All email plumbing runs through the Resend API.

## Features

- Add accounts. Each account mints a fresh address: a random word-pair plus a number, for example `jazz-hornet-42@example.com`. Minting is local, so no provisioning call is needed.
- Account switcher sidebar.
- Mail list, newest first. The mail list is the list of messages for the selected account.
- Reading view. Reading opens as a separate view.
- Compose and send.
- Mark read and delete. Deletes are permanent, require confirmation, and apply to accounts as well as messages.
- Multiple accounts.
- Dark and light mode. The theme follows the operating system and can be set to system, light, or dark.
- Incoming mail is fetched by polling the Resend receiving API (`GET /emails/receiving`, cursor paginated) every 30 seconds from a background Rust task.
- HTML bodies are sanitized. Scripts are stripped, and remote images are blocked by default. Plain text is shown as a fallback.
- Attachment metadata only: filename, content type, disposition, size, and content-id. Raw attachment bytes stay out of the app.

Resend's free plan allows 100 emails per day and 3,000 per month, and both sent and received emails count. It also includes 3 verified domains, 10 requests per second, and 30-day data retention. See https://resend.com/docs/knowledge-base/account-quotas-and-limits for the current limits.

## Future work

These are out of scope for v1:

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
- Resend API for sending and receiving.

The frontend collects the Resend API key once in the setup UI and hands it to Rust; Rust retains and uses it, and the frontend never reads it back or stores it.

## Quick start

1. Install the nullinbox desktop app for your platform.
2. Launch it. On first run, the setup screen appears.
3. Enter your Resend API key and the domain you own.
4. Set the DNS records in the Resend dashboard. The MX record routes all mail for the domain through Resend.
5. After the DNS records have propagated, add your first account. nullinbox mints the address, which can then send and receive.

See [docs/SETUP.md](docs/SETUP.md) for the full one-time setup: Resend account, domain verification, DNS records, quotas, and common pitfalls.

## Development

Prerequisites:

- Node.js 20.19 or later (22.12 or later recommended).
- Rust stable, installed with [rustup](https://rustup.rs).
- The Tauri OS prerequisites for your platform: WebView2 on Windows, WebKitGTK on Linux, and the Xcode Command Line Tools on macOS. See the [Tauri prerequisites guide](https://tauri.app/start/prerequisites/).
- Tauri 2 needs the current stable Rust. Run `rustup update` and `rustup default stable` before `npm run tauri dev`.
- The Tauri CLI ships in the project devDependencies (`@tauri-apps/cli`), so `npm install` provides it. A global install with `cargo install tauri-cli --version "^2"` is optional.

### First build

In development, the Rust process loads a local `.env` at startup (through the `dotenvy` crate, called from `lib.rs`) and reads `RESEND_KEY` and `DOMAIN` from the environment, using them as an override so you can run without the onboarding step. The override is honored in any build when both variables are present, but a packaged production build ships no `.env`, so production uses the onboarding screen and the stored config. Keep `.env` out of version control; never commit the key.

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

- `src/` contains the React frontend. `src/App.tsx` routes between the setup screen and the mail view.
  - `src/components/setup-screen.tsx`: the first-run setup screen for API key and domain.
  - `src/components/layout/`: the sidebar with accounts and the mail list, and the reading view.
  - `src/components/compose.tsx`: the compose and send dialog.
  - `src/components/account-*.tsx`: the add-account flow and the account menu.
  - `src/components/ui/`: shadcn/ui components.
  - `src/lib/tauri.ts`: typed wrappers over the Tauri command surface.
  - `src/lib/theme.tsx`: the theme provider for system, light, and dark.
- `src-tauri/src/` contains the Rust backend.
  - `lib.rs`: the Tauri entry point. Registers commands and spawns the poll task.
  - `state.rs`: `AppState`, holding the mutex-guarded SQLite connection, the Resend client, and config.
  - `config.rs`: config load and save, first-run detection.
  - `db.rs`: SQLite setup and migrations.
  - `accounts.rs`: account CRUD and address minting.
  - `mail.rs`: inbound polling, list, get, mark read, delete.
  - `send.rs`: compose and send via Resend.
  - `poll.rs`: the background 30-second poll loop.
  - `resend.rs`: the thin Resend API client.
- `docs/` contains the architecture, design, data model, setup, and states docs.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): system architecture and Tauri command surface.
- [docs/DESIGN.md](docs/DESIGN.md): product design decisions and the design tree.
- [docs/DATA_MODEL.md](docs/DATA_MODEL.md): SQLite schema and shared TypeScript types.
- [docs/SETUP.md](docs/SETUP.md): one-time Resend setup.
- [docs/STATES.md](docs/STATES.md): state machines for the app lifecycle.
