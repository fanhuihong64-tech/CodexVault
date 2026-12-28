//! Background maintenance: the live quota monitor, manual refresh orchestration
//! and the automatic low-quota account guard.
//!
//! The monitor runs on a one-second heartbeat. Every tick it recomputes which
//! accounts are due, refreshes them, and pushes a fresh snapshot to the window
//! over `vault://snapshot`. The active account gets a fast lane while Codex is
//! running so quota numbers stay close to real time.

use crate::model::*;
use crate::netutil;
use crate::process;
use crate::refresh::{self, Mode};
use crate::service::{self, AppState};
use crate::store::{account_needs_relogin, VaultStore};
use crate::switching;
use crate::util;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

pub const EVENT_SNAPSHOT: &str = "vault://snapshot";
pub const EVENT_MONITOR: &str = "vault://monitor";
pub const EVENT_AUTO_SWITCH: &str = "vault://auto-switch";
pub const EVENT_SWITCH_PROGRESS: &str = "vault://switch-progress";
pub const EVENT_NOTIFY: &str = "vault://notify";

/// How often the network guard probes the proxy and Codex reconnect state.
const NETWORK_GUARD_INTERVAL_MS: i64 = 30_000;
/// Minimum spacing between two automatic Codex restarts.
const REPAIR_COOLDOWN_MS: i64 = 5 * 60 * 1000;
/// Reconnect loops after a repair within this window are treated as upstream
/// flapping and no longer restarted automatically.
const REPAIR_WINDOW_MS: i64 = 10 * 60 * 1000;
const MAX_REPAIRS_PER_WINDOW: usize = 2;
const PROXY_RESTART_COOLDOWN_MS: i64 = 10 * 60 * 1000;
const PROXY_RESTART_WINDOW_MS: i64 = 60 * 60 * 1000;
const MAX_PROXY_RESTARTS_PER_HOUR: usize = 3;
const LOW_NOTIFY_COOLDOWN_MS: i64 = 30 * 60 * 1000;

/// Minimum spacing between two usage reads for one account, even when the
/// manual refresh is hammered. Token renewal happens inside the same job.
const REFRESH_FLOOR_SECS: u32 = 15;
const AUTO_SWITCH_COOLDOWN_MS: i64 = 5 * 60 * 1000;
const MONITOR_EMIT_INTERVAL_MS: i64 = 8_000;
const PROCESS_CACHE_MS: i64 = 5_000;
/// A Codex log write this recent means a turn is in flight right now.
const ACTIVITY_WINDOW_MS: i64 = 12_000;
/// Floor between two activity-triggered quota reads.
const ACTIVITY_MIN_MS: i64 = 25_000;

#[derive(Default)]
struct MonitorState {
    tick_count: u64,
    last_tick_ms: Option<i64>,
    last_refresh_at: Option<String>,
    last_refresh_duration_ms: Option<u64>,
    last_error: Option<String>,
    revision: u64,
    in_flight: HashSet<String>,
    last_attempt: HashMap<String, i64>,
    next_due: HashMap<String, i64>,
    errors: HashMap<String, String>,
    last_process_check: i64,
    codex_running: bool,
    log_signature: Option<(i64, u64)>,
    rollout_signature: u64,
    last_activity_ms: i64,
    last_monitor_emit: i64,
    durations: Vec<u64>,
    low_notify: HashMap<String, i64>,
    last_network_check: i64,
    reconnect_streak: u32,
    last_repair_ms: i64,
    repair_times: Vec<i64>,
    last_proxy_restart_ms: i64,
    proxy_restart_times: Vec<i64>,
}

impl MonitorState {
    fn record_duration(&mut self, duration_ms: u64) {
        self.durations.push(duration_ms);
        if self.durations.len() > 24 {
            let keep = self.durations.len() - 24;
            self.durations.drain(..keep);
        }
    }
}

fn file_mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// Cheap activity signature over the Codex log sources: latest write time plus
/// total size. A change means Codex just produced a turn or a reconnect event.
fn codex_log_signature() -> (i64, u64) {
    let mut latest = 0i64;
    let mut size = 0u64;
    let mut scan = |path: &std::path::Path| {
        let Ok(meta) = std::fs::metadata(path) else {
            return;
        };
        if meta.is_file() {
            latest = latest.max(file_mtime_ms(&meta));
            size = size.wrapping_add(meta.len());
        } else if meta.is_dir() {
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_file() {
                            latest = latest.max(file_mtime_ms(&meta));
                            size = size.wrapping_add(meta.len());
                        }
                    }
                }
            }
        }
    };
    for source in crate::diagnostics::log_sources() {
        scan(std::path::Path::new(&source.path));
    }
    (latest, size)
}

#[derive(Clone)]
struct AutoSwitchMemory {
    from_id: String,
    signature: String,
    at_ms: i64,
}

pub struct Maintenance {
    /// Wakes the heartbeat immediately after a settings change or manual refresh.
    pub wake: tokio::sync::Notify,
    gate: RwLock<()>,
    monitor: Mutex<MonitorState>,
    last_auto_switch: Mutex<Option<AutoSwitchMemory>>,
}

impl Maintenance {
    pub fn new() -> Self {
        Self {
            wake: tokio::sync::Notify::new(),
            gate: RwLock::new(()),
            monitor: Mutex::new(MonitorState::default()),
            last_auto_switch: Mutex::new(None),
        }
    }

    pub fn is_switching(&self) -> bool {
        self.gate.try_read().is_err()
    }

    /// Concurrent reads and refreshes exclude the entire account switch.
    /// Admission is atomic; the guard can be held across async work.
    pub fn operation(&self) -> Result<RwLockReadGuard<'_, ()>, String> {
        self.gate
            .try_read()
            .map_err(|_| "正在切换账户，请稍候。".into())
    }

    pub fn begin_switch(&self) -> Result<RwLockWriteGuard<'_, ()>, String> {
        self.gate
            .try_write()
            .map_err(|_| "其他操作正在进行，请稍后再切换账户。".into())
    }

    fn touch(&self, id: &str, at_ms: i64) {
        let mut mon = self.monitor.lock().unwrap();
        mon.last_attempt.insert(id.to_string(), at_ms);
    }

    fn note_revision(&self, revision: u64) {
        self.monitor.lock().unwrap().revision = revision;
    }
}

impl Default for Maintenance {
    fn default() -> Self {
        Self::new()
    }
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Let the webview attach its event listeners before the first push.
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let state = app.state::<AppState>();
        emit_monitor(&app, &state, true);
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(1)) => {}
                _ = state.maintenance.wake.notified() => {}
            }
            run_tick(&app, &state).await;
        }
    });
}

struct AccountPlan {
    id: String,
    auth_mode: String,
    status: String,
}

fn plan_from_store(store: &VaultStore) -> (Settings, Option<String>, Vec<AccountPlan>) {
    (
        store.settings.clone(),
        store.active_account_id.clone(),
        store
            .accounts
            .iter()
            .map(|a| AccountPlan {
                id: a.id.clone(),
                auth_mode: a.auth_mode.clone(),
                status: a.status.clone(),
            })
            .collect(),
    )
}

fn effective_interval(settings: &Settings, live: bool) -> u32 {
    let slow = settings.refresh_interval_min.saturating_mul(60);
    // Turning the fast lane off must not disable background refreshes for the
    // active account; it simply falls back to the regular interval.
    if live && settings.live_refresh_secs > 0 {
        settings.live_refresh_secs
    } else {
        slow
    }
}

async fn run_tick(app: &AppHandle, state: &AppState) {
    let now = util::now_ms();
    let (settings, active_id, accounts) = {
        let store = state.store.lock().unwrap();
        plan_from_store(&store)
    };
    let sample_signals = {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        mon.tick_count += 1;
        mon.last_tick_ms = Some(now);
        now - mon.last_process_check >= PROCESS_CACHE_MS
    };
    if sample_signals {
        let Ok(_operation) = state.maintenance.operation() else {
            return;
        };
        // Process enumeration and log stat both hit the filesystem; sample them
        // without holding the monitor lock.
        let running = process::detect_codex_processes().running;
        let signature = codex_log_signature();
        let rollout_sig =
            crate::fusion::rollout_signature(&crate::codex_home::resolve_shared_codex_home());
        let rollout_changed = {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            if mon.codex_running
                && mon
                    .log_signature
                    .is_some_and(|previous| previous != signature)
            {
                mon.last_activity_ms = now;
            }
            mon.codex_running = running;
            mon.log_signature = Some(signature);
            mon.last_process_check = now;
            let changed = mon.rollout_signature != rollout_sig;
            mon.rollout_signature = rollout_sig;
            changed
        };
        let mut vault_dirty = false;
        if rollout_changed {
            // Codex writes a `rate_limits` snapshot after every turn; fuse it into
            // the vault so quota stays fresh without waiting for the API poll.
            let app_for_sync = app.clone();
            let sync = tauri::async_runtime::spawn_blocking(move || {
                let state = app_for_sync.state::<AppState>();
                crate::fusion::sync_quota(&state)
            })
            .await
            .unwrap_or_default();
            vault_dirty |= !sync.updated.is_empty();
        }
        // Codex may rotate auth.json itself; keep the vault in lockstep.
        if crate::login::pull_local_rotation(state) {
            vault_dirty = true;
        }
        if vault_dirty {
            let snapshot = service::get_snapshot_inner(state);
            state.maintenance.note_revision(snapshot.revision);
            let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
        }
    }
    if state.maintenance.is_switching() {
        emit_monitor(app, state, false);
        return;
    }
    maybe_notify_low_quota(app, state);
    run_network_guard(app, state, now).await;
    let codex_running = state.maintenance.monitor.lock().unwrap().codex_running;
    let mut due = Vec::new();
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        let mut keep = HashSet::new();
        for account in &accounts {
            if account.auth_mode != "oauth" {
                continue;
            }
            keep.insert(account.id.clone());
            let is_active = active_id.as_deref() == Some(account.id.as_str());
            let live = is_active
                && codex_running
                && settings.live_refresh_secs > 0
                && account.status != "reauth";
            let interval = effective_interval(&settings, live).max(REFRESH_FLOOR_SECS);
            // Never schedule quota reads when both lanes are off (manual only).
            if effective_interval(&settings, live) == 0 {
                mon.next_due.remove(&account.id);
                continue;
            }
            let interval = if mon.errors.contains_key(&account.id) {
                interval.saturating_mul(2).min(900)
            } else {
                interval
            };
            let last = mon.last_attempt.get(&account.id).copied().unwrap_or(0);
            let next = last + i64::from(interval) * 1000;
            mon.next_due.insert(account.id.clone(), next);
            // Codex is actively producing turns: read the quota again without
            // waiting for the full interval, debounced so a long turn does not
            // hammer the usage endpoint.
            let recently_active = is_active
                && mon.codex_running
                && settings.live_refresh_secs > 0
                && now - mon.last_activity_ms <= ACTIVITY_WINDOW_MS;
            let activity_due = recently_active && now - last >= ACTIVITY_MIN_MS;
            if now >= next || activity_due {
                due.push(account.id.clone());
            }
        }
        mon.next_due.retain(|id, _| keep.contains(id));
        mon.last_attempt.retain(|id, _| keep.contains(id));
        mon.errors.retain(|id, _| keep.contains(id));
    }
    if due.is_empty() {
        emit_monitor(app, state, false);
        return;
    }
    let started = Instant::now();
    let mut any_ran = false;
    for id in due {
        // Never rotate tokens while a switch is replacing auth.json.
        let Ok(_operation) = state.maintenance.operation() else {
            break;
        };
        {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            mon.in_flight.insert(id.clone());
            mon.last_attempt.insert(id.clone(), util::now_ms());
        }
        emit_monitor(app, state, true);
        let outcome = refresh::refresh_locked(state, &id, Mode::Background).await;
        {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            mon.in_flight.remove(&id);
            match &outcome {
                Ok(()) => {
                    mon.errors.remove(&id);
                }
                Err(err) => {
                    mon.errors.insert(id.clone(), err.clone());
                    mon.last_error = Some(err.clone());
                }
            }
        }
        any_ran = true;
    }
    let snapshot = service::get_snapshot_inner(state);
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        let duration = started.elapsed().as_millis() as u64;
        mon.revision = snapshot.revision;
        mon.last_refresh_at = Some(util::now_iso());
        mon.last_refresh_duration_ms = Some(duration);
        mon.record_duration(duration);
    }
    maybe_notify_low_quota(app, state);
    let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
    if any_ran {
        if let Some(outcome) = enforce_quota_guard(app, state).await {
            let _ = app.emit(EVENT_AUTO_SWITCH, &outcome);
        }
    }
    emit_monitor(app, state, true);
}

fn build_monitor_status(state: &AppState) -> MonitorStatus {
    // Read the vault first, then the monitor state, so no lock is ever taken
    // while another one is held.
    let (settings, active_id, accounts, infos) = {
        let store = state.store.lock().unwrap();
        let (settings, active_id, accounts) = plan_from_store(&store);
        let infos: HashMap<String, (String, Option<f64>, Option<f64>)> = store
            .accounts
            .iter()
            .map(|a| {
                let quota = a.quota.as_ref();
                (
                    a.id.clone(),
                    (
                        service::display_name(a),
                        quota.and_then(|q| q.primary.as_ref().map(|w| w.remaining_percent)),
                        quota.and_then(|q| q.secondary.as_ref().map(|w| w.remaining_percent)),
                    ),
                )
            })
            .collect();
        (settings, active_id, accounts, infos)
    };
    let mon = state.maintenance.monitor.lock().unwrap();
    let live_secs = settings.live_refresh_secs;
    let interval_secs = settings.refresh_interval_min.saturating_mul(60);
    let mut list = Vec::new();
    for plan in &accounts {
        if plan.auth_mode != "oauth" {
            continue;
        }
        let is_active = active_id.as_deref() == Some(plan.id.as_str());
        let live = is_active && mon.codex_running && live_secs > 0 && plan.status != "reauth";
        let interval = effective_interval(&settings, live);
        let (name, primary_remaining, secondary_remaining) = infos
            .get(&plan.id)
            .cloned()
            .unwrap_or_else(|| (plan.id.clone(), None, None));
        list.push(MonitorAccountStatus {
            id: plan.id.clone(),
            name,
            live,
            in_flight: mon.in_flight.contains(&plan.id),
            last_attempt_at: mon
                .last_attempt
                .get(&plan.id)
                .copied()
                .map(util::date_from_ms),
            next_refresh_at: mon
                .next_due
                .get(&plan.id)
                .filter(|next| **next > 0)
                .copied()
                .map(util::date_from_ms),
            interval_secs: (interval > 0).then_some(interval),
            primary_remaining,
            secondary_remaining,
            last_error: mon.errors.get(&plan.id).cloned(),
        });
    }
    MonitorStatus {
        enabled: live_secs > 0 || interval_secs > 0,
        running: !mon.in_flight.is_empty(),
        codex_running: mon.codex_running,
        active_account_id: active_id,
        live_interval_secs: live_secs,
        interval_secs,
        tick_count: mon.tick_count,
        revision: mon.revision,
        last_tick_at: mon.last_tick_ms.map(util::date_from_ms),
        last_refresh_at: mon.last_refresh_at.clone(),
        last_refresh_duration_ms: mon.last_refresh_duration_ms,
        recent_durations_ms: mon.durations.clone(),
        last_activity_at: (mon.last_activity_ms > 0)
            .then(|| util::date_from_ms(mon.last_activity_ms)),
        last_error: mon.last_error.clone(),
        accounts: list,
    }
}

#[tauri::command]
pub fn monitor_status(state: tauri::State<'_, AppState>) -> MonitorStatus {
    build_monitor_status(&state)
}

#[tauri::command]
pub fn quota_history(state: tauri::State<'_, AppState>, account_id: String) -> QuotaHistory {
    crate::quota_history::read(&state.data_dir, &account_id, 120)
}

fn emit_monitor(app: &AppHandle, state: &AppState, force: bool) {
    let now = util::now_ms();
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        if !force && now - mon.last_monitor_emit < MONITOR_EMIT_INTERVAL_MS {
            return;
        }
        mon.last_monitor_emit = now;
    }
    let status = build_monitor_status(state);
    let _ = app.emit(EVENT_MONITOR, &status);
}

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
    let mut last_error = None;
    {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        for (id, result) in &outcomes {
            match result {
                Ok(()) => {
                    mon.errors.remove(id);
                }
                Err(err) => {
                    mon.errors.insert(id.clone(), err.clone());
                    last_error = Some(err.clone());
                }
            }
        }
        if last_error.is_some() {
            mon.last_error = last_error;
        }
    }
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

fn low_windows(account: &StoredAccount, threshold: f64) -> Vec<QuotaWindow> {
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

fn pick_backup(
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
async fn enforce_quota_guard(app: &AppHandle, state: &AppState) -> Option<AutoSwitchOutcome> {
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
    let Some(current) = accounts.iter().find(|a| a.id == active_id) else {
        return None;
    };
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
    match switching::switch(app, &backup.id, "", Some(&active_id), "auto-quota").await {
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
fn maybe_notify_low_quota(app: &AppHandle, state: &AppState) {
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

/// Self-adjusting network guard: captures the proxy owner, restarts a dead
/// proxy when enabled, and restarts Codex with the proxy environment when a
/// reconnect loop persists after a healthy proxy probe.
async fn run_network_guard(app: &AppHandle, state: &AppState, now: i64) {
    let settings = state.store.lock().unwrap().settings.clone();
    if !settings.auto_repair_codex_network && !settings.auto_restart_proxy {
        return;
    }
    let due = {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        if now - mon.last_network_check < NETWORK_GUARD_INTERVAL_MS {
            false
        } else {
            mon.last_network_check = now;
            true
        }
    };
    if !due {
        return;
    }
    let Some(proxy) = netutil::detect_system_proxy() else {
        return;
    };
    let listening = netutil::check_tcp_reachable(Some(&proxy.url), 1200);
    if listening {
        if settings.auto_restart_proxy {
            // Remember the process behind the port while it is healthy.
            let data_dir = state.data_dir.clone();
            let url = proxy.url.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::proxy_guard::capture_owner(&data_dir, &url)
            })
            .await;
        }
        if !settings.auto_repair_codex_network {
            return;
        }
        let codex_running = state.maintenance.monitor.lock().unwrap().codex_running;
        if !codex_running {
            return;
        }
        let reconnect = crate::diagnostics::read_reconnect(&state.data_dir);
        // Only a reconnect recorded in the last 10 minutes describes the current
        // Codex run; an old log entry must not trigger a restart.
        let reconnect_recent = reconnect.active
            && reconnect
                .last_at
                .as_deref()
                .and_then(|value| util::parse_iso_ms(Some(value)))
                .is_some_and(|at| now - at <= 10 * 60_000);
        if !reconnect_recent {
            state.maintenance.monitor.lock().unwrap().reconnect_streak = 0;
            return;
        }
        let should_repair = {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            mon.reconnect_streak += 1;
            mon.repair_times
                .retain(|time| now - *time < REPAIR_WINDOW_MS);
            if mon.reconnect_streak >= 2
                && now - mon.last_repair_ms >= REPAIR_COOLDOWN_MS
                && mon.repair_times.len() < MAX_REPAIRS_PER_WINDOW
            {
                mon.last_repair_ms = now;
                mon.repair_times.push(now);
                mon.reconnect_streak = 0;
                true
            } else {
                false
            }
        };
        if !should_repair {
            return;
        }
        let app_handle = app.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            let state = app_handle.state::<AppState>();
            let _operation = state.maintenance.operation()?;
            service::repair_codex_network_inner(&state)
        })
        .await
        .unwrap_or_else(|_| Err("自动修复任务执行失败。".into()));
        match outcome {
            Ok(result) => {
                let _ = app.emit(
                    EVENT_NOTIFY,
                    AppNotification {
                        tone: "success".into(),
                        title: "已自动修复 Codex 连接".into(),
                        detail: result.message,
                        at: util::now_iso(),
                    },
                );
                let snapshot = service::get_snapshot_inner(state);
                state.maintenance.note_revision(snapshot.revision);
                let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
            }
            Err(err) => {
                let _ = app.emit(
                    EVENT_NOTIFY,
                    AppNotification {
                        tone: "error".into(),
                        title: "自动修复 Codex 连接失败".into(),
                        detail: err,
                        at: util::now_iso(),
                    },
                );
            }
        }
    } else if settings.auto_restart_proxy {
        let should_restart = {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            mon.proxy_restart_times
                .retain(|time| now - *time < PROXY_RESTART_WINDOW_MS);
            if now - mon.last_proxy_restart_ms >= PROXY_RESTART_COOLDOWN_MS
                && mon.proxy_restart_times.len() < MAX_PROXY_RESTARTS_PER_HOUR
            {
                mon.last_proxy_restart_ms = now;
                mon.proxy_restart_times.push(now);
                true
            } else {
                false
            }
        };
        if !should_restart {
            return;
        }
        let data_dir = state.data_dir.clone();
        let url = proxy.url.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            crate::proxy_guard::restart(&data_dir, &url)
        })
        .await
        .unwrap_or_else(|_| Err("自动重启代理任务执行失败。".into()));
        let (tone, title, detail) = match outcome {
            Ok(message) => ("success", "已自动重启代理", message),
            Err(message) => ("warn", "自动重启代理未完成", message),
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
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str, remaining: f64) -> StoredAccount {
        StoredAccount {
            id: id.into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            quota: Some(QuotaSnapshot {
                primary: Some(QuotaWindow {
                    kind: "primary".into(),
                    label: "5h".into(),
                    used_percent: 100.0 - remaining,
                    remaining_percent: remaining,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    #[test]
    fn switching_and_updates_are_mutually_exclusive() {
        let state = Maintenance::new();
        let a = state.operation().unwrap();
        let b = state.operation().unwrap();
        assert!(state.begin_switch().is_err());
        drop(a);
        assert!(state.begin_switch().is_err());
        drop(b);
        let guard = state.begin_switch().unwrap();
        assert!(state.operation().is_err());
        assert!(state.begin_switch().is_err());
        drop(guard);
        assert!(state.operation().is_ok());
    }

    #[test]
    fn backup_picker_skips_low_exhausted_relogin_and_api_accounts() {
        let mut relogin = account("relogin", 90.0);
        relogin.status = "reauth".into();
        let mut exhausted = account("exhausted", 0.0);
        exhausted.quota.as_mut().unwrap().limit_reached = true;
        let api = StoredAccount {
            id: "api".into(),
            auth_mode: "api_key".into(),
            status: "ok".into(),
            ..Default::default()
        };
        let accounts = vec![
            account("active", 10.0),
            account("mid", 40.0),
            account("best", 80.0),
            relogin,
            exhausted,
            api,
        ];
        assert_eq!(pick_backup(&accounts, "active", 15.0).unwrap().id, "best");
        assert!(pick_backup(&accounts, "active", 85.0).is_none());
    }

    #[test]
    fn low_windows_cover_threshold_and_limit_reached() {
        let mut target = account("a", 20.0);
        assert!(low_windows(&target, 15.0).is_empty());
        target
            .quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .remaining_percent = 12.0;
        assert_eq!(low_windows(&target, 15.0).len(), 1);
        target
            .quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .limit_reached = Some(true);
        assert_eq!(low_windows(&target, 15.0).len(), 1);
    }

    #[test]
    fn the_fast_lane_only_applies_when_live_refresh_is_enabled() {
        let mut settings = Settings::default();
        assert_eq!(settings.live_refresh_secs, 60);
        assert_eq!(effective_interval(&settings, true), 60);
        assert_eq!(effective_interval(&settings, false), 300);
        settings.live_refresh_secs = 0;
        assert_eq!(effective_interval(&settings, true), 300);
    }
}
