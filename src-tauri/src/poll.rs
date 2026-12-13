//! The background poll loop and its events. Owns the loop; it only talks to
//! `mail.rs`. See docs/ARCHITECTURE.md, "Polling loop" and "Events", and
//! docs/STATES.md, "Polling loop".

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::mail;
use crate::state::AppState;

/// How often the timer polls. See docs/ARCHITECTURE.md, "Polling loop".
const POLL_INTERVAL: Duration = Duration::from_secs(30);

/// The `mail-refresh` payload. `accountId` is the single account that changed
/// when exactly one changed, else `null`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MailRefresh {
    account_id: Option<i64>,
    new_messages: usize,
}

/// The `poll-auth-error` payload.
#[derive(Debug, Clone, Serialize)]
struct AuthErrorEvent {
    code: &'static str,
    message: String,
}

/// The code emitted when the API rejects the session with a 401. The
/// frontend returns to the login screen on this code.
const SESSION_EXPIRED: &str = "session_expired";

/// The result of one poll cycle. See docs/STATES.md, "Polling loop".
#[derive(Debug)]
enum PollOutcome {
    /// A 2xx list cycle. Clears the auth error and refreshes the mail list.
    Ok(mail::PollSummary),
    /// The session is missing, invalid, or expired: park in NeedsAttention,
    /// clear the stored token, and emit `poll-auth-error`.
    Auth { message: String },
    /// A transient failure: log and retry on the next cycle.
    Transient { message: String },
    /// Any other failure: log and skip this cycle without pausing.
    Skipped { message: String },
}

/// Run one cycle: ask the server to sync, then apply the NeedsAttention policy.
/// A successful cycle clears the pause. Split from the event emission so it is
/// testable without a Tauri handle.
async fn poll_once(state: &AppState) -> PollOutcome {
    // Without a session there is nothing to sync; do not treat it as an expired
    // session.
    if !state.is_authenticated() {
        return PollOutcome::Skipped {
            message: "no session token; not authenticated".to_string(),
        };
    }

    match crate::remote::sync(state).await {
        Ok(result) => {
            state.resume_polling();
            PollOutcome::Ok(mail::PollSummary {
                new_messages: result.new_messages,
                changed_accounts: result.account_ids.into_iter().collect(),
            })
        }
        Err(error) => match error.code.as_str() {
            "unauthorized" => {
                state.pause_polling();
                // The session is unusable; drop the stored token so a restart
                // does not restore a dead session.
                if let Err(clear) = state.clear_session() {
                    eprintln!(
                        "nullinbox: clear session after auth failure failed: {}",
                        clear.message
                    );
                }
                PollOutcome::Auth {
                    message: error.message,
                }
            }
            "network_error" | "server_error" | "rate_limited" => PollOutcome::Transient {
                message: error.message,
            },
            _ => PollOutcome::Skipped {
                message: error.message,
            },
        },
    }
}

/// Run a cycle and emit its events. Releases the single-flight flag first, so a
/// trigger during the run is coalesced rather than queued.
async fn run_poll(app: AppHandle) {
    let outcome = {
        let state = app.state::<AppState>();
        poll_once(state.inner()).await
    };
    app.state::<AppState>().end_poll();

    match outcome {
        PollOutcome::Ok(summary) => {
            let account_id = if summary.changed_accounts.len() == 1 {
                summary.changed_accounts.iter().next().copied()
            } else {
                None
            };
            let payload = MailRefresh {
                account_id,
                new_messages: summary.new_messages,
            };
            if let Err(error) = app.emit("mail-refresh", payload) {
                eprintln!("nullinbox: emit mail-refresh failed: {error}");
            }
        }
        PollOutcome::Auth { message } => {
            let payload = AuthErrorEvent {
                code: SESSION_EXPIRED,
                message,
            };
            if let Err(error) = app.emit("poll-auth-error", payload) {
                eprintln!("nullinbox: emit poll-auth-error failed: {error}");
            }
        }
        PollOutcome::Transient { message } => {
            eprintln!("nullinbox: poll transient failure, will retry: {message}");
        }
        PollOutcome::Skipped { message } => {
            eprintln!("nullinbox: poll skipped this cycle: {message}");
        }
    }
}

/// Spawn the 30-second timer loop. Called once from `lib.rs` setup. The timer
/// skips a cycle while parked in NeedsAttention. See docs/STATES.md.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        if should_poll(&app) {
            tauri::async_runtime::block_on(run_poll(app.clone()));
        }
        std::thread::sleep(POLL_INTERVAL);
    });
}

/// Whether the timer may start a cycle now: authenticated, not parked, and no
/// poll already in flight.
fn should_poll(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    state.is_authenticated() && !state.is_paused() && state.try_begin_poll()
}

/// `poll_now`: run the same loop on demand, single-flight with the timer.
/// Returns immediately; the in-flight poll emits `mail-refresh` when it
/// finishes. An explicit refresh is allowed while parked, so the user can retry
/// without logging in again.
pub fn poll_now(state: &AppState, app: &AppHandle) {
    if !state.is_authenticated() {
        return;
    }
    if state.try_begin_poll() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { run_poll(app).await });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, Theme};
    use crate::testing::{MockServer, Route};

    fn temp_db(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("nullinbox-poll-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    fn state_with(base_url: &str, name: &str) -> AppState {
        let conn = crate::db::open(&temp_db(name)).unwrap();
        let config = Config {
            stored_domain: Some("example.com".into()),
            theme: Theme::System,
            is_admin: false,
        };
        let state = AppState::with_api_base(conn, config, base_url.to_string());
        state.set_session("test-session".to_string()).unwrap();
        state
    }

    const EMPTY_PAGE: &str = r#"{"object":"list","has_more":false,"data":[]}"#;

    #[tokio::test]
    async fn a_401_expires_the_session_and_parks_in_needs_attention() {
        let server = MockServer::routed(vec![Route::json(
            "",
            401,
            r#"{"error":{"code":"unauthorized","message":"session expired"}}"#,
        )]);
        let state = state_with(server.base_url(), "401");
        assert!(state.is_authenticated());

        let outcome = poll_once(&state).await;

        match outcome {
            PollOutcome::Auth { message } => {
                assert_eq!(message, "session expired");
                assert_eq!(SESSION_EXPIRED, "session_expired");
            }
            other => panic!("expected auth, got {other:?}"),
        }
        assert!(state.is_paused(), "a 401 parks in NeedsAttention");
        assert!(
            !state.is_authenticated(),
            "the dead session token is cleared"
        );
        assert_eq!(state.token(), None);
    }

    #[tokio::test]
    async fn a_403_is_skipped_without_pausing() {
        // The API only signals an expired session with a 401; a 403 is not treated
        // as an auth failure by the receiving path.
        let server = MockServer::routed(vec![Route::json(
            "",
            403,
            r#"{"error":{"code":"internal_error","message":"Forbidden"}}"#,
        )]);
        let state = state_with(server.base_url(), "403");

        let outcome = poll_once(&state).await;

        assert!(matches!(outcome, PollOutcome::Skipped { .. }), "got {outcome:?}");
        assert!(!state.is_paused());
        assert!(state.is_authenticated(), "a 403 does not clear the session");
    }

    #[tokio::test]
    async fn absent_session_is_skipped_without_polling() {
        let server = MockServer::routed(vec![Route::json("", 200, EMPTY_PAGE)]);
        let state = state_with(server.base_url(), "no-session");
        state.clear_session().unwrap();

        let outcome = poll_once(&state).await;

        assert!(matches!(outcome, PollOutcome::Skipped { .. }), "got {outcome:?}");
        assert_eq!(server.requests(), 0, "no request without a session");
    }

    #[tokio::test]
    async fn transient_statuses_do_not_pause() {
        for status in [408u16, 429, 500, 503] {
            let server = MockServer::routed(vec![Route::json(
                "",
                status,
                r#"{"error":{"code":"x","message":"x"}}"#,
            )]);
            let state = state_with(server.base_url(), &format!("transient-{status}"));

            let outcome = poll_once(&state).await;

            assert!(
                matches!(outcome, PollOutcome::Transient { .. }),
                "HTTP {status} must be transient, got {outcome:?}"
            );
            assert!(!state.is_paused(), "HTTP {status} must not pause");
            assert!(state.is_authenticated(), "HTTP {status} must not clear the session");
        }
    }

    #[tokio::test]
    async fn success_clears_the_needs_attention_pause() {
        let server = MockServer::routed(vec![Route::json("", 200, EMPTY_PAGE)]);
        let state = state_with(server.base_url(), "resume");
        state.pause_polling();

        let outcome = poll_once(&state).await;

        assert!(matches!(outcome, PollOutcome::Ok(_)));
        assert!(!state.is_paused(), "a successful cycle clears the pause");
    }

    #[tokio::test]
    async fn other_4xx_is_skipped_without_pausing() {
        let server = MockServer::routed(vec![Route::json(
            "",
            404,
            r#"{"error":{"code":"not_found","message":"nope"}}"#,
        )]);
        let state = state_with(server.base_url(), "other");

        let outcome = poll_once(&state).await;

        assert!(matches!(outcome, PollOutcome::Skipped { .. }));
        assert!(!state.is_paused());
    }
}
