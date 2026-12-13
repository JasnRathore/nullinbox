# States

These are the states a user experiences in nullinbox. The app begins at the login screen, then becomes ready. New mail arrives on its own while the app runs. The user can add accounts at any time. Reading and deleting mail happens message by message. The four diagrams below map those flows.

## App lifecycle

```mermaid
stateDiagram-v2
  [*] --> LoggedOut: no stored session token
  LoggedOut --> Ready: login succeeds, token stored
  [*] --> Ready: stored session restored at startup
  Ready --> LoggedOut: log out
  Ready --> LoggedOut: session_expired event from a poll
  Ready --> [*]
```

The app is LoggedOut unless the session store holds a session token, in which case it starts Ready and skips the login screen. The login screen asks for a username and password. On success the backend stores the returned session token in the session store, saves the mail domain to local config, imports any pre-server on-device accounts into the server store, and the app is Ready. The password is never stored. The user can log out at any time, which deletes the stored token and returns to the login screen; accounts and messages live on the server and are unchanged. A poll that receives an API 401 clears the token and emits `session_expired`, which also returns the app to the login screen, where the user re-authenticates.

## Polling loop

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Polling: every 30 seconds (while authenticated)
  Idle --> Polling: manual refresh (poll_now)
  Polling --> Idle: successful poll, no new mail
  Polling --> Storing: new mail received
  Storing --> Refreshing: messages saved
  Refreshing --> Idle: mail list refreshed
  Polling --> Retrying: transient failure (408, 429, 5xx, or network)
  Retrying --> Idle: wait, then try again next cycle
  Polling --> SessionExpired: API 401
  SessionExpired --> LoggedOut: session_expired event, token cleared
  LoggedOut --> Idle: login succeeds
```

The native app checks for new mail every 30 seconds through the authenticated API, and only while a session token is present. Nothing is visible during a check. When new mail arrives, the mail list refreshes on its own. A manual refresh (`poll_now`) starts a check immediately; it is exposed in the Tauri command surface and runs the same loop as the background task. Polls are single-flight, so a trigger during a running poll is coalesced into it. A transient failure, meaning a network or DNS error, a timeout, or an HTTP 408, 429, or 5xx, moves through Retrying and back to Idle, unnoticed by the user. An API 401 means the session is missing, invalid, or expired: the backend clears the stored token, parks the loop, and emits `poll-auth-error` with code `session_expired`, and the frontend returns to the login screen. Logging in again stores a fresh token and starts a poll immediately. On the first successful 2xx list cycle the backend clears the parked state and emits `mail-refresh`. Any other non-2xx is logged and skipped for that cycle without pausing. A 429 or a 5xx stays in Retrying; only a 401 moves to SessionExpired.

The mail view subscribes to both events and then calls `poll_now` once on mount, so a startup poll that ran before the webview was listening still surfaces its auth state. A manual `poll_now` is allowed while the loop is parked, so a user can retry without logging in again, but it is a no-op when no session token is present.

## Web lifecycle

```mermaid
stateDiagram-v2
  [*] --> LoggedOut: no session cookie
  LoggedOut --> Ready: login succeeds, cookie set
  [*] --> Ready: session cookie restored at load
  Ready --> LoggedOut: log out
  Ready --> LoggedOut: API 401 from a poll
  Ready --> Hidden: tab becomes hidden
  Hidden --> Ready: tab becomes visible, poll on resume
  Ready --> [*]: tab closes or reloads
```

The web app is LoggedOut unless the httpOnly `ni_session` cookie is present. On load it calls `GET /api/session`, which reads the cookie and returns the auth status. A successful login sets the cookie through `POST /api/session`. The web app polls only while the document is visible. A hidden tab stops the timer, and the next visible state starts a poll. Closing the tab ends the client. Accounts, messages, labels, read state, and tombstones live on the server and survive a reload; the browser keeps only the session cookie, the learned domain, and the theme.

The web app uses the same mail states as the native app. A poll that returns an API 401 clears the web session through `DELETE /api/session` and returns to login.

## Account lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: minted
  Active --> Deleted: delete with confirmation
```

Every account is a brand new email address the app mints, such as `jazz-hornet-42@example.com`. An account is Active from the moment it is minted; there is no separate pending state. A native account is backed by one row in the local `accounts` table; a web account is backed by one row in Turso's `mail_accounts` and is owned by the signed-in user. Sending and receiving require an active session, and the server's mail domain must be verified with its DNS records propagated before mail flows. An account created before the server is ready starts working as soon as it is. The user can delete an account permanently after confirming. Deleting an account also removes its messages.

## Message flow

```mermaid
stateDiagram-v2
  [*] --> Unread
  Unread --> Read: message opened
  Unread --> Deleted: delete with confirmation
  Read --> Deleted: delete with confirmation
```

New mail arrives unread in the list. Opening a message marks it read. The user can delete a message permanently after confirming. Read and unread messages can both be deleted.
