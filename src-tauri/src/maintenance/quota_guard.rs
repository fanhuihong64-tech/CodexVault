use super::{AutoSwitchMemory, EVENT_NOTIFY, EVENT_SNAPSHOT};
use crate::model::AppNotification;
use crate::model::AutoSwitchOutcome;
use crate::model::QuotaWindow;
use crate::model::StoredAccount;
use crate::service;
use crate::service::AppState;
use crate::store::account_needs_relogin;
use crate::switching;
use crate::util;
use tauri::AppHandle;
use tauri::Emitter;

const LOW_NOTIFY_COOLDOWN_MS: i64 = 30 * 60 * 1000;

const AUTO_SWITCH_COOLDOWN_MS: i64 = 5 * 60 * 1000;
pub(super) fn low_windows(account: &StoredAccount, threshold: f64) -> Vec<QuotaWindow> {
    let Some(quota) = &account.quota else {
        return Vec::new();
    };
    [&quota.primary, &quota.secondary]
        .into_iter()
        .flatten()
        .filter(|w| {
            w.limit_reached == Some(true)
                || w.used_percent >= 100.0
                || w.remaining_percent <= threshold
        })
        .cloned()
        .collect()
}

pub(crate) fn fresh_quota(account: &StoredAccount, now: i64) -> bool {
    util::parse_iso_ms(account.last_synced_at.as_deref())
        .is_some_and(|at| (0..=90_000).contains(&(now - at)))
}

pub(crate) fn auto_eligible(
    current: &StoredAccount,
    candidate: &StoredAccount,
    settings: &crate::model::Settings,
    now: i64,
) -> bool {
    let threshold = settings.auto_switch_threshold;
    settings.auto_switch_on_low_quota
        && current.auth_mode == "oauth"
        && (account_needs_relogin(current)
            || (current.status == "ok"
                && fresh_quota(current, now)
                && (current.quota.as_ref().is_some_and(|q| q.limit_reached)
                    || !low_windows(current, threshold).is_empty())))
        && fresh_quota(candidate, now)
        && pick_backup(std::slice::from_ref(candidate), &current.id, threshold).is_some()
}

pub(super) fn pick_backup(
    accounts: &[StoredAccount],
    exclude_id: &str,
    threshold: f64,
) -> Option<StoredAccount> {
    accounts
        .iter()
        .filter(|a| {
            a.id != exclude_id
                && a.auth_mode == "oauth"
                && !account_needs_relogin(a)
                && a.status == "ok"
        })
        .filter_map(|a| {
            let quota = a.quota.as_ref()?;
            if quota.limit_reached {
                return None;
            }
            let lowest = util::lowest_remaining(quota)?;
            if lowest <= threshold || !low_windows(a, threshold).is_empty() {
                return None;
            }
            Some((lowest, a.clone()))
        })
        .max_by(|left, right| {
            left.0
                .partial_cmp(&right.0)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(_, account)| account)
}

/// Automatic guard: when the active account drops to the switch threshold (or
/// needs a re-login) and a healthy backup exists, switch to it.
pub(super) async fn enforce_quota_guard(
    app: &AppHandle,
    state: &AppState,
) -> Option<AutoSwitchOutcome> {
    let (settings, active_id, accounts) = {
        let store = state.store.lock().unwrap();
        (
            store.settings.clone(),
            store.active_account_id.clone(),
            store.accounts.clone(),
        )
    };
    if !settings.auto_switch_on_low_quota {
        return None;
    }
    let Some(active_id) = active_id else {
        return Some(AutoSwitchOutcome {
            switched: false,
            reason: "no-active".into(),
            ..Default::default()
        });
    };
    let current = accounts.iter().find(|a| a.id == active_id)?;
    if current.auth_mode != "oauth" {
        return None;
    }
    let threshold = settings.auto_switch_threshold;
    let invalid = account_needs_relogin(current);
    let windows = if invalid {
        Vec::new()
    } else {
        low_windows(current, threshold)
    };
    let quota_low = current.quota.as_ref().is_some_and(|q| q.limit_reached);
    if !invalid {
        if current.status != "ok" || current.quota.is_none() {
            return None;
        }
        if windows.is_empty() && !quota_low {
            state.maintenance.last_auto_switch.lock().unwrap().take();
            return Some(AutoSwitchOutcome {
                switched: false,
                reason: "not-low".into(),
                ..Default::default()
            });
        }
    }
    let signature = if invalid {
        format!("{active_id}:reauth")
    } else {
        let parts: Vec<String> = windows
            .iter()
            .map(|w| {
                format!(
                    "{}:{}:{}",
                    w.kind,
                    w.remaining_percent,
                    w.resets_at.clone().unwrap_or_default()
                )
            })
            .collect();
        format!("{active_id}:{}", parts.join("|"))
    };
    let now = util::now_ms();
    if let Some(last) = state.maintenance.last_auto_switch.lock().unwrap().as_ref() {
        if last.from_id == active_id
            && last.signature == signature
            && now - last.at_ms < AUTO_SWITCH_COOLDOWN_MS
        {
            return Some(AutoSwitchOutcome {
                switched: false,
                reason: "cooldown".into(),
                from_id: Some(active_id.clone()),
                from_name: Some(service::display_name(current)),
                ..Default::default()
            });
        }
    }
    let from_name = service::display_name(current);
    let Some(backup) = pick_backup(&accounts, &active_id, threshold) else {
        let detail = if invalid {
            "当前账户需要重新登录，且没有满足条件的备用账户。".to_string()
        } else {
            let window = windows.first();
            format!(
                "当前账户额度偏低（{}），没有满足条件的备用账户。",
                window
                    .map(|w| format!("{} {:.0}%", w.label, w.remaining_percent))
                    .unwrap_or_else(|| "额度已耗尽".into())
            )
        };
        return Some(AutoSwitchOutcome {
            switched: false,
            reason: "no-backup".into(),
            from_id: Some(active_id),
            from_name: Some(from_name),
            detail: Some(detail),
            ..Default::default()
        });
    };
    let to_name = service::display_name(&backup);
    if crate::continuation::busy() {
        return Some(AutoSwitchOutcome {
            reason: "busy".into(),
            detail: Some("任务仍在进行，暂缓切换。".into()),
            ..Default::default()
        });
    }
    // A cached quota alone is insufficient for an unattended switch.
    if !invalid && !fresh_quota(current, now) {
        super::refresh_jobs::preflight(state, &active_id)
            .await
            .ok()?;
    }
    if !fresh_quota(&backup, now) {
        super::refresh_jobs::preflight(state, &backup.id)
            .await
            .ok()?;
    }
    let checked = {
        let store = state.store.lock().unwrap();
        let candidate = store.get_account(&backup.id)?;
        let source = store.get_account(&active_id)?;
        if store.active_account_id.as_ref() != Some(&active_id)
            || !auto_eligible(&source, &candidate, &store.settings, util::now_ms())
        {
            return None;
        }
        candidate.last_synced_at?
    };
    match switching::switch(app, &backup.id, &checked, Some(&active_id), "auto-quota").await {
        Ok(result) => {
            *state.maintenance.last_auto_switch.lock().unwrap() = Some(AutoSwitchMemory {
                from_id: active_id.clone(),
                signature,
                at_ms: now,
            });
            state.maintenance.note_revision(result.snapshot.revision);
            let detail = if invalid {
                format!("账户失效：{from_name} 需要重新登录，已自动切换到 {to_name}")
            } else {
                format!("额度预警：已从 {from_name} 自动切换到 {to_name}")
            };
            let _ = app.emit(EVENT_SNAPSHOT, &result.snapshot);
            Some(AutoSwitchOutcome {
                switched: true,
                reason: "switched".into(),
                from_id: Some(active_id),
                from_name: Some(from_name),
                to_id: Some(backup.id),
                to_name: Some(to_name),
                detail: Some(detail),
            })
        }
        Err(err) => Some(AutoSwitchOutcome {
            switched: false,
            reason: "failed".into(),
            from_id: Some(active_id),
            from_name: Some(from_name),
            to_id: Some(backup.id),
            to_name: Some(to_name),
            detail: Some(err),
        }),
    }
}

/// In-app notification for a low active quota (or a re-login requirement).
/// Deduplicated per account for 30 minutes so a persistent state does not spam.
pub(super) fn maybe_notify_low_quota(app: &AppHandle, state: &AppState) {
    let (settings, account) = {
        let store = state.store.lock().unwrap();
        let account = store
            .active_account_id
            .as_ref()
            .and_then(|id| store.get_account(id));
        (store.settings.clone(), account)
    };
    if !settings.low_quota_notify {
        return;
    }
    let Some(account) = account else { return };
    if account.auth_mode != "oauth" {
        return;
    }
    let now = util::now_ms();
    let needs_relogin = account_needs_relogin(&account);
    let lowest = account.quota.as_ref().and_then(util::lowest_remaining);
    let low = lowest.is_some_and(|value| value <= settings.low_quota_threshold);
    if !needs_relogin && !low {
        return;
    }
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        let last = mon.low_notify.get(&account.id).copied().unwrap_or(0);
        if now - last < LOW_NOTIFY_COOLDOWN_MS {
            return;
        }
        mon.low_notify.insert(account.id.clone(), now);
    }
    let (tone, title, detail) = if needs_relogin {
        (
            "error",
            "账户需要重新登录",
            format!(
                "{} 的登录已失效，请重新授权后同步额度。",
                service::display_name(&account)
            ),
        )
    } else {
        (
            "warn",
            "额度偏低",
            format!(
                "{} 最低剩余 {:.0}%，已低于阈值 {:.0}%。",
                service::display_name(&account),
                lowest.unwrap_or(0.0),
                settings.low_quota_threshold
            ),
        )
    };
    let _ = app.emit(
        EVENT_NOTIFY,
        AppNotification {
            tone: tone.into(),
            title: title.into(),
            detail,
            at: util::now_iso(),
        },
    );
}
