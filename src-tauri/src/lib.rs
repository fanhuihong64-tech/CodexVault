pub mod capabilities;
pub mod codex_home;
pub mod credential;
pub mod diagnostics;
pub mod dpapi;
pub mod jwt;
pub mod model;
pub mod netutil;
pub mod openai;
pub mod process;
pub mod quota;
pub mod scanner;
pub mod service;
pub mod store;
pub mod totp;
pub mod util;

use service::AppState;

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            service::get_snapshot,
            service::scan_local,
            service::import_local,
            service::add_credential,
            service::update_account,
            service::remove_account,
            service::refresh_accounts,
            service::switch_account,
            service::resume_action,
            service::update_settings,
            service::totp_code,
            service::open_codex,
            service::close_codex,
            service::repair_codex_network,
            service::codex_capabilities,
            service::refresh_capabilities,
            service::diagnostics_summary,
            service::diagnostics_clear,
            service::network_probe,
            service::clear_network_history,
            service::open_data_dir,
            service::report_client_error,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CodexVault");
}
