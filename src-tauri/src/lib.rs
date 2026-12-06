mod config;
mod db;
mod error;
mod state;

use tauri::{Manager, State};

use config::SetupStatus;
use error::CmdError;
use state::AppState;

#[tauri::command]
fn get_setup_status(state: State<'_, AppState>) -> Result<SetupStatus, CmdError> {
    config::setup_status(state.inner())
}

#[tauri::command]
fn save_config(state: State<'_, AppState>, api_key: String, domain: String) -> Result<(), CmdError> {
    config::save_config(state.inner(), api_key, domain)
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
            app.manage(AppState::new(conn, config));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_setup_status, save_config])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
