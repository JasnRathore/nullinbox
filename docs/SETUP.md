# nullinbox setup

nullinbox is a native and web email client that sends and receives mail through an authenticated API. The API holds the Resend key and the mail domain; each client logs in with a username and password. The web app and API run at `https://mail.nullinbox.fun`. The mail domain stays `nullinbox.fun`. See the [server configuration](ARCHITECTURE.md#server-configuration), [SERVER.md](SERVER.md), and [WEB_PLATFORM.md](WEB_PLATFORM.md).

Setup has three parts. An administrator configures the API and DNS once (Resend account, verified domain, receiving MX record, Turso, the `mail` subdomain, and at least one user). The user then opens the web app or installs a native client and logs in. The client has no Resend key and no domain field; login supplies the mail domain.

## 1. Set up the API and DNS

The API is a Next.js app in `apps/web` deployed to Vercel with a Turso user store. The route handlers live under `app/api`, and the shared server modules live under `src/lib/server`. It needs:

- A Resend account and a Full access (`full_access`) API key, so the service can both send mail and read received mail. A Sending access (`sending_access`) key is send-only and fails on the receiving endpoints.
- A domain added to the Resend dashboard with its DKIM and SPF TXT records, so the service can send `from:` any address at that domain.
- A receiving MX record pointing at Resend, so the service can fetch received mail.
- A Turso database and at least one provisioned user.

See [SERVER.md](SERVER.md) for the environment variables, the manual user provisioning command, and the Vercel deployment steps. The deployment origin must be HTTPS; client builds contain only that origin.

Point the `mail.nullinbox.fun` host at Vercel. Keep the Resend DKIM, SPF, and MX records on `nullinbox.fun`. Do not move the MX record to the `mail` subdomain, because minted addresses use the root domain.

### 1a. Verify the domain

Add your domain in the Resend dashboard. Add the DKIM and SPF TXT records Resend gives you. DMARC is recommended but not required.

Verification usually takes about 15 minutes. It can take up to 72 hours. Once the domain is verified, the service can send `from:` any address at that domain. The address does not need to pre-exist.

### 1b. Add the receiving MX record

Add one MX record that points to Resend. Copy the exact host and priority from the Resend dashboard's receiving settings for your region. In most regions the host is `receive.forge.rmta.net`; some regions show a different regional host, so use the value the dashboard shows. The priority is the value the dashboard shows; low values such as 10 are typical. A TTL of 3600 seconds (1 hour) or the provider default is fine.

Any email to any address at the receiving domain is accepted and can be fetched. No API call provisions an address. The paid Inboxes product is unnecessary for this design.

Root-domain caveat: an MX record at the root domain routes all mail for that domain through Resend. That replaces any existing mailbox at the domain.

Escape hatch: put the MX record on a subdomain instead, such as `inbound.domain.com`. The rest of the domain keeps its existing mail routing. nullinbox mints addresses at the domain the service is configured with, so configure the service's `DOMAIN` as that subdomain. When you use a subdomain, verify that subdomain for sending (DKIM and SPF) and point its MX record at Resend too; sending and receiving on the subdomain are configured separately from the parent.

## 2. Log in from a client

Open `https://mail.nullinbox.fun`, or install the nullinbox desktop app for your platform and launch it. On first run the login screen appears. Enter the username and password the administrator provisioned.

The native app posts the credentials to the API over HTTPS, stores the returned session token in the operating system credential store, and saves the returned mail domain in local config. The web app posts to `/api/session`, which sets the token in an httpOnly cookie. Neither client stores the password, and neither client holds a Resend key. A later visit with a stored session starts ready and skips the login screen.

After logging in, add your first account. nullinbox mints the address locally from the login domain, and it can then send and receive.

The native app polls the API every 30 seconds from a background Rust task. The web app polls while its tab is open and the document is visible. Both are well within Resend's limits. If the session expires (an API 401), the session is cleared, the client returns to the login screen, and any unsent compose draft is kept so you can re-authenticate and retry.

For development, the native client's API base defaults to the production service and can be overridden with the `NULLINBOX_API_BASE` environment variable, for example to point at a local server.

## 3. Quotas and limits

The Resend free plan has these limits:

- 100 emails per day and 3,000 per month. Sent and received both count, and multiple To, CC, or BCC recipients in a sent email count as separate emails. The daily window is a UTC calendar day and resets at midnight UTC.
- 3 verified domains.
- 10 requests per second per team.
- 30-day data retention on all plans, which includes email content, metadata, logs, and metrics.

Source: Resend account quotas and limits at https://resend.com/docs/knowledge-base/account-quotas-and-limits (accessed December 2026).

## 4. Security

The Resend key must never be exposed in a browser or desktop JS frontend. In nullinbox it lives only in the server's environment, and the server makes every Resend request. The client holds only a signed session token, in the operating system credential store, and never stores the password. Every authenticated user has domain-wide mail access; local account filtering limits what the app displays but is not a security boundary.

## 5. Troubleshooting

Login fails: the service returns `401 unauthorized` for an unknown username or a wrong password, and `429 too_many_attempts` after too many failures. Check the username and password, and have the administrator confirm the user is provisioned (see [SERVER.md](SERVER.md)).

Session expired: a `401` while a client is running clears the stored session and returns to the login screen. Log in again; an unsent compose draft is kept.

Domain not verified: check that the DKIM and SPF TXT records are present and correct. Verification can take up to 72 hours.

Wrong MX record: the MX record must point to `receive.forge.rmta.net`, or the regional host the dashboard shows, with the priority and TTL the dashboard specifies. Check the MX record for the receiving domain.

Test emails not arriving: the MX route catches mail for any address at the domain, but nullinbox only shows messages addressed to addresses it minted. Send test mail to one of the addresses the app shows, from a different address at your domain (not one you minted in nullinbox). Everything addressed to an unminted address is dropped silently.

Test mail arriving but dropped: the filter lowercases and trims each recipient for comparison but stores the original case, so check that the exact recipient address matches a minted address in the sidebar (the account list, see the account switcher flow in [DESIGN.md](DESIGN.md)). If two accounts share a recipient, the first match in the order Resend returns wins. Everything addressed to an unminted address is dropped silently by design.

Hitting the daily quota: the free plan allows 100 emails per day, and sent and received both count. A burst of test mail can use it up, and Resend returns 429 `daily_quota_exceeded` until the quota resets at midnight UTC.

Server key rejected: a `sending_access` or restricted `RESEND_KEY` fails on the receiving endpoints. Use a Full access key in the server environment. A missing or invalid key surfaces as a server error; check the server logs and the Vercel environment.

Resetting a bad client state: there is no API key in the client to reset. Log out and log back in; the stored domain is kept across the next login.

## API environment

The Next.js app in `apps/web` loads its local configuration from the root `.env`. That environment supplies `RESEND_KEY`, `DOMAIN`, `TURSO_URL`, and `TURSO_TOKEN`. It also needs a separate random `SESSION_SECRET` for signed sessions. Do not reuse `TURSO_TOKEN` as the signing secret. The offline unit tests use fakes and need none of these values. `apps/web/.env.example` lists the names with no values, and [SERVER.md](SERVER.md) covers running and deploying the API.

Keep `.env` out of version control. Documentation, tickets, logs, and client binaries must contain variable names only, never the values. Use the same names in Vercel when deploying the service.

## Related docs

- [Design decisions](DESIGN.md)
- [Server documentation](SERVER.md)
- [Project overview](../README.md)
