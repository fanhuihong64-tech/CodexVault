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
pub use quota_sync::sync_quota;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::Manager;

const MAX_ROLLOUT_FILES: usize = 24;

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
    accounts: HashMap<String, &'a StoredAccount>,
    users: HashMap<String, &'a StoredAccount>,
}
impl<'a> Owners<'a> {
    fn new(accounts: &'a [StoredAccount]) -> Self {
        let account_by_codex: HashMap<String, &StoredAccount> = accounts
            .iter()
            .filter_map(|a| a.account_id.as_ref().map(|id| (id.to_lowercase(), a)))
            .collect();
        let account_by_user: HashMap<String, &StoredAccount> = accounts
            .iter()
            .filter_map(|a| a.user_id.as_ref().map(|id| (id.to_lowercase(), a)))
            .collect();

        Self {
            accounts: account_by_codex,
            users: account_by_user,
        }
    }
    fn resolve(
        &self,
        account_id: Option<&str>,
        user_id: Option<&str>,
    ) -> Option<&'a StoredAccount> {
        account_id
            .and_then(|id| self.accounts.get(&id.to_lowercase()).copied())
            .or_else(|| user_id.and_then(|id| self.users.get(&id.to_lowercase()).copied()))
    }
}
#[derive(Clone, Copy)]
struct Window {
    now: i64,
    start: i64,
    bucket_ms: i64,
    count: usize,
}
impl Window {
    fn new(range_hours: u32, now: i64) -> Self {
        let (bucket_ms, count) = bucket_plan(range_hours);
        Self {
            start: now - bucket_ms * count as i64,
            now,
            bucket_ms,
            count,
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
pub async fn fusion_overview(app: tauri::AppHandle, range_hours: Option<u32>) -> FusionOverview {
    let hours = range_hours.unwrap_or(24);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        overview(&state, hours)
    })
    .await
    .unwrap_or_default()
}
