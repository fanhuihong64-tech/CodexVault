use super::{AppState, APP_VERSION};
use crate::codex_home;
use crate::credential;
use crate::model::HistorySummary;
use crate::model::RuntimeDetection;
use crate::model::StoredAccount;
use crate::model::VaultMeta;
use crate::model::VaultSnapshot;
use crate::process;
use crate::store::VaultStore;
use crate::util;
use std::fs;

pub(crate) fn display_name(account: &StoredAccount) -> String {
    if !account.label.trim().is_empty() {
        return account.label.trim().to_string();
    }
    if let Some(name) = account.name.as_deref().filter(|s| !s.trim().is_empty()) {
        return name.trim().to_string();
    }
    if let Some(email) = account.email.as_deref().filter(|s| !s.trim().is_empty()) {
        return email.trim().to_string();
    }
    "未命名账户".into()
}

pub(crate) fn active_quota_status(account: &StoredAccount) -> String {
    if account.auth_mode != "oauth" {
        return "ok".into();
    }
    match &account.quota {
        None => "unknown".into(),
        Some(q) if q.limit_reached => "exhausted".into(),
        Some(q) => match util::lowest_remaining(q) {
            Some(rem) if rem <= 15.0 => "low".into(),
            _ => "ok".into(),
        },
    }
}

fn detect_runtime(store: &VaultStore, history: &HistorySummary) -> RuntimeDetection {
    let codex_home = codex_home::resolve_shared_codex_home();
    let auth_path = codex_home::resolve_shared_auth_path();
    let auth_file_present = auth_path.is_file();
    let mut auth_matches_active = false;
    let active = store
        .active_account_id
        .as_ref()
        .and_then(|id| store.get_account(id));
    let mut local_auth_email = None;
    let mut local_auth_account_id = None;
    if auth_file_present {
        if let Ok(raw) = fs::read_to_string(&auth_path) {
            if let Ok(parsed) = credential::parse_auth_json(&raw) {
                let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
                auth_matches_active = active
                    .as_ref()
                    .is_some_and(|a| crate::login::matches_identity(a, &meta));
                local_auth_email = meta.email;
                local_auth_account_id = meta.account_id;
            }
        }
    }
    let active_account_name = active.as_ref().map(display_name);
    let (token_usable, refresh_token_present) = match &active {
        Some(acc) => match store.decrypt_secret(acc) {
            Ok(secret) => {
                let expiry = crate::jwt::token_expiry_ms(secret.access_token.as_deref());
                let usable = secret.access_token.is_some()
                    && expiry.map(|e| e > util::now_ms()).unwrap_or(true);
                (
                    usable,
                    secret
                        .refresh_token
                        .as_deref()
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false),
                )
            }
            Err(_) => (false, acc.has_refresh_token),
        },
        None => (false, false),
    };
    let processes = process::detect_codex_processes();
    let mut issues: Vec<String> = Vec::new();
    if store.accounts.is_empty() {
        issues.push("保险库中还没有账户".into());
    }
    if let Some(acc) = &active {
        if !auth_file_present {
            issues.push("本机还没有 Codex auth.json".into());
        } else if !auth_matches_active {
            issues.push("本机登录与当前账户不一致".into());
        }
        if crate::store::account_needs_relogin(acc) {
            issues.push("当前账户需要重新登录".into());
        }
    }
    RuntimeDetection {
        checked_at: util::now_iso(),
        codex_home: codex_home.to_string_lossy().to_string(),
        auth_file_present,
        local_auth_email,
        local_auth_account_id,
        active_account_id: store.active_account_id.clone(),
        active_account_name,
        auth_matches_active,
        token_usable,
        refresh_token_present,
        active_quota_status: active
            .as_ref()
            .map(active_quota_status)
            .unwrap_or_else(|| "unknown".into()),
        history_state: if history.thread_database_present {
            "ready".into()
        } else {
            "partial".into()
        },
        session_files: history.session_files,
        archived_files: history.archived_files,
        codex_process_running: processes.running,
        process_names: processes.names,
        issues,
    }
}

pub(crate) fn snapshot_from_store(store: &VaultStore) -> VaultSnapshot {
    let inspection = codex_home::inspect_history(&codex_home::resolve_shared_codex_home());
    static REVISION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    VaultSnapshot {
        revision: REVISION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        runtime: Some(detect_runtime(store, &inspection.summary)),
        accounts: store.accounts.iter().map(|a| store.to_view(a)).collect(),
        settings: store.settings.clone(),
        meta: VaultMeta {
            data_dir: store.data_dir.to_string_lossy().to_string(),
            platform: if cfg!(windows) {
                "win32".into()
            } else if cfg!(target_os = "macos") {
                "darwin".into()
            } else {
                "linux".into()
            },
            app_version: APP_VERSION.into(),
            encryption_available: crate::dpapi::encryption_available(&store.data_dir),
            codex_home: inspection.summary.codex_home.clone(),
            history: Some(inspection.summary),
            codex_paths: crate::scanner::codex_scan_paths(),
            load_warning: store.load_warning.clone(),
        },
        active_account_id: store.active_account_id.clone(),
        resume_point: store.resume_point.clone(),
    }
}

pub fn get_snapshot_inner(state: &AppState) -> VaultSnapshot {
    let store = state.store.lock().unwrap();
    snapshot_from_store(&store)
}

#[tauri::command]
pub async fn get_snapshot(state: tauri::State<'_, AppState>) -> Result<VaultSnapshot, String> {
    Ok(get_snapshot_inner(&state))
}
