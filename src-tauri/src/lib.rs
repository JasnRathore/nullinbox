mod accounts;
mod config;
mod db;
mod error;
mod hono;
mod mail;
mod poll;
mod resend;
mod send;
mod session;
mod state;

#[cfg(test)]
mod testing;

use tauri::{AppHandle, Manager, State};

use accounts::Account;
use config::{AuthStatus, Settings, SetupStatus};
use error::CmdError;
use session::SessionStore;
use state::AppState;

#[tauri::command]
fn get_setup_status(state: State<'_, AppState>) -> Result<SetupStatus, CmdError> {
    config::setup_status(state.inner())
}

#[tauri::command]
fn get_auth_status(state: State<'_, AppState>) -> Result<AuthStatus, CmdError> {
    config::auth_status(state.inner())
}

/// Log in against Hono, persist the returned session token, store the login
/// domain, and start a poll. Returns the new auth status; the password is
/// never stored. See docs/ARCHITECTURE.md, "Authentication flow".
#[tauri::command]
async fn login(
    state: State<'_, AppState>,
    app: AppHandle,
    username: String,
    password: String,
) -> Result<AuthStatus, CmdError> {
    let response =
        hono::login(&state.http, &state.hono_origin, &username, &password).await?;
    state.set_session(response.token)?;
    config::set_domain(state.inner(), response.domain)?;
    state.resume_polling();
    poll::poll_now(state.inner(), &app);
    config::auth_status(state.inner())
}

/// Delete the stored session token. Accounts and messages stay on the device.
#[tauri::command]
fn logout(state: State<'_, AppState>) -> Result<(), CmdError> {
    config::logout(state.inner())
}

#[tauri::command]
fn save_config(
    state: State<'_, AppState>,
    app: AppHandle,
    api_key: String,
    domain: String,
) -> Result<(), CmdError> {
    config::save_config(state.inner(), api_key, domain)?;
    // Saving settings triggers an immediate poll. See docs/ARCHITECTURE.md,
    // "Tauri command surface".
    poll::poll_now(state.inner(), &app);
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<Settings, CmdError> {
    config::get_settings(state.inner())
}

#[tauri::command]
fn set_theme(state: State<'_, AppState>, theme: String) -> Result<(), CmdError> {
    config::set_theme(state.inner(), &theme)
}

#[tauri::command]
fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, CmdError> {
    accounts::list_accounts(state.inner())
}

#[tauri::command]
fn add_account(state: State<'_, AppState>) -> Result<Account, CmdError> {
    accounts::add_account(state.inner())
}

#[tauri::command]
fn delete_account(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    accounts::delete_account(state.inner(), id)
}

#[tauri::command]
fn list_messages(
    state: State<'_, AppState>,
    account_id: i64,
) -> Result<Vec<mail::MessageSummary>, CmdError> {
    mail::list_messages(state.inner(), account_id)
}

#[tauri::command]
fn get_message(state: State<'_, AppState>, id: i64) -> Result<mail::MessageFull, CmdError> {
    mail::get_message(state.inner(), id)
}

#[tauri::command]
fn mark_read(state: State<'_, AppState>, id: i64, read: bool) -> Result<(), CmdError> {
    mail::mark_read(state.inner(), id, read)
}

#[tauri::command]
fn delete_message(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    mail::delete_message(state.inner(), id)
}

#[tauri::command]
async fn send_email(
    state: State<'_, AppState>,
    account_id: i64,
    to: String,
    subject: String,
    html: String,
    text: Option<String>,
) -> Result<send::SendReceipt, CmdError> {
    send::send_email(state.inner(), account_id, to, subject, html, text).await
}

#[tauri::command]
fn poll_now(state: State<'_, AppState>, app: AppHandle) -> Result<(), CmdError> {
    poll::poll_now(state.inner(), &app);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Development convenience: a `.env` at the repo root supplies RESEND_KEY and
    // DOMAIN as an override of the stored config. Ignored when absent.
    dotenvy::dotenv().ok();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = db::open(&data_dir.join("nullinbox.db"))?;
            let config = config::init_config(&conn)?;
            // The signed session token is restored from the OS credential
            // store; the password is never stored. A read failure is non-fatal,
            // the app simply starts logged out.
            let session_store = Box::new(session::KeyringSessionStore::new());
            let stored_token = session_store.load().unwrap_or_else(|error| {
                eprintln!("nullinbox: load stored session failed: {}", error.message);
                None
            });
            let state = AppState::with_session_store(conn, config, session_store);
            if let Some(token) = stored_token {
                state.restore_session(token);
            }
            app.manage(state);
            // Spawn the poll loop only after migrations succeed.
            poll::spawn(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_setup_status,
            get_auth_status,
            login,
            logout,
            save_config,
            get_settings,
            set_theme,
            list_accounts,
            add_account,
            delete_account,
            list_messages,
            get_message,
            mark_read,
            delete_message,
            send_email,
            poll_now
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
