use super::{get_snapshot_inner, snapshot_from_store, AppState};
use crate::{
    maintenance,
    model::{RefreshResult, ResumeActionResult, SwitchResult, TotpCodeResult, VaultSnapshot},
    store::AccountPatch,
    totp, util,
};
use serde_json::Value;

#[tauri::command]
pub async fn update_account(
    state: tauri::State<'_, AppState>,
    id: String,
    patch: Value,
) -> Result<VaultSnapshot, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    let clean = AccountPatch {
        label: patch
            .get("label")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        note: patch
            .get("note")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ..Default::default()
    };
    store.update_account(&id, clean)?;
    Ok(snapshot_from_store(&store))
}

#[tauri::command]
pub async fn remove_account(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<VaultSnapshot, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    if store.active_account_id.as_deref() == Some(&id) {
        return Err("请先切换到其他账户，再移除当前账户。".into());
    }
    if !store.remove_account(&id)? {
        return Err("账户不存在或已被移除。".into());
    }
    Ok(snapshot_from_store(&store))
}

#[tauri::command]
pub async fn refresh_accounts(
    app: tauri::AppHandle,
    account_id: Option<String>,
) -> Result<RefreshResult, String> {
    maintenance::refresh_accounts(&app, account_id).await
}

#[tauri::command]
pub async fn preflight_account(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    account_id: String,
) -> Result<VaultSnapshot, String> {
    maintenance::preflight(&state, &account_id).await?;
    let snapshot = get_snapshot_inner(&state);
    let _ = tauri::Emitter::emit(&app, maintenance::EVENT_SNAPSHOT, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn switch_account(
    app: tauri::AppHandle,
    account_id: String,
    checked_at: String,
    from_id: Option<String>,
) -> Result<SwitchResult, String> {
    maintenance::switch(&app, &account_id, &checked_at, from_id.as_deref()).await
}

#[tauri::command]
pub async fn resume_action(
    state: tauri::State<'_, AppState>,
    id: String,
    action: String,
) -> Result<ResumeActionResult, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    let mut prompt = None;
    let mut rp = store.resume_point.clone();
    if let Some(point) = rp.as_mut() {
        if point.id != id {
            return Err("续接记录已失效。".into());
        }
        if action == "open" {
            let snapshot = snapshot_from_store(&store);
            if snapshot.active_account_id.as_deref() != Some(point.to_account_id.as_str())
                || !snapshot
                    .runtime
                    .as_ref()
                    .is_some_and(|r| r.auth_matches_active)
            {
                return Err("请先核对本机登录与当前账户。".into());
            }
            crate::continuation::reopen(point)?;
            return Ok(ResumeActionResult {
                snapshot,
                prompt: None,
            });
        }
        if action == "dismiss" {
            point.status = "dismissed".into();
        } else {
            prompt = Some(point.prompt.clone());
            point.status = "resumed".into();
        }
        store.set_resume_point(Some(point.clone()))?;
    }
    Ok(ResumeActionResult {
        snapshot: snapshot_from_store(&store),
        prompt,
    })
}

#[tauri::command]
pub fn totp_code(
    state: tauri::State<'_, AppState>,
    account_id: String,
) -> Result<TotpCodeResult, String> {
    let store = state.store.lock().unwrap();
    let account = store
        .get_account(&account_id)
        .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
    let secret = store.decrypt_secret(&account)?;
    let login = secret
        .login
        .ok_or_else(|| "该账户未保存登录/TOTP 信息。".to_string())?;
    let raw = login
        .totp_secret
        .ok_or_else(|| "该账户未配置 TOTP。".to_string())?;
    totp::generate_totp(
        &raw,
        login.totp_digits,
        login.totp_period.map(|v| v as u64),
        login.totp_algorithm.as_deref(),
        util::now_ms(),
    )
}
