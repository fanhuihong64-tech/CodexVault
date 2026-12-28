//! Combine bounded local Codex rollouts and thread metadata. Only quota_sync writes to the vault.

mod cache;
mod forecast;
mod insights;
mod overview;
mod parser;
mod quota_sync;
mod sessions;
mod threads;
mod usage;

#[cfg(test)]
mod tests;
use crate::{
    model::{FusionOverview, FusionQuotaSync, StoredAccount},
    service::{self, AppState},
};
pub use cache::{rollout_signature, FusionCache};
pub use overview::overview;
pub(crate) use parser::read_tail;
pub use quota_sync::sync_quota;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::Manager;

pub(crate) fn recent_activity() -> bool {
    let home = crate::codex_home::resolve_shared_codex_home();
    let now = crate::util::now_ms();
    cache::newest_rollout_files(&home, 8)
        .into_iter()
        .any(|(path, mtime, _)| {
            if !path.starts_with(home.join("sessions")) || now - mtime > 15 * 60_000 {
                return false;
            }
            parser::read_tail(&path, 512 * 1024)
                .map(|(tail, truncated)| {
                    crate::continuation::turn_active(&tail, truncated, now - mtime)
                })
                .unwrap_or(true)
        })
}

const MAX_ROLLOUT_FILES: usize = 64;

#[derive(Clone, Default, Serialize, Deserialize)]
struct RolloutSummary {
    session_id: Option<String>,
    account_id: Option<String>,
    user_id: Option<String>,
    cwd: Option<String>,
    originator: Option<String>,
    cli_version: Option<String>,
    source: Option<String>,
    updated_at_ms: i64,
    truncated: bool,
    #[serde(default)]
    estimated: bool,
    usage: Vec<UsageEvent>,
    rates: Vec<RateSample>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct UsageEvent {
    at_ms: i64,
    model: Option<String>,
    input: u64,
    cached: u64,
    output: u64,
    reasoning: u64,
    total: u64,
    thread_id: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct RateSample {
    at_ms: i64,
    plan_type: Option<String>,
    primary_used: Option<f64>,
    primary_window_minutes: Option<f64>,
    primary_resets_at: Option<i64>,
    secondary_used: Option<f64>,
    secondary_window_minutes: Option<f64>,
    secondary_resets_at: Option<i64>,
    credits_has: bool,
    credits_unlimited: bool,
    credits_balance: Option<f64>,
    limit_reached: bool,
}

#[derive(Clone, Default)]
struct ThreadRow {
    id: String,
    title: String,
    model: Option<String>,
    tokens_used: u64,
    cwd: Option<String>,
    git_branch: Option<String>,
    account_id: Option<String>,
    updated_ms: i64,
    archived: bool,
    source: Option<String>,
}

struct Owners<'a> {
    accounts: HashMap<String, Option<&'a StoredAccount>>,
    members: HashMap<(String, String), Option<&'a StoredAccount>>,
    users: HashMap<String, &'a StoredAccount>,
}
impl<'a> Owners<'a> {
    fn new(accounts: &'a [StoredAccount]) -> Self {
        // A shared workspace can have multiple local profiles. Never pick one by insertion order.
        let mut unique = HashMap::new();
        let mut users = HashMap::new();
        let mut members = HashMap::new();
        for account in accounts {
            if let (Some(id), Some(uid)) = (&account.account_id, &account.user_id) {
                members
                    .entry((id.to_lowercase(), uid.to_lowercase()))
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some(account));
            }
            for (map, key) in [
                (&mut unique, &account.account_id),
                (&mut users, &account.user_id),
            ] {
                if let Some(key) = key.as_deref().filter(|s| !s.trim().is_empty()) {
                    map.entry(key.to_lowercase())
                        .and_modify(|entry| *entry = None)
                        .or_insert(Some(account));
                }
            }
        }
        Self {
            accounts: unique,
            members,
            users: users
                .into_iter()
                .filter_map(|(k, v)| Some((k, v?)))
                .collect(),
        }
    }
    fn resolve(
        &self,
        account_id: Option<&str>,
        user_id: Option<&str>,
    ) -> Option<&'a StoredAccount> {
        // Explicit workspace identity takes precedence. A user can have multiple workspaces.
        if let Some(id) = account_id {
            let key = id.to_lowercase();
            return match self.accounts.get(&key)? {
                Some(owner) => Some(*owner),
                None => self
                    .members
                    .get(&(key, user_id?.to_lowercase()))
                    .copied()
                    .flatten(),
            };
        }
        self.users.get(&user_id?.to_lowercase()).copied()
    }
}
#[derive(Clone, Copy)]
struct Window {
    now: i64,
    start: i64,
    bucket_ms: i64,
    count: usize,
    allow_thread_estimates: bool,
}
impl Window {
    fn new(range_hours: u32, now: i64) -> Self {
        let (bucket_ms, count) = bucket_plan(range_hours);
        Self {
            start: now - bucket_ms * count as i64,
            now,
            bucket_ms,
            count,
            allow_thread_estimates: range_hours > 1,
        }
    }
    fn contains(self, at: i64) -> bool {
        at >= self.start && at <= self.now + 60_000
    }
    fn bucket(self, at: i64) -> usize {
        (((at - self.start) / self.bucket_ms).max(0) as usize).min(self.count - 1)
    }
}
fn bucket_plan(range_hours: u32) -> (i64, usize) {
    match range_hours {
        1 => (60_000, 60),
        0..=26 => (3_600_000, 24),
        27..=200 => (6 * 3_600_000, 28),
        _ => (24 * 3_600_000, 30),
    }
}

#[tauri::command]
pub async fn fusion_sync_quota(app: tauri::AppHandle) -> Result<FusionQuotaSync, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _operation = state.maintenance.operation()?;
        let result = sync_quota(&state);
        if !result.updated.is_empty() {
            let _ = tauri::Emitter::emit(
                &app,
                crate::maintenance::EVENT_SNAPSHOT,
                &service::get_snapshot_inner(&state),
            );
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn fusion_overview(
    app: tauri::AppHandle,
    range_hours: Option<u32>,
    account_id: Option<String>,
) -> FusionOverview {
    let hours = range_hours.unwrap_or(24);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        overview::scoped(
            &state,
            hours,
            &crate::codex_home::resolve_shared_codex_home(),
            account_id.as_deref(),
        )
    })
    .await
    .unwrap_or_default()
}
