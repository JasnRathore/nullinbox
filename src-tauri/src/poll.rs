//! The background poll loop and its events. Owns the loop; it only talks to
//! `mail.rs`. See docs/ARCHITECTURE.md, "Polling loop" and "Events", and
//! docs/STATES.md, "Polling loop".

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::mail;
use crate::resend::RetryClass;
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

/// The result of one poll cycle. See docs/STATES.md, "Polling loop".
#[derive(Debug)]
enum PollOutcome {
    /// A 2xx list cycle. Clears the auth error and refreshes the mail list.
    Ok(mail::PollSummary),
    /// An auth failure (401, 403, or an invalid-key 400/422): park in
    /// NeedsAttention and emit `poll-auth-error`.
    Auth { status: u16, message: String },
    /// A transient failure: log and retry on the next cycle.
    Transient { message: String },
    /// Any other failure: log and skip this cycle without pausing.
    Skipped { message: String },
}

impl PollOutcome {
    /// The `poll-auth-error` code. `invalid_api_key` for a 401 or an API-key
    /// message (Resend reports an invalid key on the receiving endpoint as a
    /// 400); `forbidden` otherwise. See docs/ARCHITECTURE.md, "Events".
    fn auth_code(status: u16, message: &str) -> &'static str {
        if status == 401 || crate::resend::mentions_api_key(message) {
            "invalid_api_key"
        } else {
            "forbidden"
        }
    }
}

/// Run one cycle: fetch and store, then apply the NeedsAttention policy. A
/// successful list cycle clears the pause. Split from the event emission so it
/// is testable without a Tauri handle.
async fn poll_once(state: &AppState) -> PollOutcome {
    match mail::poll_new_mail(state).await {
        Ok(summary) => {
            state.resume_polling();
            PollOutcome::Ok(summary)
        }
        Err(error) => match error.class {
            RetryClass::Auth => {
                state.pause_polling();
                PollOutcome::Auth {
                    status: error.status.unwrap_or(403),
                    message: error.message,
                }
            }
            RetryClass::Transient => PollOutcome::Transient {
                message: error.message,
            },
            RetryClass::Other => PollOutcome::Skipped {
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
        PollOutcome::Auth { status, message } => {
            let payload = AuthErrorEvent {
                code: PollOutcome::auth_code(status, &message),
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

/// Whether the timer may start a cycle now: configured, not parked, and no poll
/// already in flight.
fn should_poll(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    state.is_configured() && !state.is_paused() && state.try_begin_poll()
}

/// `poll_now`: run the same loop on demand, single-flight with the timer.
/// Returns immediately; the in-flight poll emits `mail-refresh` when it
/// finishes. An explicit refresh is allowed while parked, so the user can retry
/// without editing settings.
pub fn poll_now(state: &AppState, app: &AppHandle) {
    if !state.is_configured() {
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
            stored_api_key: Some("re_test".into()),
            stored_domain: Some("example.com".into()),
            env_api_key: None,
            env_domain: None,
            theme: Theme::System,
        };
        AppState::with_resend_base_url(conn, config, base_url.to_string())
    }

    const EMPTY_PAGE: &str = r#"{"object":"list","has_more":false,"data":[]}"#;

    #[tokio::test]
    async fn unauthorized_parks_in_needs_attention() {
        let server = MockServer::routed(vec![Route::json(
            "",
            401,
            r#"{"message":"Missing API key"}"#,
        )]);
        let state = state_with(server.base_url(), "401");

        let outcome = poll_once(&state).await;

        match outcome {
            PollOutcome::Auth { status, message } => {
                assert_eq!(status, 401);
                assert_eq!(PollOutcome::auth_code(status, &message), "invalid_api_key");
            }
            other => panic!("expected auth, got {other:?}"),
        }
        assert!(state.is_paused(), "401 parks in NeedsAttention");
    }

    #[tokio::test]
    async fn invalid_key_400_parks_in_needs_attention() {
        let server = MockServer::routed(vec![Route::json(
            "",
            400,
            r#"{"statusCode":400,"message":"API key is invalid","name":"validation_error"}"#,
        )]);
        let state = state_with(server.base_url(), "bad-key-400");

        let outcome = poll_once(&state).await;

        assert!(
            matches!(outcome, PollOutcome::Auth { status: 400, .. }),
            "expected auth, got {outcome:?}"
        );
        assert!(state.is_paused(), "a real bad key parks in NeedsAttention");
    }

    #[tokio::test]
    async fn forbidden_parks_in_needs_attention() {
        let server = MockServer::routed(vec![Route::json(
            "",
            403,
            r#"{"message":"Forbidden"}"#,
        )]);
        let state = state_with(server.base_url(), "403");

        let outcome = poll_once(&state).await;

        match outcome {
            PollOutcome::Auth { status, message } => {
                assert_eq!(status, 403);
                assert_eq!(PollOutcome::auth_code(status, &message), "forbidden");
            }
            other => panic!("expected auth, got {other:?}"),
        }
        assert!(state.is_paused());
    }

    #[tokio::test]
    async fn transient_statuses_do_not_pause() {
        for status in [408u16, 429, 500, 503] {
            let server = MockServer::routed(vec![Route::json("", status, r#"{"message":"x"}"#)]);
            let state = state_with(server.base_url(), &format!("transient-{status}"));

            let outcome = poll_once(&state).await;

            assert!(
                matches!(outcome, PollOutcome::Transient { .. }),
                "HTTP {status} must be transient, got {outcome:?}"
            );
            assert!(!state.is_paused(), "HTTP {status} must not pause");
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
        let server = MockServer::routed(vec![Route::json("", 404, r#"{"message":"nope"}"#)]);
        let state = state_with(server.base_url(), "other");

        let outcome = poll_once(&state).await;

        assert!(matches!(outcome, PollOutcome::Skipped { .. }));
        assert!(!state.is_paused());
    }
}
