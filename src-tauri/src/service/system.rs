use super::{environment::sync_user_env_inner, snapshot_from_store, AppState};
use crate::codex_home;
use crate::diagnostics;
use crate::model::DiagnosticsSummary;
use crate::model::VaultSnapshot;
use crate::process;
use serde_json::Value;
use std::path::Path;
use std::process::Command;

#[tauri::command]
pub async fn update_settings(
    state: tauri::State<'_, AppState>,
    patch: Value,
) -> Result<VaultSnapshot, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    store.update_settings(&patch)?;
    let snapshot = snapshot_from_store(&store);
    drop(store);
    if patch.get("codexGlobalProxyEnv").is_some() {
        sync_user_env_inner(&state);
    }
    if patch.get("launchAtLogin").is_some() {
        let enabled = state.store.lock().unwrap().settings.launch_at_login;
        crate::autostart::apply(enabled)?;
    }
    state.maintenance.wake.notify_one();
    Ok(snapshot)
}

#[tauri::command]
pub async fn diagnostics_summary(
    state: tauri::State<'_, AppState>,
) -> Result<DiagnosticsSummary, String> {
    let caps = state.capabilities.lock().unwrap().clone();
    let mut summary = diagnostics::scan(&state.data_dir, &caps);
    if !process::detect_codex_processes().running {
        if let Some(reconnect) = summary.codex_reconnects.as_mut() {
            reconnect.active = false;
        }
    }
    Ok(summary)
}

#[tauri::command]
pub async fn diagnostics_clear(
    state: tauri::State<'_, AppState>,
) -> Result<DiagnosticsSummary, String> {
    diagnostics::clear_diagnostics(&state.data_dir)?;
    diagnostics_summary(state).await
}

fn reveal_in_file_manager(dir: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_data_dir(state: tauri::State<'_, AppState>) -> Result<(), String> {
    reveal_in_file_manager(&state.data_dir)
}

#[tauri::command]
pub fn open_codex_home() -> Result<(), String> {
    let dir = codex_home::resolve_shared_codex_home();
    if !dir.is_dir() {
        return Err(format!("Codex Home 不存在：{}", dir.display()));
    }
    reveal_in_file_manager(&dir)
}

#[tauri::command]
pub fn report_client_error(
    state: tauri::State<'_, AppState>,
    message: String,
    stack: Option<String>,
) -> Result<(), String> {
    diagnostics::append_app_error(&state.data_dir, "renderer", &message, stack.as_deref());
    Ok(())
}
