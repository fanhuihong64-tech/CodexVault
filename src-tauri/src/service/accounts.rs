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
    static ACTION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _lock = ACTION.try_lock().map_err(|_| "正在处理该断点，请稍候。")?;
    let _operation = state.maintenance.operation()?;
    let mut snapshot = get_snapshot_inner(&state);
    let mut point = snapshot
        .resume_point
        .clone()
        .filter(|p| p.id == id && !matches!(p.status.as_str(), "dismissed" | "resumed"))
        .ok_or("续接记录已失效。")?;
    if matches!(point.status.as_str(), "queued" | "executing") {
        return Err("自动续接中，请先在设置中关闭。".into());
    }
    let mut prompt = None;
    match action.as_str() {
        "resume" => prompt = Some(point.prompt),
        "dismiss" => {
            point.status = "dismissed".into();
            point.interrupted_turn = None;
            let mut store = state.store.lock().unwrap();
            store.set_resume_point(Some(point))?;
            snapshot = snapshot_from_store(&store);
        }
        "recheck" => {
            crate::continuation::recheck(&state,point).await?;
            snapshot=get_snapshot_inner(&state);
        }
        "open" | "continue" => {
            if snapshot.active_account_id.as_ref() != Some(&point.to_account_id)
                || !snapshot
                    .runtime
                    .as_ref()
                    .is_some_and(|r| r.auth_matches_active && r.token_usable)
            {
                return Err("请先核对本机登录与当前账户。".into());
            }
            if action == "open" {
                crate::continuation::reopen(&point)?;
                if point.status == "pending" {
                    point.status = "opened".into();
                    let mut store = state.store.lock().unwrap();
                    store.set_resume_point(Some(point))?;
                    snapshot = snapshot_from_store(&store);
                }
            } else {
                crate::continuation::continue_once(&state, &point).await?;
                snapshot = get_snapshot_inner(&state);
            }
        }
        _ => return Err("无效的续接操作。".into()),
    }
    Ok(ResumeActionResult { snapshot, prompt })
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

#[tauri::command]
pub fn preview_totp(input: String) -> Result<TotpCodeResult, String> {
    totp::generate_totp(&input, None, None, None, util::now_ms())
}

#[tauri::command]
pub fn set_totp(
    state: tauri::State<'_, AppState>,
    account_id: String,
    input: Option<String>,
) -> Result<crate::model::VaultSnapshot, String> {
    let _operation = state.maintenance.operation()?;
    let parsed = input.as_deref().map(totp::parse_totp_input).transpose()?;
    let mut store = state.store.lock().unwrap();
    let mut account = store.get_account(&account_id).ok_or("账户不存在。")?;
    let mut secret = store.decrypt_secret(&account)?;
    let mut login = secret.login.take().unwrap_or_default();
    login.totp_secret = parsed.as_ref().map(|v| v.secret.clone());
    login.totp_digits = parsed.as_ref().map(|v| v.digits);
    login.totp_algorithm = parsed.as_ref().map(|v| v.algorithm.clone());
    login.totp_period = parsed.as_ref().map(|v| v.period as u32);
    account.totp_enabled = parsed.is_some().then_some(true);
    account.login_enabled = (!login.password.is_empty()).then_some(true);
    if parsed.is_some() || account.login_enabled.is_some() {
        secret.login = Some(login);
    }
    account.secret_cipher = Some(store.encrypt_secret(&secret)?);
    store.save_account(account)?;
    Ok(snapshot_from_store(&store))
}
