use super::EVENT_SNAPSHOT;
use crate::process;
use crate::service;
use crate::service::AppState;
use tauri::AppHandle;
use tauri::{Emitter, Manager};

const PROCESS_CACHE_MS: i64 = 5_000;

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

pub(super) async fn sample(app: &AppHandle, state: &AppState, now: i64) -> bool {
    let sample_signals = {
        let mut mon = state.maintenance.monitor.lock().unwrap();
        if mon.last_tick_ms.is_some_and(|previous| now < previous) {
            mon.last_process_check = 0;
            mon.last_activity_ms = 0;
            mon.last_guard_check = 0;
            mon.last_monitor_emit = 0;
            mon.last_attempt.clear();
            mon.next_due.clear();
        }
        mon.tick_count += 1;
        mon.last_tick_ms = Some(now);
        now - mon.last_process_check >= PROCESS_CACHE_MS
    };
    if sample_signals {
        let Ok(_operation) = state.maintenance.operation() else {
            return false;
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
            let _ = app.emit("vault://usage", ());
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

    true
}
