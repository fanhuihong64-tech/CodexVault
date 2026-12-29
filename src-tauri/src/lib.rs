mod app_server;
pub mod autostart;
pub mod backup;
pub mod capabilities;
pub mod codex_home;
mod continuation;
pub mod credential;
pub mod diagnostics;
pub mod dpapi;
pub mod fusion;
pub mod instance;
mod integration;
pub mod jwt;
mod login;
mod maintenance;
pub mod model;
mod refresh;
mod switching;
pub mod netutil;
pub mod openai;
pub mod process;
pub mod proxy_guard;
mod quota_clock;
pub mod quota;
pub mod quota_history;
pub mod scanner;
pub mod service;
#[cfg(windows)]
mod shell_icons;
pub mod store;
pub mod totp;
mod isolated;
mod stdio;
#[cfg(windows)]
mod upgrade;
pub mod util;

use service::AppState;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

/// Set when the user explicitly quits (tray menu), so the close handler lets the
/// window close instead of hiding to tray.
static QUITTING: AtomicBool = AtomicBool::new(false);

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 CodexVault", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("CodexVault")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let tray = builder.build(app)?;
    // Dropping a TrayIcon removes it; keep it alive for the process lifetime.
    Box::leak(Box::new(tray));
    Ok(())
}

pub fn run() {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--refresh-shell-icons")) {
        // Installer maintenance never opens a vault, takes the single-instance lock or starts Codex.
        let success = shell_icons::refresh(true);
        std::process::exit(if success { 0 } else { 1 });
    }
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref()==Some(std::ffi::OsStr::new("--prepare-upgrade")) {
        let ok=std::env::args_os().nth(2).is_some_and(|p| upgrade::request(std::path::Path::new(&p),std::env::args_os().nth(3).as_deref()==Some(std::ffi::OsStr::new("legacy"))));
        std::process::exit(if ok {0} else {32});
    }
    if !instance::acquire() {
        instance::focus_existing();
        return;
    }
    #[cfg(windows)]
    shell_icons::identify();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .setup(|app| {
            #[cfg(windows)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(hwnd) = window.hwnd() {
                        shell_icons::set_taskbar_icon(hwnd);
                    }
                }
                // Finish-page shortcuts can appear after the installer's post-install hook.
                std::thread::spawn(|| shell_icons::refresh(false));
            }
            if let Err(err) = setup_tray(app) {
                eprintln!("CodexVault: 无法创建系统托盘：{err}");
            }
            maintenance::start(app.handle().clone());
            // Launched by the autostart entry: stay in the tray when configured.
            if std::env::args().any(|arg| arg == "--autostart") {
                let close_to_tray = app
                    .state::<AppState>()
                    .store
                    .lock()
                    .map(|store| store.settings.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.hide();
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if QUITTING.load(Ordering::SeqCst) {
                    return;
                }
                let close_to_tray = window
                    .app_handle()
                    .state::<AppState>()
                    .store
                    .lock()
                    .map(|store| store.settings.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            service::get_snapshot,
            continuation::pick_project,
            integration::codex_inventory,
            app_server::codex_live,
            maintenance::monitor_status,
            maintenance::quota_history,
            fusion::fusion_overview,
            fusion::fusion_sync_quota,
            login::sync_login,
            service::preflight_account,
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
            service::set_totp,
            service::preview_totp,
            isolated::browser_login,
            isolated::cancel_browser_login,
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
            service::open_codex_home,
            service::report_client_error,
            backup::backup_export,
            backup::export_account,
            backup::backup_pick_file,
            backup::backup_import,
            backup::backup_passphrase_status,
            backup::backup_clear_passphrase,
            backup::backup_snapshots,
            backup::backup_restore_snapshot,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CodexVault");
}
