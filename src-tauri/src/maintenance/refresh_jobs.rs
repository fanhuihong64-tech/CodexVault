use super::{
    monitor::emit_monitor,
    quota_guard::{enforce_quota_guard, maybe_notify_low_quota},
    EVENT_SNAPSHOT,
};
use crate::model::RefreshResult;
use crate::model::SwitchResult;
use crate::refresh;
use crate::refresh::Mode;
use crate::service;
use crate::service::AppState;
use crate::store::account_needs_relogin;
use crate::switching;
use crate::util;
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;
use tauri::{Emitter, Manager};

/// Manual / batch refresh. Runs up to three accounts in parallel and, when every
/// account was refreshed, applies the automatic low-quota guard.
pub async fn refresh_accounts(
    app: &AppHandle,
    account_id: Option<String>,
) -> Result<RefreshResult, String> {
    let state = app.state::<AppState>();
    if state.maintenance.is_switching() {
        return Err("正在切换账户，请稍候。".into());
    }
    let ids: Vec<String> = {
        let store = state.store.lock().unwrap();
        match &account_id {
            Some(id) => {
                let account = store
                    .get_account(id)
                    .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
                if account.auth_mode != "oauth" {
                    return Err("该账户不支持同步 OAuth 额度。".into());
                }
                vec![id.clone()]
            }
            None => store
                .accounts
                .iter()
                .filter(|a| a.auth_mode == "oauth")
                .map(|a| a.id.clone())
                .collect(),
        }
    };
    let now = util::now_ms();
    for id in &ids {
        state.maintenance.touch(id, now);
    }
    // Hold the operation guard for the refresh itself only; the auto-switch
    // guard below needs to start its own switch.
    let started = Instant::now();
    let outcomes = {
        let _operation = state.maintenance.operation()?;
        refresh_many(app, ids).await
    };
    let ok_count = outcomes.iter().filter(|(_, result)| result.is_ok()).count() as u32;
    let failed_count = outcomes.len() as u32 - ok_count;

    state.maintenance.wake.notify_one();
    let auto_switch = if account_id.is_none() {
        enforce_quota_guard(app, &state).await
    } else {
        None
    };
    let snapshot = service::get_snapshot_inner(&state);
    state.maintenance.note_revision(snapshot.revision);
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        mon.last_refresh_at = Some(util::now_iso());
        mon.record_duration(started.elapsed().as_millis() as u64);
    }
    maybe_notify_low_quota(app, &state);
    let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
    emit_monitor(app, &state, true);
    Ok(RefreshResult {
        snapshot,
        ok_count,
        failed_count,
        auto_switch,
    })
}

async fn refresh_many(app: &AppHandle, ids: Vec<String>) -> Vec<(String, Result<(), String>)> {
    let queue = Arc::new(tokio::sync::Mutex::new(ids));
    let workers = 3usize.min(queue.lock().await.len().max(1));
    let mut set = tokio::task::JoinSet::new();
    for _ in 0..workers {
        let app = app.clone();
        let queue = queue.clone();
        set.spawn(async move {
            let mut done = Vec::new();
            loop {
                let next = { queue.lock().await.pop() };
                let Some(id) = next else { break };
                let state = app.state::<AppState>();
                let result = refresh::refresh_locked(&state, &id, Mode::Manual).await;
                {
                    let mut mon = state.maintenance.monitor.lock().unwrap();
                    mon.last_attempt.insert(id.clone(), util::now_ms());
                    mon.record_result(&id, &result);
                    if mon.window_status.contains_key(&id) && result.is_ok() {
                        mon.window_recheck.insert(id.clone());
                    }
                }
                done.push((id, result));
            }
            done
        });
    }
    let mut all = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(mut done) = joined {
            all.append(&mut done);
        }
    }
    all
}

/// Refresh one account inside the vault without switching. Used by the UI right
/// before a switch so the confirmation screen always shows a fresh reading.
pub async fn preflight(state: &AppState, account_id: &str) -> Result<(), String> {
    let _operation = state.maintenance.operation()?;
    state.maintenance.touch(account_id, util::now_ms());
    let outcome = refresh::refresh_locked(state, account_id, Mode::Preflight).await;
    let store = state.store.lock().unwrap();
    let account = store
        .get_account(account_id)
        .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
    if account_needs_relogin(&account) {
        return Err(account
            .status_message
            .clone()
            .unwrap_or_else(|| "目标账户凭证已失效，请重新登录。".into()));
    }
    match outcome {
        Ok(()) => Ok(()),
        Err(err) => {
            // A quota read failure (offline, rate limit) must not block switching
            // while the access token itself is still usable.
            let usable = store.decrypt_secret(&account).is_ok_and(|secret| {
                secret
                    .access_token
                    .as_deref()
                    .map(|token| !token.trim().is_empty())
                    .unwrap_or(false)
                    && crate::jwt::token_expiry_ms(secret.access_token.as_deref())
                        .map(|expiry| expiry > util::now_ms())
                        .unwrap_or(true)
            });
            if usable {
                Ok(())
            } else {
                Err(err)
            }
        }
    }
}

pub async fn switch(
    app: &AppHandle,
    account_id: &str,
    checked_at: &str,
    from_id: Option<&str>,
) -> Result<SwitchResult, String> {
    switching::switch(app, account_id, checked_at, from_id, "manual").await
}
