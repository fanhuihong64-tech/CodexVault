use super::{schedule::plan_from_store, EVENT_MONITOR};
use crate::model::MonitorAccountStatus;
use crate::model::MonitorStatus;
use crate::model::QuotaHistory;
use crate::service;
use crate::service::AppState;
use crate::util;
use std::collections::HashMap;
use tauri::AppHandle;
use tauri::Emitter;

const MONITOR_EMIT_INTERVAL_MS: i64 = 8_000;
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
        let live = plan.live(&settings, is_active, mon.codex_running);
        let interval = plan.interval(
            &settings,
            is_active,
            mon.codex_running,
            settings.watches(&plan.id),
        );
        let (name, primary_remaining, secondary_remaining) = infos
            .get(&plan.id)
            .cloned()
            .unwrap_or_else(|| (plan.id.clone(), None, None));
        let progress = mon
            .window_status
            .get(&plan.id)
            .filter(|_| settings.watches(&plan.id));
        list.push(MonitorAccountStatus {
            window_status: progress.map(|p| p.label().into()),
            window_phase: progress.map(|p| p.phase().into()),
            queue_position: progress
                .and_then(|_| mon.window_queue.iter().position(|id| id == &plan.id))
                .map(|index| index + 1),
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
        quota_clock: crate::quota_clock::status(),
        enabled: live_secs > 0 || interval_secs > 0 || settings.start_five_hour,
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

pub(super) fn emit_monitor(app: &AppHandle, state: &AppState, force: bool) {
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
