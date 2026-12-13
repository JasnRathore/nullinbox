mod accounts;
mod config;
mod db;
mod error;
mod http;
mod api;
mod mail;
mod poll;
mod remote;
mod resend;
mod send;
mod session;
mod state;

#[cfg(test)]
mod testing;

use tauri::{AppHandle, Manager, State};

use accounts::Account;
use config::{AuthStatus, Settings};
use error::CmdError;
use api::AdminUser;
use remote::Label;
use state::AppState;

#[tauri::command]
fn get_auth_status(state: State<'_, AppState>) -> Result<AuthStatus, CmdError> {
    config::auth_status(state.inner())
}

/// Log in against API, persist the returned session token, store the login
/// domain and admin flag, migrate any locally minted accounts into the server
/// store, and start a poll. Returns the new auth status; the password is never
/// stored. See docs/ARCHITECTURE.md, "Authentication flow".
#[tauri::command]
async fn login(
    state: State<'_, AppState>,
    app: AppHandle,
    username: String,
    password: String,
) -> Result<AuthStatus, CmdError> {
    let response =
        api::login(&state.http, &state.api_base, &username, &password).await?;
    state.set_session(response.token)?;
    config::set_login(state.inner(), response.domain, response.is_admin)?;
    // One-time, idempotent: adopt accounts minted on-device before server
    // storage existed. A failure must not block login.
    if let Err(error) = remote::import_local_accounts(state.inner()).await {
        eprintln!("nullinbox: local account import skipped: {}", error.message);
    }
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
fn get_settings(state: State<'_, AppState>) -> Result<Settings, CmdError> {
    config::get_settings(state.inner())
}

#[tauri::command]
fn set_theme(state: State<'_, AppState>, theme: String) -> Result<(), CmdError> {
    config::set_theme(state.inner(), &theme)
}

#[tauri::command]
async fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, CmdError> {
    // Runs once after the table is cleared; a cheap no-op later.
    if let Err(error) = remote::import_local_accounts(state.inner()).await {
        eprintln!("nullinbox: local account import skipped: {}", error.message);
    }
    remote::list_accounts(state.inner()).await
}

#[tauri::command]
async fn add_account(state: State<'_, AppState>) -> Result<Account, CmdError> {
    remote::create_account(state.inner()).await
}

#[tauri::command]
async fn delete_account(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    remote::delete_account(state.inner(), id).await
}

#[tauri::command]
async fn list_messages(
    state: State<'_, AppState>,
    account_id: i64,
    mailbox: Option<String>,
) -> Result<Vec<mail::MessageSummary>, CmdError> {
    remote::list_messages(state.inner(), account_id, mailbox.as_deref()).await
}

#[tauri::command]
async fn get_message(state: State<'_, AppState>, id: i64) -> Result<mail::MessageFull, CmdError> {
    remote::get_message(state.inner(), id).await
}

#[tauri::command]
async fn mark_read(state: State<'_, AppState>, id: i64, read: bool) -> Result<(), CmdError> {
    remote::mark_read(state.inner(), id, read).await
}

#[tauri::command]
async fn set_starred(state: State<'_, AppState>, id: i64, starred: bool) -> Result<(), CmdError> {
    remote::set_starred(state.inner(), id, starred).await
}

#[tauri::command]
async fn set_archived(state: State<'_, AppState>, id: i64, archived: bool) -> Result<(), CmdError> {
    remote::set_archived(state.inner(), id, archived).await
}

#[tauri::command]
async fn delete_message(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    remote::delete_message(state.inner(), id).await
}

#[tauri::command]
async fn list_drafts(state: State<'_, AppState>) -> Result<Vec<remote::Draft>, CmdError> {
    remote::list_drafts(state.inner()).await
}

#[tauri::command]
async fn save_draft(
    state: State<'_, AppState>,
    id: Option<i64>,
    account_id: i64,
    to_address: String,
    subject: String,
    body_text: String,
) -> Result<remote::Draft, CmdError> {
    remote::save_draft(
        state.inner(),
        id,
        account_id,
        &to_address,
        &subject,
        &body_text,
    )
    .await
}

#[tauri::command]
async fn delete_draft(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    remote::delete_draft(state.inner(), id).await
}

#[tauri::command]
async fn list_labels(state: State<'_, AppState>) -> Result<Vec<Label>, CmdError> {
    remote::list_labels(state.inner()).await
}

#[tauri::command]
async fn create_label(
    state: State<'_, AppState>,
    name: String,
    color: String,
) -> Result<Label, CmdError> {
    remote::create_label(state.inner(), &name, &color).await
}

#[tauri::command]
async fn delete_label(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    remote::delete_label(state.inner(), id).await
}

#[tauri::command]
async fn set_message_label(
    state: State<'_, AppState>,
    message_id: i64,
    label_id: i64,
    on: bool,
) -> Result<(), CmdError> {
    remote::set_message_label(state.inner(), message_id, label_id, on).await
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
    let id = remote::send(state.inner(), account_id, &to, &subject, &html, text.as_deref()).await?;
    Ok(send::SendReceipt { id })
}

/// The session token and API base, for a command that needs both. A missing
/// session is `unauthorized`, matching the other authenticated commands.
fn session_context(state: &AppState) -> Result<(String, String), CmdError> {
    let token = state
        .token()
        .ok_or_else(|| CmdError::unauthorized("no active session"))?;
    Ok((token, state.api_base.clone()))
}

/// A `forbidden` from an admin endpoint means the signed-in user is not (or is
/// no longer) an admin. Drop the stored flag so the next `get_auth_status`
/// hides admin mode, then return the error unchanged.
fn finish_admin<T>(state: &AppState, result: Result<T, CmdError>) -> Result<T, CmdError> {
    if let Err(error) = &result {
        if error.code == "forbidden" {
            if let Err(reset) = config::set_admin(state, false) {
                eprintln!("nullinbox: clear admin flag failed: {}", reset.message);
            }
        }
    }
    result
}

/// `GET /admin/users`: every user, for the admin panel.
#[tauri::command]
async fn admin_list_users(state: State<'_, AppState>) -> Result<Vec<AdminUser>, CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let result = api::admin_list_users(&state.http, &origin, &token).await;
    finish_admin(state.inner(), result)
}

/// `POST /admin/users`: create a user with a password and optional admin flag.
#[tauri::command]
async fn admin_create_user(
    state: State<'_, AppState>,
    username: String,
    password: String,
    is_admin: bool,
) -> Result<AdminUser, CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let result =
        api::admin_create_user(&state.http, &origin, &token, &username, &password, is_admin).await;
    finish_admin(state.inner(), result)
}

/// `PATCH /admin/users/:id`: grant or revoke admin.
#[tauri::command]
async fn admin_set_admin(
    state: State<'_, AppState>,
    id: i64,
    is_admin: bool,
) -> Result<AdminUser, CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let result = api::admin_set_admin(&state.http, &origin, &token, id, is_admin).await;
    finish_admin(state.inner(), result)
}

/// `POST /admin/users/:id/password`: reset a user's password.
#[tauri::command]
async fn admin_reset_password(
    state: State<'_, AppState>,
    id: i64,
    password: String,
) -> Result<(), CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let result = api::admin_reset_password(&state.http, &origin, &token, id, &password).await;
    finish_admin(state.inner(), result)
}

/// `DELETE /admin/users/:id`: permanently delete a user.
#[tauri::command]
async fn admin_delete_user(state: State<'_, AppState>, id: i64) -> Result<(), CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let result = api::admin_delete_user(&state.http, &origin, &token, id).await;
    finish_admin(state.inner(), result)
}

/// `GET /auth/me`: re-read the signed-in user and persist the admin flag, so the
/// shell's admin mode reflects the server's current truth.
#[tauri::command]
async fn refresh_auth_status(state: State<'_, AppState>) -> Result<AuthStatus, CmdError> {
    let (token, origin) = session_context(state.inner())?;
    let me = api::me(&state.http, &origin, &token).await?;
    config::set_admin(state.inner(), me.is_admin)?;
    config::auth_status(state.inner())
}

#[tauri::command]
fn poll_now(state: State<'_, AppState>, app: AppHandle) -> Result<(), CmdError> {
    poll::poll_now(state.inner(), &app);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
            let session_store = session::default_store(&data_dir);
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
            get_auth_status,
            login,
            logout,
            get_settings,
            set_theme,
            list_accounts,
            add_account,
            delete_account,
            list_messages,
            get_message,
            mark_read,
            set_starred,
            set_archived,
            delete_message,
            list_drafts,
            save_draft,
            delete_draft,
            list_labels,
            create_label,
            delete_label,
            set_message_label,
            send_email,
            admin_list_users,
            admin_create_user,
            admin_set_admin,
            admin_reset_password,
            admin_delete_user,
            refresh_auth_status,
            poll_now
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
