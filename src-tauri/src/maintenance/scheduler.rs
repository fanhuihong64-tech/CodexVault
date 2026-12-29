use super::{
    activity,
    monitor::emit_monitor,
    network::run_network_guard,
    quota_guard::{enforce_quota_guard, maybe_notify_low_quota},
    schedule::{due_accounts, plan_from_store},
    EVENT_AUTO_SWITCH, EVENT_SNAPSHOT,
};
use crate::refresh;
use crate::refresh::Mode;
use crate::service;
use crate::service::AppState;
use crate::util;
use std::time::Duration;
use std::time::Instant;
use tauri::AppHandle;
use tauri::{Emitter, Manager};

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

async fn run_tick(app: &AppHandle, state: &AppState) {
    #[cfg(windows)]
    if crate::upgrade::requested() {
        if let Ok(_lease) = state.maintenance.begin_switch() {
            let idle = state
                .maintenance
                .monitor
                .lock()
                .unwrap()
                .window_running
                .is_none();
            if idle
                && !crate::isolated::logging_in()
                && !state
                    .store
                    .lock()
                    .unwrap()
                    .resume_point
                    .as_ref()
                    .is_some_and(|p| p.status == "executing")
            {
                crate::QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                app.exit(0);
            }
        }
        return;
    }
    let now = util::now_ms();
    if !activity::sample(app, state, now).await {
        return;
    }
    if state.maintenance.is_switching() {
        emit_monitor(app, state, false);
        return;
    }
    let handoff = crate::continuation::dispatch(app, state);
    state.maintenance.monitor.lock().unwrap().handoff = handoff;
    if !handoff {
        maybe_notify_low_quota(app, state);
        run_network_guard(app, state, now).await;
    }

    let (settings, active_id, accounts) = {
        let store = state.store.lock().unwrap();
        plan_from_store(&store)
    };

    let now = util::now_ms();
    let due = due_accounts(
        &mut state.maintenance.monitor.lock().unwrap(),
        &settings,
        active_id.as_deref(),
        &accounts,
        now,
    );
    if due.is_empty() {
        if !handoff
            && settings.auto_switch_on_low_quota
            && (settings.refresh_interval_min > 0 || settings.live_refresh_secs > 0)
        {
            let check = {
                let mut mon = state.maintenance.monitor.lock().unwrap();
                let check = now - mon.last_guard_check >= 30_000;
                if check {
                    mon.last_guard_check = now;
                }
                check
            };
            if check {
                if let Some(outcome) = enforce_quota_guard(app, state)
                    .await
                    .filter(|o| o.switched || o.reason == "failed")
                {
                    let _ = app.emit(EVENT_AUTO_SWITCH, &outcome);
                }
            }
        }
        emit_monitor(app, state, false);
        return;
    }
    let started = Instant::now();
    let mut any_ran = false;
    for id in due {
        #[cfg(windows)]
        if crate::upgrade::requested() {
            break;
        }
        // Never rotate tokens while a switch is replacing auth.json.
        let Ok(_operation) = state.maintenance.operation() else {
            break;
        };
        {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            if !mon.in_flight.insert(id.clone()) {
                continue;
            }
            mon.next_due.remove(&id);
            mon.window_recheck.remove(&id);
            mon.last_attempt.insert(id.clone(), util::now_ms());
        }
        emit_monitor(app, state, true);
        let outcome = refresh::refresh_locked(state, &id, Mode::Background).await;
        {
            let mut mon = state.maintenance.monitor.lock().unwrap();
            mon.in_flight.remove(&id);
            mon.last_attempt.insert(id.clone(), util::now_ms());

            mon.record_result(&id, &outcome);
        }
        if settings.watches(&id) {
            super::window_start::enqueue(app, state, &id, outcome.is_ok());
        }
        any_ran = true;
    }
    let (latest, active, plans) = plan_from_store(&state.store.lock().unwrap());
    due_accounts(
        &mut state.maintenance.monitor.lock().unwrap(),
        &latest,
        active.as_deref(),
        &plans,
        util::now_ms(),
    );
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
    #[cfg(windows)]
    if crate::upgrade::requested() {
        return;
    }
    if !handoff && any_ran && (settings.refresh_interval_min > 0 || settings.live_refresh_secs > 0)
    {
        state.maintenance.monitor.lock().unwrap().last_guard_check = now;
        if let Some(outcome) = enforce_quota_guard(app, state).await {
            let _ = app.emit(EVENT_AUTO_SWITCH, &outcome);
        }
    }
    emit_monitor(app, state, true);
}
