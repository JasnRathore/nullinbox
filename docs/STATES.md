# States

These are the states a user experiences in nullinbox. The app begins with first-run setup, then becomes ready. New mail arrives on its own while the app runs. The user can add accounts at any time. Reading and deleting mail happens message by message. The four diagrams below map those flows.

## App lifecycle

```mermaid
stateDiagram-v2
  [*] --> Unconfigured: neither env nor stored config
  Unconfigured --> SetupScreen
  SetupScreen --> Ready: stored config saved
  [*] --> Ready: env override configured
  Ready --> SetupScreen: edit settings (key/domain)
  Ready --> [*]
```

The app is Unconfigured only when neither the environment nor the stored config supplies a key and domain. On a first run with no config the user sees the setup screen, and once setup is saved the app is Ready. A restart with stored config starts Ready directly. Under a `.env` override the app also starts Ready and skips the setup screen, and Settings shows the key and domain as read-only; removing the environment variables makes the stored config effective and editable again.

## Polling loop

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Polling: every 30 seconds
  Idle --> Polling: manual refresh (poll_now)
  Polling --> Idle: successful poll, no new mail
  Polling --> Storing: new mail received
  Storing --> Refreshing: messages saved
  Refreshing --> Idle: mail list refreshed
  Polling --> Retrying: request failed
  Retrying --> Idle: wait, then try again next cycle
  Polling --> NeedsAttention: auth error from the list call (send errors do not affect polling)
  NeedsAttention --> Polling: settings saved
```

The app checks for new mail every 30 seconds in the background. Nothing is visible during a check. When new mail arrives, the mail list refreshes on its own. A manual refresh (`poll_now`) starts a check immediately; it is exposed in the Tauri command surface and runs the same loop as the background task. Polls are single-flight, so a trigger during a running poll is coalesced into it. A transient failure, meaning a network or DNS error, a timeout, or an HTTP 408 or 429 or a Resend 5xx, moves through Retrying and back to Idle, unnoticed by the user. A rejected API key (401 or 403, or a 400/422 whose message names the API key) moves the app to NeedsAttention, which sits under the app-level Ready state, and pauses polling until the key or domain is fixed. Saving settings clears the pause and starts a poll immediately; the auth error clears only after the next successful poll. On the first successful 2xx list cycle the backend clears the auth error and emits `mail-refresh`; the frontend removes its banner only when it receives that event. This holds whether the poll was a timer poll, a manual `poll_now`, or the poll started by `save_config`, and even when it stores no new mail. The frontend clears its banner when it next receives a `mail-refresh`. The mail view subscribes to both events and then calls `poll_now` once on mount, so a startup poll that ran before the webview was listening still surfaces its auth state. Any other 4xx is logged and skipped for that cycle without pausing. A 429 or a 5xx stays in Retrying; only an auth error moves to NeedsAttention.

## Account lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: minted
  Active --> Deleted: delete with confirmation
```

Every account is a brand new email address the app mints, such as `jazz-hornet-42@example.com`. An account is Active from the moment it is minted; there is no separate pending state, and it is backed by one row in the `accounts` table. Sending and receiving still require the domain to be verified and its DNS records to have propagated, so an account created before that starts working as soon as the domain is ready. The user can delete an account permanently after confirming. Deleting an account also removes its messages.

## Message flow

```mermaid
stateDiagram-v2
  [*] --> Unread
  Unread --> Read: message opened
  Unread --> Deleted: delete with confirmation
  Read --> Deleted: delete with confirmation
```

New mail arrives unread in the list. Opening a message marks it read. The user can delete a message permanently after confirming. Read and unread messages can both be deleted.
