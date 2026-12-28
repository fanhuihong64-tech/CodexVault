use super::{EVENT_NOTIFY, EVENT_SNAPSHOT};
use crate::model::AppNotification;
use crate::netutil;
use crate::service;
use crate::service::AppState;
use crate::util;
use tauri::AppHandle;
use tauri::{Emitter, Manager};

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

#[derive(Default)]
pub(super) struct GuardState {
    last_network_check: i64,
    reconnect_streak: u32,
    repairs: RestartBudget,
    proxy_restarts: RestartBudget,
}

#[derive(Default)]
struct RestartBudget {
    last_ms: i64,
    attempts: Vec<i64>,
}

impl RestartBudget {
    fn reserve(&mut self, now: i64, cooldown: i64, window: i64, limit: usize) -> bool {
        self.attempts.retain(|time| now - *time < window);
        if now - self.last_ms < cooldown || self.attempts.len() >= limit {
            return false;
        }
        self.last_ms = now;
        self.attempts.push(now);
        true
    }
}

impl GuardState {
    fn repair_due(&mut self, now: i64, recent: bool) -> bool {
        if !recent {
            self.reconnect_streak = 0;
            return false;
        }
        self.reconnect_streak = self.reconnect_streak.saturating_add(1);
        if self.reconnect_streak < 2
            || !self.repairs.reserve(
                now,
                REPAIR_COOLDOWN_MS,
                REPAIR_WINDOW_MS,
                MAX_REPAIRS_PER_WINDOW,
            )
        {
            return false;
        }
        self.reconnect_streak = 0;
        true
    }
}

/// Self-adjusting network guard: captures the proxy owner, restarts a dead
/// proxy when enabled, and restarts Codex with the proxy environment when a
/// reconnect loop persists after a healthy proxy probe.
pub(super) async fn run_network_guard(app: &AppHandle, state: &AppState, now: i64) {
    let settings = state.store.lock().unwrap().settings.clone();
    if !settings.auto_repair_codex_network && !settings.auto_restart_proxy {
        return;
    }
    let due = {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        if now - mon.network.last_network_check < NETWORK_GUARD_INTERVAL_MS {
            false
        } else {
            mon.network.last_network_check = now;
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
        if !codex_running || crate::continuation::busy() {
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
                .is_some_and(|at| (0..=10 * 60_000).contains(&(now - at)));

        let should_repair = state
            .maintenance
            .monitor
            .lock()
            .unwrap()
            .network
            .repair_due(now, reconnect_recent);
        if !should_repair {
            return;
        }
        let app_handle = app.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            let state = app_handle.state::<AppState>();
            let _operation = state.maintenance.begin_switch()?;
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
        let should_restart = state
            .maintenance
            .monitor
            .lock()
            .unwrap()
            .network
            .proxy_restarts
            .reserve(
                now,
                PROXY_RESTART_COOLDOWN_MS,
                PROXY_RESTART_WINDOW_MS,
                MAX_PROXY_RESTARTS_PER_HOUR,
            );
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

    #[test]
    fn only_consecutive_reconnects_can_trigger_a_repair() {
        let mut state = GuardState::default();
        let now = 1_000_000;
        assert!(!state.repair_due(now, true));
        assert!(!state.repair_due(now + 30_000, false));
        assert!(!state.repair_due(now + 60_000, true));
        assert!(state.repair_due(now + 90_000, true));
        assert!(!state.repair_due(now + 120_000, true));
        assert!(!state.repair_due(now + 150_000, true));
        assert!(state.repair_due(now + 90_000 + REPAIR_COOLDOWN_MS, true));
    }

    #[test]
    fn restart_budget_expires_at_the_window_boundary() {
        let mut budget = RestartBudget::default();
        let mut try_at = |time| budget.reserve(time, 10, 100, 2);
        assert!(try_at(100));
        assert!(!try_at(109));
        assert!(try_at(110));
        assert!(!try_at(199));
        assert!(try_at(200));
    }
}
