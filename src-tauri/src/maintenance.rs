//! Shared operation gate and event names. The scheduler never holds a mutex across await.

use std::collections::HashMap;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, Weak};
type QueryLock = tokio::sync::Mutex<()>;
use tokio::sync::RwLock;
use tokio::sync::RwLockReadGuard;
use tokio::sync::RwLockWriteGuard;

mod activity;
mod monitor;
mod network;
mod quota_guard;
mod refresh_jobs;
mod schedule;
mod scheduler;
#[cfg(test)]
mod tests;
mod window_start;

pub use monitor::*;
pub(crate) use quota_guard::auto_eligible;
pub use refresh_jobs::{preflight, refresh_accounts, switch};
pub use scheduler::start;

pub const EVENT_SNAPSHOT: &str = "vault://snapshot";
pub const EVENT_MONITOR: &str = "vault://monitor";
pub const EVENT_AUTO_SWITCH: &str = "vault://auto-switch";
pub const EVENT_SWITCH_PROGRESS: &str = "vault://switch-progress";
pub const EVENT_NOTIFY: &str = "vault://notify";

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
    handoff: bool,
    log_signature: Option<(i64, u64)>,
    rollout_signature: u64,
    last_activity_ms: i64,
    last_monitor_emit: i64,
    last_guard_check: i64,
    window_status: HashMap<String, window_start::Progress>,
    failures: HashMap<String, u32>,
    window_running: Option<String>,
    window_queue: std::collections::VecDeque<String>,
    window_recheck: HashSet<String>,
    durations: Vec<u64>,
    low_notify: HashMap<String, i64>,
    network: network::GuardState,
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

impl MonitorState {
    fn record_result(&mut self, id: &str, result: &Result<(), String>) {
        match result {
            Ok(()) => {
                self.errors.remove(id);
                self.failures.remove(id);
            }
            Err(error) => {
                let failures = self.failures.entry(id.to_owned()).or_default();
                *failures = (*failures + 1).min(5);
                self.errors.insert(id.to_owned(), error.clone());
                self.last_error = Some(error.clone());
            }
        }
    }
}
#[derive(Clone)]
struct AutoSwitchMemory {
    at_ms: i64,
}

pub struct Maintenance {
    /// Wakes the heartbeat immediately after a settings change or manual refresh.
    pub wake: tokio::sync::Notify,
    gate: RwLock<()>,
    queries: Mutex<HashMap<String, Weak<QueryLock>>>,
    monitor: Mutex<MonitorState>,
    last_auto_switch: Mutex<Option<AutoSwitchMemory>>,
}

impl Maintenance {
    pub fn new() -> Self {
        Self {
            wake: tokio::sync::Notify::new(),
            gate: RwLock::new(()),
            queries: Mutex::default(),
            monitor: Mutex::new(MonitorState::default()),
            last_auto_switch: Mutex::new(None),
        }
    }

    // Lock before reading tokens. Another query may have already rotated the secret.
    pub(crate) async fn query(&self, id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let gate = {
            let mut queries = self.queries.lock().unwrap();
            queries.retain(|_, lock| lock.strong_count() > 0);
            let entry = queries.entry(id.into()).or_default();
            entry.upgrade().unwrap_or_else(|| {
                let lock = Arc::new(QueryLock::default());
                *entry = Arc::downgrade(&lock);
                lock
            })
        };
        gate.lock_owned().await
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

    pub async fn wait_for_switch(&self) -> Result<RwLockWriteGuard<'_, ()>, String> {
        tokio::time::timeout(std::time::Duration::from_secs(5), self.gate.write())
            .await
            .map_err(|_| "同步尚未完成，请稍后重试。".into())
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
