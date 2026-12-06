# nullinbox setup

nullinbox is a desktop email client that sends and receives mail through the Resend API on a domain you own. Setup happens once. You need a Resend account, a verified domain, a receiving MX record, and your API key entered in the app. DNS records are set in the Resend dashboard, outside the app.

This page describes the current local v1. The authenticated proxy version moves the Resend key and mail domain to a Hono service on Vercel. See the [server configuration](ARCHITECTURE.md#server-configuration).

## 1. Create a Resend account and get an API key

Sign up for a Resend account at resend.com. Create an API key from the dashboard. Create the key with the Full access scope (`full_access`) so the app can both send mail and read received mail. A Sending access key (`sending_access`) is send-only. It is rejected when the app lists received mail, and the setup screen shows an error. After setup, verify receive access by sending a test message to a minted address and confirming it appears within 30 seconds; if it does not, the key lacks receive permission or the domain is not verified. Resend API keys start with `re_...`. Keep the key private. The app rejects a key that is empty, contains whitespace, or does not start with `re_` before storing it.

## 2. Verify the domain

Add your domain in the Resend dashboard. Add the DKIM and SPF TXT records Resend gives you. DMARC is recommended but not required.

Verification usually takes about 15 minutes. It can take up to 72 hours. Once the domain is verified, you can send `from:` any address at that domain. The address does not need to pre-exist.

## 3. Add the receiving MX record

Add one MX record that points to Resend. Copy the exact host and priority from the Resend dashboard's receiving settings for your region. In most regions the host is `receive.forge.rmta.net`; some regions show a different regional host, so use the value the dashboard shows. If the dashboard shows a host other than `receive.forge.rmta.net`, use the host it shows. The priority is the value the dashboard shows; low values such as 10 are typical. A TTL of 3600 seconds (1 hour) or the provider default is fine.

Any email to any address at the receiving domain is accepted and can be fetched. No API call provisions an address. The paid Inboxes product is unnecessary for this design.

Root-domain caveat: an MX record at the root domain routes all mail for that domain through Resend. That replaces any existing mailbox at the domain.

Escape hatch: put the MX record on a subdomain instead, such as `inbound.domain.com`. The rest of the domain keeps its existing mail routing. nullinbox mints addresses at the domain you enter in the app, so enter that subdomain as your domain. When you use a subdomain, verify that subdomain for sending (DKIM and SPF) and point its MX record at Resend too; sending and receiving on the subdomain are configured separately from the parent.

## 4. Run the app and enter your API key and domain

On first run, nullinbox shows the setup screen. It asks for the Resend API key and the domain. The app stores both in its config. For development you can skip the screen. Put a `.env` at the project root with `RESEND_KEY=re_...` and `DOMAIN=example.com`. When both variables are present, the Rust process reads them at startup and uses them as an override of the stored config; when they are absent, the app falls back to the values saved on the setup screen. Environment values go through the same trimming, lowercasing, and DNS-name validation as the setup screen. While the override is present the app is treated as configured and skips the setup screen, and Settings shows the values as read-only; saving there does not change the effective values until the environment variables are removed. The app validates the domain as a DNS name when it is saved: it trims whitespace, strips one trailing dot, lowercases the domain, and requires at least one dot, labels of 1 to 63 letters, digits, or hyphens with no leading or trailing hyphen, no empty labels, and a total length of at most 253 characters, and internationalized names must be supplied as ASCII punycode because non-ASCII input is rejected (see [DESIGN.md](DESIGN.md), decision 5).

The app polls Resend every 30 seconds from a background Rust task. That is well within Resend's limits.

## 5. Quotas and limits

The Resend free plan has these limits:

- 100 emails per day and 3,000 per month. Sent and received both count, and multiple To, CC, or BCC recipients in a sent email count as separate emails. The daily window is a UTC calendar day and resets at midnight UTC.
- 3 verified domains.
- 10 requests per second per team.
- 30-day data retention on all plans, which includes email content, metadata, logs, and metrics.

Source: Resend account quotas and limits at https://resend.com/docs/knowledge-base/account-quotas-and-limits (accessed December 2026).

## 6. Security

The API key must never be exposed in a browser or desktop JS frontend. In nullinbox, the key lives only in the Rust process. The frontend never sees it. The Rust backend talks to Resend directly.

## 7. Troubleshooting

Domain not verified: check that the DKIM and SPF TXT records are present and correct. Verification can take up to 72 hours.

Wrong MX record: the MX record must point to `receive.forge.rmta.net`, or the regional host the dashboard shows, with the priority and TTL the dashboard specifies. Check the MX record for the receiving domain.

Test emails not arriving: the MX route catches mail for any address at the domain, but nullinbox only shows messages addressed to addresses it minted. Send test mail to one of the addresses the app shows, from a different address at your domain (not one you minted in nullinbox). Everything addressed to an unminted address is dropped silently.

Test mail arriving but dropped: the filter lowercases and trims each recipient for comparison but stores the original case, so check that the exact recipient address matches a minted address in the sidebar (the account list, see the account switcher flow in [DESIGN.md](DESIGN.md)). If two accounts share a recipient, the first match in Resend's order wins. Everything addressed to an unminted address is dropped silently by design.

Hitting the daily quota: the free plan allows 100 emails per day, and sent and received both count. A burst of test mail can use it up, and Resend returns 429 `daily_quota_exceeded` until the quota resets at midnight UTC.

API key rejected: HTTP 401 means authentication is missing or invalid. HTTP 403 means the request was rejected, for example a missing User-Agent header, insufficient scope, or an unverified domain. A restricted key or an unverified domain parks polling in NeedsAttention. Resend also reports an invalid or missing key on the read path as HTTP 400 with "API key is invalid" or "Missing API key", which parks polling the same way. Re-enter the key on the setup screen, or check the domain. Under an override, update the `.env` values and restart the app.

Restricted or sending-only key: such a key fails when the app reads received mail. Use a Full access key on the setup screen.

Resetting a bad config: reopen the setup screen from Settings and re-enter the API key and domain; the app overwrites the stored values. Under an active `.env` override the fields are read-only, so change the environment variables and restart the app instead.

Other Resend errors: any 4xx response that is not an auth failure is logged and skipped for that cycle without pausing polling. Check the app logs if a specific message never arrives.

## Hono server environment

The Hono server in `server/` loads its local configuration from the root `.env`. That environment supplies `RESEND_KEY`, `DOMAIN`, `TURSO_URL`, and `TURSO_TOKEN`. It also needs a separate random `SESSION_SECRET` for signed sessions. Do not reuse `TURSO_TOKEN` as the signing secret. The offline unit tests use fakes and need none of these values. `server/.env.example` lists the names with no values, and [SERVER.md](SERVER.md) covers running and deploying the server.

```sh
RESEND_KEY=re_...
DOMAIN=example.com
TURSO_URL=libsql://...
TURSO_TOKEN=...
SESSION_SECRET=...
```

Keep `.env` out of version control. Documentation, tickets, logs, and client binaries must contain variable names only, never the values. Use the same names in Vercel when deploying the service.

## Related docs

- [Design decisions](DESIGN.md)
- [Server documentation](SERVER.md)
- [Project overview](../README.md)
