//! Codex-native data fusion.
//!
//! Codex writes two rich, local data streams that the vault can reuse instead of
//! polling the API:
//!   * `sessions/**/rollout-*.jsonl` — per-response token usage, account
//!     attribution (`session_meta.creator_account_id`) and the `rate_limits`
//!     snapshot Codex receives after each turn.
//!   * `state_5.sqlite` — thread metadata (model, tokens, project, git branch).
//!
//! This module tails recent rollouts (bounded, cached by file signature),
//! fuses the rate-limit snapshots into the vault quota, and aggregates usage
//! by account, model, project and time bucket for the analysis page.

use crate::codex_home;
use crate::model::StoredAccount;
use crate::model::*;
use crate::quota;
use crate::service::{self, AppState};
use crate::store::{account_needs_relogin, AccountPatch, VaultStore};
use crate::util;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::Manager;

const TAIL_BYTES: u64 = 2 * 1024 * 1024;
const HEAD_BYTES: u64 = 96 * 1024;
const MAX_ROLLOUT_FILES: usize = 24;
const MAX_USAGE_EVENTS: usize = 4000;
const MAX_RATE_SAMPLES: usize = 240;
const MAX_SESSIONS: usize = 30;
const PERSIST_USAGE_EVENTS: usize = 800;
const PERSIST_RATE_SAMPLES: usize = 96;

#[derive(Default)]
pub struct FusionCache {
    rollouts: HashMap<PathBuf, CachedRollout>,
    dirty: bool,
}

impl FusionCache {
    /// Loads the persisted parse cache so a restart does not re-read every
    /// rollout file. Signatures are validated on the next scan.
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("logs").join("fusion-cache-v2.json");
        let mut cache = Self::default();
        if let Ok(text) = fs::read_to_string(&path) {
            if let Ok(entries) = serde_json::from_str::<HashMap<String, CachedRollout>>(&text) {
                for (key, value) in entries {
                    cache.rollouts.insert(PathBuf::from(key), value);
                }
            }
        }
        cache
    }

    pub fn persist(&mut self, data_dir: &Path) {
        if !self.dirty {
            return;
        }
        let dir = data_dir.join("logs");
        let _ = fs::create_dir_all(&dir);
        let trimmed: HashMap<String, CachedRollout> = self
            .rollouts
            .iter()
            .map(|(path, entry)| {
                let mut entry = entry.clone();
                if entry.summary.usage.len() > PERSIST_USAGE_EVENTS {
                    let keep = entry.summary.usage.len() - PERSIST_USAGE_EVENTS;
                    entry.summary.usage.drain(..keep);
                }
                if entry.summary.rates.len() > PERSIST_RATE_SAMPLES {
                    let keep = entry.summary.rates.len() - PERSIST_RATE_SAMPLES;
                    entry.summary.rates.drain(..keep);
                }
                (path.to_string_lossy().to_string(), entry)
            })
            .collect();
        if let Ok(text) = serde_json::to_string(&trimmed) {
            let _ = util::atomic_write(&dir.join("fusion-cache-v2.json"), text.as_bytes());
        }
        self.dirty = false;
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct CachedRollout {
    mtime_ms: i64,
    size: u64,
    summary: RolloutSummary,
}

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

// ---------------------------------------------------------------------------
// Rollout scanning
// ---------------------------------------------------------------------------

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

fn newest_rollout_files(codex_home: &Path, limit: usize) -> Vec<(PathBuf, i64, u64)> {
    let mut files = Vec::new();
    let mut visited = 0usize;
    for root in [
        codex_home.join("sessions"),
        codex_home.join("archived_sessions"),
    ] {
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                visited += 1;
                if visited > 20_000 {
                    break;
                }
                let path = entry.path();
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if file_type.is_dir() {
                    stack.push(path);
                } else if file_type.is_file() {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if name.ends_with(".jsonl") {
                        if let Ok(meta) = entry.metadata() {
                            files.push((path, mtime_ms(&meta), meta.len()));
                        }
                    }
                }
            }
        }
    }
    files.sort_by(|left, right| right.1.cmp(&left.1));
    files.truncate(limit.max(1));
    files
}

/// Cheap change detector over the newest rollout files.
pub fn rollout_signature(codex_home: &Path) -> u64 {
    let mut hash = 14_695_981_039_346_656_037u64;
    for (_, mtime, size) in newest_rollout_files(codex_home, 6) {
        hash ^= (mtime as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        hash = hash.rotate_left(9) ^ size;
    }
    hash
}

fn read_head(path: &Path, max_bytes: u64) -> String {
    let Ok(file) = fs::File::open(path) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = file.take(max_bytes).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).to_string()
}

fn read_tail(path: &Path, max_bytes: u64) -> std::io::Result<(String, bool)> {
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let truncated = size > max_bytes;
    let start = if truncated { size - max_bytes } else { 0 };
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((size - start) as usize);
    file.read_to_end(&mut buf)?;
    Ok((String::from_utf8_lossy(&buf).to_string(), truncated))
}

fn apply_meta(summary: &mut RolloutSummary, value: &Value) {
    let payload = value.get("payload").unwrap_or(value);
    let text = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty())
    };
    if let Some(v) = text("session_id").or_else(|| text("id")) {
        summary.session_id = Some(v);
    }
    if let Some(v) = text("creator_account_id") {
        summary.account_id = Some(v);
    }
    if let Some(v) = text("creator_user_id") {
        summary.user_id = Some(v);
    }
    if let Some(v) = text("cwd") {
        summary.cwd = Some(v);
    }
    if let Some(v) = text("originator") {
        summary.originator = Some(v);
    }
    if let Some(v) = text("cli_version") {
        summary.cli_version = Some(v);
    }
    if let Some(v) = text("source") {
        summary.source = Some(v);
    }
}

fn num_u64(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn num_f64(value: Option<&Value>, key: &str) -> Option<f64> {
    value?.get(key)?.as_f64()
}

fn num_i64(value: Option<&Value>, key: &str) -> Option<i64> {
    let v = value?.get(key)?;
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
}

fn parse_usage(
    summary: &mut RolloutSummary,
    value: &Value,
    at_ms: i64,
    seen: &mut HashSet<String>,
) {
    let Some(payload) = value.get("payload") else {
        return;
    };
    let response_id = payload
        .get("response_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    let Some(usage) = payload.get("usage") else {
        return;
    };
    let key = if response_id.is_empty() {
        format!("{at_ms}:{}", num_u64(usage, "total_tokens"))
    } else {
        response_id.to_string()
    };
    if !seen.insert(key) {
        return;
    }
    let input = num_u64(usage, "input_tokens");
    let output = num_u64(usage, "output_tokens");
    let total = usage
        .get("total_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(input + output);
    summary.usage.push(UsageEvent {
        at_ms,
        model: payload
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
        input,
        cached: num_u64(usage, "cached_input_tokens"),
        output,
        reasoning: num_u64(usage, "reasoning_output_tokens"),
        total,
        thread_id: payload
            .get("thread_id")
            .and_then(Value::as_str)
            .map(str::to_string),
    });
}

fn parse_rate(summary: &mut RolloutSummary, value: &Value, at_ms: i64) {
    let Some(rl) = value.pointer("/payload/rate_limits") else {
        return;
    };
    // A model-specific pool is not the account-wide Codex quota.
    if rl
        .get("limit_id")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.is_empty() && id != "codex")
    {
        return;
    }
    let plan_type = rl
        .get("plan_type")
        .and_then(Value::as_str)
        .map(str::to_string);
    let primary = rl.get("primary").filter(|v| !v.is_null());
    let secondary = rl.get("secondary").filter(|v| !v.is_null());
    let primary_used = num_f64(primary, "used_percent");
    let secondary_used = num_f64(secondary, "used_percent");
    // Newer builds emit a "premium" limit with null windows; keep the sample
    // out of quota updates, but remember the plan type.
    if primary_used.is_none() && secondary_used.is_none() {
        return;
    }
    let credits = rl.get("credits");
    let balance = credits
        .and_then(|c| c.get("balance"))
        .and_then(|b| match b {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.trim().parse::<f64>().ok(),
            _ => None,
        });
    let limit_reached = primary_used.is_some_and(|v| v >= 100.0)
        || secondary_used.is_some_and(|v| v >= 100.0)
        || rl
            .get("rate_limit_reached_type")
            .is_some_and(|v| !v.is_null());
    summary.rates.push(RateSample {
        at_ms,
        plan_type,
        primary_used,
        primary_window_minutes: num_f64(primary, "window_minutes"),
        primary_resets_at: num_i64(primary, "resets_at"),
        secondary_used,
        secondary_window_minutes: num_f64(secondary, "window_minutes"),
        secondary_resets_at: num_i64(secondary, "resets_at"),
        credits_has: credits
            .and_then(|c| c.get("has_credits"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        credits_unlimited: credits
            .and_then(|c| c.get("unlimited"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        credits_balance: balance,
        limit_reached,
    });
}

fn parse_rollout(path: &Path, mtime: i64, size: u64) -> RolloutSummary {
    let mut summary = RolloutSummary {
        updated_at_ms: mtime,
        ..Default::default()
    };
    let head = read_head(path, HEAD_BYTES);
    if let Some(first) = head.lines().next() {
        if first.contains("session_meta") {
            if let Ok(value) = serde_json::from_str::<Value>(first) {
                apply_meta(&mut summary, &value);
            }
        }
    }
    let Ok((tail, truncated)) = read_tail(path, TAIL_BYTES) else {
        return summary;
    };
    summary.truncated = truncated;
    let mut seen_usage = HashSet::new();
    let mut current_model: Option<String> = None;
    let mut lines = tail.lines();
    if truncated {
        // The first line of a tail slice is usually cut in half.
        lines.next();
    }
    for line in lines {
        if line.len() < 24 {
            continue;
        }
        if !line.contains("token_usage_record")
            && !line.contains("token_count")
            && !line.contains("session_meta")
            && !line.contains("turn_context")
        {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        let at_ms = util::parse_iso_ms(value.get("timestamp").and_then(Value::as_str)).unwrap_or(0);
        match kind {
            "session_meta" => apply_meta(&mut summary, &value),
            "turn_context" => {
                if let Some(model) = value.pointer("/payload/model").and_then(Value::as_str) {
                    current_model = Some(model.to_string());
                }
            }
            "token_usage_record" => {
                if at_ms > 0 {
                    let before = summary.usage.len();
                    parse_usage(&mut summary, &value, at_ms, &mut seen_usage);
                    if summary.usage.len() > before
                        && summary.usage.last().is_some_and(|e| e.model.is_none())
                    {
                        if let Some(model) = &current_model {
                            if let Some(last) = summary.usage.last_mut() {
                                last.model = Some(model.clone());
                            }
                        }
                    }
                }
            }
            "event_msg" => {
                if value.pointer("/payload/type").and_then(Value::as_str) == Some("token_count")
                    && at_ms > 0
                {
                    parse_rate(&mut summary, &value, at_ms);
                }
            }
            _ => {}
        }
    }
    summary.usage.sort_by_key(|event| event.at_ms);
    if summary.usage.len() > MAX_USAGE_EVENTS {
        let keep = summary.usage.len() - MAX_USAGE_EVENTS;
        summary.usage.drain(..keep);
    }
    summary.rates.sort_by_key(|sample| sample.at_ms);
    if summary.rates.len() > MAX_RATE_SAMPLES {
        let keep = summary.rates.len() - MAX_RATE_SAMPLES;
        summary.rates.drain(..keep);
    }
    if summary.updated_at_ms <= 0 {
        summary.updated_at_ms = mtime.max(size as i64);
    }
    summary
}

fn scan_rollouts(
    codex_home: &Path,
    cache: &mut FusionCache,
    max_files: usize,
) -> Vec<RolloutSummary> {
    let files = newest_rollout_files(codex_home, max_files);
    let mut out = Vec::new();
    for (path, mtime, size) in &files {
        if let Some(cached) = cache.rollouts.get(path) {
            if cached.mtime_ms == *mtime && cached.size == *size {
                out.push(cached.summary.clone());
                continue;
            }
        }
        let summary = parse_rollout(path, *mtime, *size);
        cache.rollouts.insert(
            path.clone(),
            CachedRollout {
                mtime_ms: *mtime,
                size: *size,
                summary: summary.clone(),
            },
        );
        cache.dirty = true;
        out.push(summary);
    }
    let keep: HashSet<&PathBuf> = files.iter().map(|(path, _, _)| path).collect();
    let before = cache.rollouts.len();
    // A fast quota pass only visits eight files; keep the wider analysis
    // cache warm instead of evicting sixteen unchanged entries every tick.
    if max_files >= MAX_ROLLOUT_FILES || before > MAX_ROLLOUT_FILES * 2 {
        cache.rollouts.retain(|path, _| keep.contains(path));
    }
    if cache.rollouts.len() != before {
        cache.dirty = true;
    }
    out
}

// ---------------------------------------------------------------------------
// Quota fusion (Codex rate_limits -> vault)
// ---------------------------------------------------------------------------

fn window(kind: &str, used: f64, minutes: Option<f64>, resets_at: Option<i64>) -> QuotaWindow {
    let seconds = minutes.filter(|m| *m > 0.0).map(|m| m * 60.0);
    QuotaWindow {
        kind: kind.to_string(),
        label: quota::window_label(seconds, kind),
        used_percent: used,
        remaining_percent: (100.0 - used).clamp(0.0, 100.0),
        window_seconds: seconds,
        resets_at: resets_at.map(|secs| util::date_from_ms(secs.saturating_mul(1000))),
        limit_reached: Some(used >= 100.0),
    }
}

fn rate_to_quota(sample: &RateSample, at_ms: i64) -> Option<QuotaSnapshot> {
    let primary = sample.primary_used.map(|used| {
        window(
            "primary",
            used,
            sample.primary_window_minutes,
            sample.primary_resets_at,
        )
    });
    let secondary = sample.secondary_used.map(|used| {
        window(
            "secondary",
            used,
            sample.secondary_window_minutes,
            sample.secondary_resets_at,
        )
    });
    if primary.is_none() && secondary.is_none() {
        return None;
    }
    let credits =
        if sample.credits_has || sample.credits_unlimited || sample.credits_balance.is_some() {
            Some(CreditsInfo {
                has_credits: sample.credits_has,
                unlimited: sample.credits_unlimited,
                balance: sample.credits_balance,
            })
        } else {
            None
        };
    Some(QuotaSnapshot {
        plan_type: sample.plan_type.clone(),
        primary,
        secondary,
        credits,
        limit_reached: sample.limit_reached,
        fetched_at: util::date_from_ms(at_ms),
        ..Default::default()
    })
}

fn find_account(
    store: &VaultStore,
    account_id: Option<&str>,
    user_id: Option<&str>,
) -> Option<StoredAccount> {
    if let Some(id) = account_id {
        if let Some(account) = store.accounts.iter().find(|a| {
            a.account_id
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case(id))
        }) {
            return Some(account.clone());
        }
    }
    if let Some(uid) = user_id {
        if let Some(account) = store.accounts.iter().find(|a| {
            a.user_id
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case(uid))
        }) {
            return Some(account.clone());
        }
    }
    // Only fall back to the active account when the session carries no identity.
    if account_id.is_none() && user_id.is_none() {
        return store
            .active_account_id
            .as_ref()
            .and_then(|id| store.get_account(id));
    }
    None
}

/// Fuses the newest Codex `rate_limits` snapshots into the vault. Returns only
/// the accounts whose cached quota actually advanced.
pub fn sync_quota(state: &AppState) -> FusionQuotaSync {
    sync_quota_at(state, &codex_home::resolve_shared_codex_home())
}

fn sync_quota_at(state: &AppState, codex_home: &Path) -> FusionQuotaSync {
    let summaries = {
        let mut cache = state.fusion.lock().unwrap();
        let list = scan_rollouts(codex_home, &mut cache, 8);
        cache.persist(&state.data_dir);
        list
    };
    let mut store = state.store.lock().unwrap();
    let data_dir = store.data_dir.clone();

    let mut snapshots = 0u32;
    let mut last_sample_at: Option<i64> = None;
    let mut latest: HashMap<String, (&RolloutSummary, &RateSample)> = HashMap::new();
    for summary in &summaries {
        let sample = summary
            .rates
            .iter()
            .filter(|r| r.primary_used.is_some() || r.secondary_used.is_some())
            .max_by_key(|r| r.at_ms);
        let Some(sample) = sample else { continue };
        snapshots += 1;
        last_sample_at =
            Some(last_sample_at.map_or(sample.at_ms, |current| current.max(sample.at_ms)));
        let Some(account) = find_account(
            &store,
            summary.account_id.as_deref(),
            summary.user_id.as_deref(),
        ) else {
            continue;
        };
        let entry = latest
            .entry(account.id.clone())
            .or_insert((summary, sample));
        if sample.at_ms > entry.1.at_ms {
            *entry = (summary, sample);
        }
    }

    let mut updated = Vec::new();
    for (id, (_summary, sample)) in latest {
        let Some(account) = store.get_account(&id) else {
            continue;
        };
        let existing_ms = account
            .quota
            .as_ref()
            .and_then(|q| util::parse_iso_ms(Some(q.fetched_at.as_str())))
            .unwrap_or(0);
        if sample.at_ms <= existing_ms {
            continue;
        }
        let Some(mut snapshot) = rate_to_quota(sample, sample.at_ms) else {
            continue;
        };
        if let Some(prior) = &account.quota {
            snapshot.additional = prior.additional.clone();
            snapshot.code_review = prior.code_review.clone();
        }
        let at = snapshot.fetched_at.clone();
        let patch = AccountPatch {
            quota: Some(Some(snapshot.clone())),
            plan_type: sample.plan_type.clone().map(Some),
            status: Some("ok".into()),
            status_code: Some(None),
            status_message: Some(None),
            last_synced_at: Some(Some(at.clone())),
            ..Default::default()
        };
        if store.update_account(&id, patch).is_err() {
            continue;
        }
        crate::quota_history::record(
            &data_dir,
            &id,
            &at,
            snapshot.primary.as_ref().map(|w| w.remaining_percent),
            snapshot.secondary.as_ref().map(|w| w.remaining_percent),
        );
        updated.push(FusionQuotaUpdate {
            account_id: id,
            account_name: service::display_name(&account),
            at,
            plan_type: sample.plan_type.clone(),
            primary_used: sample.primary_used,
            secondary_used: sample.secondary_used,
        });
    }
    updated.sort_by(|left, right| right.at.cmp(&left.at));
    FusionQuotaSync {
        checked_at: util::now_iso(),
        scanned: summaries.len() as u32,
        snapshots,
        last_sample_at: last_sample_at.map(util::date_from_ms),
        updated,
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

// ---------------------------------------------------------------------------
// Threads database & config profile
// ---------------------------------------------------------------------------

fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
    let mut out = Vec::new();
    let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({table})")) else {
        return out;
    };
    let Ok(mut rows) = stmt.query([]) else {
        return out;
    };
    while let Ok(Some(row)) = rows.next() {
        if let Ok(name) = row.get::<_, String>(1) {
            out.push(name.to_lowercase());
        }
    }
    out
}

fn sql_text(value: SqlValue) -> Option<String> {
    match value {
        SqlValue::Text(text) if !text.trim().is_empty() => Some(text),
        _ => None,
    }
}

fn sql_i64(value: SqlValue) -> i64 {
    match value {
        SqlValue::Integer(v) => v,
        SqlValue::Real(v) => v as i64,
        SqlValue::Text(text) => text.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn open_db(path: &Path) -> Option<Connection> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() < 100 {
        return None;
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(400));
    Some(conn)
}

fn read_threads(codex_home: &Path, limit: u32) -> (bool, Vec<ThreadRow>) {
    let Some(conn) = codex_home::database(codex_home, "state").and_then(|db| open_db(&db)) else {
        return (false, Vec::new());
    };
    let cols = table_columns(&conn, "threads");
    if cols.is_empty() {
        return (false, Vec::new());
    }
    let has = |name: &str| cols.iter().any(|c| c == name);
    let pick = |name: &str| {
        if has(name) {
            name.to_string()
        } else {
            "NULL".to_string()
        }
    };
    let updated = if has("updated_at_ms") && has("updated_at") {
        "COALESCE(updated_at_ms, updated_at * 1000, 0)"
    } else if has("updated_at_ms") {
        "COALESCE(updated_at_ms, 0)"
    } else if has("updated_at") {
        "COALESCE(updated_at * 1000, 0)"
    } else {
        "0"
    };
    let sql = format!(
        "SELECT {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {} AS updated_ms FROM threads ORDER BY updated_ms DESC LIMIT ?1",
        pick("id"),
        pick("title"),
        pick("name"),
        pick("preview"),
        pick("model"),
        pick("tokens_used"),
        pick("cwd"),
        pick("git_branch"),
        pick("creator_account_id"),
        updated,
        pick("archived"),
        pick("source"),
        pick("cli_version"),
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return (true, Vec::new());
    };
    let Ok(mut rows) = stmt.query([limit as i64]) else {
        return (true, Vec::new());
    };
    let mut out = Vec::new();
    while let Ok(Some(row)) = rows.next() {
        let cell = |index: usize| row.get::<usize, SqlValue>(index).unwrap_or(SqlValue::Null);
        let id = sql_text(cell(0)).unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        let title_raw = sql_text(cell(1));
        let name = sql_text(cell(2));
        let preview = sql_text(cell(3))
            .and_then(|p| p.lines().next().map(|line| line.trim().to_string()))
            .filter(|s| !s.is_empty());
        let title = name
            .or(title_raw)
            .or(preview)
            .unwrap_or_else(|| "未命名任务".into());
        out.push(ThreadRow {
            id,
            title,
            model: sql_text(cell(4)),
            tokens_used: sql_i64(cell(5)).max(0) as u64,
            cwd: sql_text(cell(6)),
            git_branch: sql_text(cell(7)),
            account_id: sql_text(cell(8)),
            updated_ms: sql_i64(cell(9)),
            archived: sql_i64(cell(10)) != 0,
            source: sql_text(cell(11)),
        });
    }
    (true, out)
}

fn normalize_path(raw: &str) -> String {
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(raw).trim();
    stripped
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn read_projects(codex_home: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(conn) = codex_home::database(codex_home, "state").and_then(|db| open_db(&db)) else {
        return map;
    };
    let projects = table_columns(&conn, "projects");
    let roots = table_columns(&conn, "project_roots");
    if !projects.contains(&"id".to_string())
        || !projects.contains(&"name".to_string())
        || !roots.contains(&"project_id".to_string())
        || !roots.contains(&"path".to_string())
    {
        return map;
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT p.name, r.path FROM projects p JOIN project_roots r ON r.project_id = p.id",
    ) else {
        return map;
    };
    let Ok(mut rows) = stmt.query([]) else {
        return map;
    };
    while let Ok(Some(row)) = rows.next() {
        let name: Option<String> = row.get(0).ok();
        let path: Option<String> = row.get(1).ok();
        if let (Some(name), Some(path)) = (name, path) {
            if !path.trim().is_empty() && !name.trim().is_empty() {
                map.insert(normalize_path(&path), name);
            }
        }
    }
    map
}

fn project_for(cwd: Option<&str>, projects: &HashMap<String, String>) -> Option<String> {
    let cwd = cwd?;
    let normalized = normalize_path(cwd);
    if normalized.is_empty() {
        return None;
    }
    projects
        .iter()
        .filter(|(root, _)| normalized == **root || normalized.starts_with(&format!("{root}\\")))
        .max_by_key(|(root, _)| root.len())
        .map(|(_, name)| name.clone())
        .or_else(|| {
            normalized
                .rsplit('\\')
                .find(|segment| !segment.is_empty())
                .map(str::to_string)
        })
}

fn parse_config(codex_home: &Path, newest: Option<&RolloutSummary>) -> CodexConfigProfile {
    let mut profile = crate::integration::config(codex_home);
    profile.cli_version = newest.and_then(|s| s.cli_version.clone());
    profile.originator = newest.and_then(|s| s.originator.clone());
    profile
}

// ---------------------------------------------------------------------------
// Analytics overview
// ---------------------------------------------------------------------------

fn bucket_plan(range_hours: u32) -> (i64, usize) {
    match range_hours {
        0..=26 => (3_600_000, 24),
        27..=200 => (6 * 3_600_000, 28),
        _ => (24 * 3_600_000, 30),
    }
}

fn share_list(
    map: BTreeMap<String, (u64, Option<String>)>,
    total: u64,
    limit: usize,
) -> Vec<FusionShare> {
    let mut list: Vec<FusionShare> = map
        .into_iter()
        .map(|(key, (tokens, detail))| FusionShare {
            label: key.clone(),
            key,
            tokens,
            share: if total > 0 {
                tokens as f64 / total as f64
            } else {
                0.0
            },
            detail,
        })
        .collect();
    list.sort_by(|left, right| right.tokens.cmp(&left.tokens));
    list.truncate(limit);
    list
}

pub fn overview(state: &AppState, range_hours: u32) -> FusionOverview {
    overview_at(state, range_hours, &codex_home::resolve_shared_codex_home())
}

fn overview_at(state: &AppState, range_hours: u32, codex_home: &Path) -> FusionOverview {
    let range_hours = range_hours.clamp(1, 720);
    let now = util::now_ms();
    let (bucket_ms, bucket_count) = bucket_plan(range_hours);
    let start = now - bucket_ms * bucket_count as i64;

    let (accounts, active_id, settings) = {
        let store = state.store.lock().unwrap();
        (
            store.accounts.clone(),
            store.active_account_id.clone(),
            store.settings.clone(),
        )
    };
    let summaries = {
        let mut cache = state.fusion.lock().unwrap();
        let list = scan_rollouts(codex_home, &mut cache, MAX_ROLLOUT_FILES);
        cache.persist(&state.data_dir);
        list
    };
    let (threads_db, threads) = read_threads(codex_home, 400);
    let projects = read_projects(codex_home);

    let account_by_codex: HashMap<String, &StoredAccount> = accounts
        .iter()
        .filter_map(|a| a.account_id.as_ref().map(|id| (id.to_lowercase(), a)))
        .collect();
    let account_by_user: HashMap<String, &StoredAccount> = accounts
        .iter()
        .filter_map(|a| a.user_id.as_ref().map(|id| (id.to_lowercase(), a)))
        .collect();
    let resolve_account =
        |account_id: Option<&str>, user_id: Option<&str>| -> Option<&StoredAccount> {
            account_id
                .and_then(|id| account_by_codex.get(&id.to_lowercase()).copied())
                .or_else(|| user_id.and_then(|id| account_by_user.get(&id.to_lowercase()).copied()))
        };
    let thread_by_id: HashMap<&str, &ThreadRow> =
        threads.iter().map(|t| (t.id.as_str(), t)).collect();

    // ---- usage events + timeline ----
    let mut buckets: Vec<FusionBucket> = (0..bucket_count)
        .map(|index| FusionBucket {
            start: util::date_from_ms(start + index as i64 * bucket_ms),
            ..Default::default()
        })
        .collect();
    let mut totals = FusionTotals::default();
    let mut models: BTreeMap<String, (u64, Option<String>)> = BTreeMap::new();
    let mut project_tokens: BTreeMap<String, (u64, Option<String>)> = BTreeMap::new();
    let mut account_tokens: HashMap<String, u64> = HashMap::new();
    let mut account_last: HashMap<String, i64> = HashMap::new();
    let mut usage_count = 0u32;
    let mut truncated_files = 0u32;
    let mut last_rollout_ms = 0i64;

    for summary in &summaries {
        if summary.truncated {
            truncated_files += 1;
        }
        last_rollout_ms = last_rollout_ms.max(summary.updated_at_ms);
        let owner = resolve_account(summary.account_id.as_deref(), summary.user_id.as_deref());
        let owner_key = owner
            .map(|a| a.id.clone())
            .or_else(|| {
                summary
                    .account_id
                    .as_ref()
                    .map(|id| format!("unknown:{id}"))
            })
            .unwrap_or_else(|| "unknown".into());
        for event in &summary.usage {
            if event.at_ms < start || event.at_ms > now + 60_000 {
                continue;
            }
            usage_count += 1;
            totals.tokens = totals.tokens.saturating_add(event.total);
            totals.input = totals.input.saturating_add(event.input);
            totals.cached = totals.cached.saturating_add(event.cached);
            totals.output = totals.output.saturating_add(event.output);
            totals.reasoning = totals.reasoning.saturating_add(event.reasoning);
            let index = (((event.at_ms - start) / bucket_ms).max(0) as usize).min(bucket_count - 1);
            let bucket = &mut buckets[index];
            bucket.input = bucket.input.saturating_add(event.input);
            bucket.cached = bucket.cached.saturating_add(event.cached);
            bucket.output = bucket.output.saturating_add(event.output);
            bucket.reasoning = bucket.reasoning.saturating_add(event.reasoning);
            bucket.total = bucket.total.saturating_add(event.total);
            *account_tokens.entry(owner_key.clone()).or_default() += event.total;
            let last = account_last.entry(owner_key.clone()).or_default();
            if event.at_ms > *last {
                *last = event.at_ms;
            }
            let model = event.model.clone().unwrap_or_else(|| "未知模型".into());
            models.entry(model).or_insert((0, None)).0 += event.total;
            let thread = event
                .thread_id
                .as_deref()
                .and_then(|id| thread_by_id.get(id))
                .copied();
            let cwd = thread
                .and_then(|t| t.cwd.clone())
                .or_else(|| summary.cwd.clone());
            let project =
                project_for(cwd.as_deref(), &projects).unwrap_or_else(|| "未归属项目".into());
            let entry = project_tokens.entry(project).or_insert((0, None));
            entry.0 += event.total;
            if entry.1.is_none() {
                entry.1 = cwd;
            }
        }
    }

    // Threads in range: sessions, and a fallback when no rollout usage exists.
    let threads_in_range: Vec<&ThreadRow> = threads
        .iter()
        .filter(|t| t.updated_ms >= start && t.updated_ms <= now + 60_000)
        .collect();
    let mut sessions_count = threads_in_range.len() as u32;
    let mut account_sessions: HashMap<String, u32> = HashMap::new();
    for thread in &threads_in_range {
        if let Some(owner) = resolve_account(thread.account_id.as_deref(), None) {
            *account_sessions.entry(owner.id.clone()).or_default() += 1;
        }
    }
    if usage_count == 0 {
        for thread in &threads_in_range {
            totals.tokens = totals.tokens.saturating_add(thread.tokens_used);
            let owner_key = resolve_account(thread.account_id.as_deref(), None)
                .map(|a| a.id.clone())
                .unwrap_or_else(|| "unknown".into());
            *account_tokens.entry(owner_key.clone()).or_default() += thread.tokens_used;
            let last = account_last.entry(owner_key).or_default();
            *last = (*last).max(thread.updated_ms);
            let model = thread.model.clone().unwrap_or_else(|| "未知模型".into());
            models.entry(model).or_insert((0, None)).0 += thread.tokens_used;
            let project = project_for(thread.cwd.as_deref(), &projects)
                .unwrap_or_else(|| "未归属项目".into());
            let entry = project_tokens.entry(project).or_insert((0, None));
            entry.0 += thread.tokens_used;
            if entry.1.is_none() {
                entry.1 = thread.cwd.clone();
            }
        }
    }
    if usage_count > 0 && sessions_count == 0 {
        sessions_count = account_sessions.values().sum();
    }
    totals.sessions = sessions_count;
    totals.cache_hit_rate = if totals.input > 0 {
        totals.cached as f64 / totals.input as f64
    } else {
        0.0
    };

    // ---- quota samples: timeline overlay + burn rate ----
    let active_codex_id = active_id
        .as_ref()
        .and_then(|id| accounts.iter().find(|a| &a.id == id))
        .and_then(|a| a.account_id.clone());
    let mut quota_samples = 0u32;
    let mut bucket_primary_at = vec![0i64; bucket_count];
    let mut bucket_secondary_at = vec![0i64; bucket_count];
    let mut all_samples: Vec<(&RateSample, Option<&str>)> = Vec::new();
    for summary in &summaries {
        for sample in &summary.rates {
            if sample.at_ms < start || sample.at_ms > now + 60_000 {
                continue;
            }
            quota_samples += 1;
            all_samples.push((sample, summary.account_id.as_deref()));
        }
    }
    // Prefer the vault-active account; when it has no recent Codex sessions,
    // fall back to whichever account Codex most recently used so the forecast
    // still describes real usage instead of staying empty.
    let same_account = |id: Option<&str>, target: &Option<String>| match (target, id) {
        (Some(active), Some(session)) => active.eq_ignore_ascii_case(session),
        (Some(_), None) => false,
        (None, _) => true,
    };
    let recent: Vec<(&RateSample, Option<&str>)> = all_samples
        .iter()
        .copied()
        .filter(|(sample, _)| sample.at_ms >= now - 8 * 3_600_000)
        .collect();
    let active_has_samples = recent
        .iter()
        .any(|(_, id)| same_account(*id, &active_codex_id));
    let target_id = if active_has_samples {
        active_codex_id.clone()
    } else {
        recent
            .iter()
            .max_by_key(|(sample, _)| sample.at_ms)
            .and_then(|(_, id)| id.map(str::to_string))
            .or_else(|| active_codex_id.clone())
    };
    for (sample, id) in &all_samples {
        if !same_account(*id, &target_id) {
            continue;
        }
        let index = (((sample.at_ms - start) / bucket_ms).max(0) as usize).min(bucket_count - 1);
        if let Some(used) = sample.primary_used {
            if sample.at_ms >= bucket_primary_at[index] {
                bucket_primary_at[index] = sample.at_ms;
                buckets[index].primary_used = Some(used);
            }
        }
        if let Some(used) = sample.secondary_used {
            if sample.at_ms >= bucket_secondary_at[index] {
                bucket_secondary_at[index] = sample.at_ms;
                buckets[index].secondary_used = Some(used);
            }
        }
    }
    let burn_candidates: Vec<(&RateSample, Option<&str>)> = recent
        .into_iter()
        .filter(|(_, id)| same_account(*id, &target_id))
        .collect();
    let target_name = target_id
        .as_ref()
        .and_then(|id| account_by_codex.get(&id.to_lowercase()).copied())
        .map(service::display_name);

    // ---- per-account rows ----
    let mut account_rows: Vec<FusionAccount> = accounts
        .iter()
        .map(|account| {
            let tokens = account_tokens.get(&account.id).copied().unwrap_or(0);
            let sessions = account_sessions.get(&account.id).copied().unwrap_or(0);
            let last = account_last.get(&account.id).copied().unwrap_or(0);
            FusionAccount {
                id: account.id.clone(),
                name: service::display_name(account),
                account_id: account.account_id.clone(),
                plan_type: account.plan_type.clone(),
                tokens,
                sessions,
                last_active_at: (last > 0).then(|| util::date_from_ms(last)),
                primary_remaining: account
                    .quota
                    .as_ref()
                    .and_then(|q| q.primary.as_ref().map(|w| w.remaining_percent)),
                secondary_remaining: account
                    .quota
                    .as_ref()
                    .and_then(|q| q.secondary.as_ref().map(|w| w.remaining_percent)),
                quota_fetched_at: account
                    .quota
                    .as_ref()
                    .map(|q| q.fetched_at.clone())
                    .filter(|s| !s.is_empty()),
                active: active_id.as_deref() == Some(account.id.as_str()),
            }
        })
        .collect();
    for (key, tokens) in &account_tokens {
        if key.starts_with("unknown") && *tokens > 0 {
            let last = account_last.get(key).copied().unwrap_or(0);
            account_rows.push(FusionAccount {
                id: key.clone(),
                name: "未归属账户".into(),
                account_id: key.strip_prefix("unknown:").map(str::to_string),
                plan_type: None,
                tokens: *tokens,
                sessions: 0,
                last_active_at: (last > 0).then(|| util::date_from_ms(last)),
                primary_remaining: None,
                secondary_remaining: None,
                quota_fetched_at: None,
                active: false,
            });
        }
    }
    account_rows.sort_by(|left, right| right.tokens.cmp(&left.tokens));
    totals.active_accounts = account_rows
        .iter()
        .filter(|a| a.tokens > 0 || a.sessions > 0)
        .count() as u32;

    // ---- recent sessions (threads DB + sessions that only exist in rollouts) ----
    let mut sessions: Vec<FusionSession> = threads_in_range
        .iter()
        .take(MAX_SESSIONS)
        .map(|thread| FusionSession {
            id: thread.id.clone(),
            title: thread.title.clone(),
            model: thread.model.clone(),
            account_name: resolve_account(thread.account_id.as_deref(), None)
                .map(service::display_name),
            project: project_for(thread.cwd.as_deref(), &projects),
            cwd: thread.cwd.clone(),
            git_branch: thread.git_branch.clone(),
            tokens_used: thread.tokens_used,
            updated_at: (thread.updated_ms > 0).then(|| util::date_from_ms(thread.updated_ms)),
            archived: thread.archived,
            source: thread.source.clone(),
        })
        .collect();
    let known_sessions: HashSet<&str> = threads.iter().map(|thread| thread.id.as_str()).collect();
    let mut rollout_only = Vec::new();
    for summary in &summaries {
        let Some(session_id) = summary.session_id.as_deref() else {
            continue;
        };
        if known_sessions.contains(session_id) {
            continue;
        }
        let mut tokens = 0u64;
        let mut last = 0i64;
        let mut model = None;
        for event in &summary.usage {
            if event.at_ms < start || event.at_ms > now + 60_000 {
                continue;
            }
            tokens = tokens.saturating_add(event.total);
            if event.at_ms >= last {
                last = event.at_ms;
                model = event.model.clone().or(model);
            }
        }
        if tokens == 0 {
            continue;
        }
        rollout_only.push(FusionSession {
            id: session_id.to_string(),
            title: format!("会话 {}", session_id.chars().take(8).collect::<String>()),
            model,
            account_name: resolve_account(
                summary.account_id.as_deref(),
                summary.user_id.as_deref(),
            )
            .map(service::display_name),
            project: project_for(summary.cwd.as_deref(), &projects),
            cwd: summary.cwd.clone(),
            git_branch: None,
            tokens_used: tokens,
            updated_at: (last > 0).then(|| util::date_from_ms(last)),
            archived: false,
            source: summary.source.clone(),
        });
    }
    rollout_only.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    totals.sessions = totals.sessions.saturating_add(rollout_only.len() as u32);
    sessions.extend(rollout_only.into_iter().take(10));
    sessions.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    sessions.truncate(MAX_SESSIONS + 10);

    // ---- burn rate / exhaustion forecast ----
    let mut burn = compute_burn(
        &burn_candidates,
        &summaries,
        resolve_account,
        &target_id,
        now,
    );
    burn.account_id = target_id.clone();
    burn.account_name = target_name.clone();

    // ---- quota/token calibration: learn tokens per 1% from rate snapshots ----
    let target_events: Vec<(i64, u64)> = {
        let mut events = Vec::new();
        for summary in &summaries {
            let owner = resolve_account(summary.account_id.as_deref(), summary.user_id.as_deref());
            let matches = match (&target_id, owner.as_ref().map(|a| a.account_id.clone())) {
                (Some(active), Some(account)) => account
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(active)),
                (None, _) => true,
                (Some(_), None) => false,
            };
            if !matches {
                continue;
            }
            for event in &summary.usage {
                events.push((event.at_ms, event.total));
            }
        }
        events.sort_by_key(|(at, _)| *at);
        events
    };
    let mut calibration_samples: Vec<&RateSample> =
        burn_candidates.iter().map(|(sample, _)| *sample).collect();
    calibration_samples.sort_by_key(|sample| sample.at_ms);
    let calibration =
        compute_calibration(&calibration_samples, &target_events, burn.primary_remaining);
    // Without a measurable quota slope, fall back to the calibrated token rate.
    if burn.minutes_to_exhaustion.is_none() {
        if let (Some(tokens_per_percent), Some(tokens_per_hour), Some(remaining)) = (
            calibration.tokens_per_percent,
            burn.tokens_per_hour,
            burn.primary_remaining,
        ) {
            if tokens_per_percent > 0.0 && tokens_per_hour > 0.0 && remaining > 0.0 {
                let percent_per_hour = tokens_per_hour / tokens_per_percent;
                if percent_per_hour > 0.01 {
                    let minutes = remaining / percent_per_hour * 60.0;
                    burn.quota_percent_per_hour = Some(percent_per_hour);
                    burn.minutes_to_exhaustion = Some(minutes);
                    burn.projected_at = Some(util::date_from_ms(now + (minutes * 60_000.0) as i64));
                }
            }
        }
    }

    let reconnect = crate::diagnostics::read_reconnect(&state.data_dir);
    let insights = compute_insights(
        &settings,
        &accounts,
        active_id.as_deref(),
        &totals,
        &buckets,
        &burn,
        usage_count,
        range_hours,
        &reconnect,
    );

    let newest = summaries
        .iter()
        .filter(|s| s.updated_at_ms > 0)
        .max_by_key(|s| s.updated_at_ms);
    let config = parse_config(codex_home, newest);

    let total_tokens = totals.tokens;
    FusionOverview {
        range_hours,
        generated_at: util::now_iso(),
        totals,
        timeline: buckets,
        accounts: account_rows,
        models: share_list(models, total_tokens, 8),
        projects: share_list(project_tokens, total_tokens, 8),
        sessions,
        burn,
        calibration,
        insights,
        config,
        sources: FusionSources {
            threads_db,
            rollout_files: summaries.len() as u32,
            usage_events: usage_count,
            quota_snapshots: quota_samples,
            truncated_files,
            last_rollout_at: (last_rollout_ms > 0).then(|| util::date_from_ms(last_rollout_ms)),
        },
    }
}

fn compute_calibration(
    samples: &[&RateSample],
    events: &[(i64, u64)],
    primary_remaining: Option<f64>,
) -> FusionCalibration {
    let mut tokens_sum = 0.0f64;
    let mut percent_sum = 0.0f64;
    let mut count = 0u32;
    for pair in samples.windows(2) {
        let (prev, curr) = (pair[0], pair[1]);
        if prev.primary_resets_at != curr.primary_resets_at {
            continue;
        }
        let (Some(a), Some(b)) = (prev.primary_used, curr.primary_used) else {
            continue;
        };
        let delta = b - a;
        if delta < 1.0 || curr.at_ms - prev.at_ms < 60_000 {
            continue;
        }
        let tokens: u64 = events
            .iter()
            .filter(|(at, _)| *at > prev.at_ms && *at <= curr.at_ms)
            .map(|(_, total)| *total)
            .sum();
        if tokens == 0 {
            continue;
        }
        tokens_sum += tokens as f64;
        percent_sum += delta;
        count += 1;
    }
    let tokens_per_percent = (percent_sum > 0.0).then(|| tokens_sum / percent_sum);
    FusionCalibration {
        tokens_per_percent,
        estimated_tokens_remaining: match (tokens_per_percent, primary_remaining) {
            (Some(tpp), Some(remaining)) => Some(tpp * remaining),
            _ => None,
        },
        samples: count,
        confidence: (count as f64 / 6.0).min(1.0),
    }
}

fn format_minutes(minutes: f64) -> String {
    if minutes <= 0.0 {
        return "即将耗尽".into();
    }
    if minutes < 60.0 {
        return format!("{} 分钟", minutes.round() as i64);
    }
    format!(
        "{} 小时 {} 分",
        (minutes / 60.0).floor() as i64,
        (minutes % 60.0).round() as i64
    )
}

fn compute_insights(
    settings: &Settings,
    accounts: &[StoredAccount],
    active_id: Option<&str>,
    totals: &FusionTotals,
    buckets: &[FusionBucket],
    burn: &FusionBurn,
    usage_count: u32,
    range_hours: u32,
    reconnect: &CodexReconnectSummary,
) -> Vec<FusionInsight> {
    let mut out = Vec::new();
    let threshold = settings.low_quota_threshold;
    for account in accounts {
        if !account_needs_relogin(account) {
            continue;
        }
        let is_active = active_id == Some(account.id.as_str());
        out.push(FusionInsight {
            key: if is_active {
                "reauth-active".into()
            } else {
                format!("reauth:{}", account.id)
            },
            severity: if is_active {
                "danger".into()
            } else {
                "warn".into()
            },
            title: if is_active {
                "当前账户需要重新登录".into()
            } else {
                "账户需要重新登录".into()
            },
            detail: format!(
                "{} 的登录已失效，请在 Codex 中重新登录后使用「同步本机登录」。",
                service::display_name(account)
            ),
        });
    }
    if let Some(active) = active_id.and_then(|id| accounts.iter().find(|a| a.id == id)) {
        if !account_needs_relogin(active) {
            if let Some(lowest) = active.quota.as_ref().and_then(util::lowest_remaining) {
                if lowest <= threshold {
                    out.push(FusionInsight {
                        key: "low-quota".into(),
                        severity: "warn".into(),
                        title: "当前账户额度偏低".into(),
                        detail: format!(
                            "{} 最低剩余 {:.0}%，低于提醒阈值 {:.0}%。",
                            service::display_name(active),
                            lowest,
                            threshold
                        ),
                    });
                }
            }
        }
    }
    if usage_count > 0 && range_hours >= 6 {
        let last_bucket = buckets.last().map(|bucket| bucket.total).unwrap_or(0);
        let average = totals.tokens as f64 / range_hours as f64;
        if average > 0.0 && last_bucket as f64 > average * 3.0 && last_bucket > 50_000 {
            out.push(FusionInsight {
                key: "burn-spike".into(),
                severity: "warn".into(),
                title: "Token 消耗激增".into(),
                detail: format!(
                    "最近时段消耗 {} tokens，是区间均值 {:.0} 的 {:.1} 倍。",
                    format_tokens(last_bucket),
                    average,
                    last_bucket as f64 / average
                ),
            });
        }
    }
    if totals.input > 0 && totals.cache_hit_rate >= 0.5 {
        let recent: Vec<&FusionBucket> = buckets
            .iter()
            .rev()
            .take(4)
            .filter(|bucket| bucket.input > 0)
            .collect();
        if recent.len() >= 2 {
            let recent_input: u64 = recent.iter().map(|bucket| bucket.input).sum();
            let recent_cached: u64 = recent.iter().map(|bucket| bucket.cached).sum();
            if recent_input > 0 {
                let recent_rate = recent_cached as f64 / recent_input as f64;
                if recent_rate < 0.35 {
                    out.push(FusionInsight {
                        key: "cache-drop".into(),
                        severity: "info".into(),
                        title: "缓存命中率下降".into(),
                        detail: format!(
                            "最近 {} 个时段缓存命中 {:.0}%，低于区间整体 {:.0}%。",
                            recent.len(),
                            recent_rate * 100.0,
                            totals.cache_hit_rate * 100.0
                        ),
                    });
                }
            }
        }
    }
    if reconnect.active && reconnect.count > 0 {
        out.push(FusionInsight {
            key: "reconnect".into(),
            severity: "warn".into(),
            title: "Codex 重连未恢复".into(),
            detail: reconnect
                .last_message
                .clone()
                .unwrap_or_else(|| format!("已记录 {} 次重连。", reconnect.count)),
        });
    }
    if let Some(minutes) = burn.minutes_to_exhaustion {
        if minutes <= 60.0 {
            out.push(FusionInsight {
                key: "exhaustion".into(),
                severity: "warn".into(),
                title: "预计 1 小时内额度耗尽".into(),
                detail: format!(
                    "按当前速度约 {} 后耗尽，可考虑提前切换账户。",
                    format_minutes(minutes)
                ),
            });
        }
    }
    if usage_count == 0 {
        out.push(FusionInsight {
            key: "no-usage".into(),
            severity: "info".into(),
            title: "暂无用量数据".into(),
            detail: "当前时间范围内没有解析到 Codex 会话用量。".into(),
        });
    }
    out
}

fn format_tokens(value: u64) -> String {
    if value >= 1_000_000 {
        format!("{:.1}M", value as f64 / 1_000_000.0)
    } else if value >= 1_000 {
        format!("{:.0}K", value as f64 / 1_000.0)
    } else {
        value.to_string()
    }
}

fn compute_burn<'a>(
    candidates: &[(&'a RateSample, Option<&'a str>)],
    summaries: &'a [RolloutSummary],
    resolve_account: impl Fn(Option<&str>, Option<&str>) -> Option<&'a StoredAccount>,
    active_codex_id: &Option<String>,
    now: i64,
) -> FusionBurn {
    // Group by window (resets_at) so a reset never looks like a drop in usage.
    let mut by_window: HashMap<i64, Vec<&RateSample>> = HashMap::new();
    for (sample, _) in candidates {
        let Some(used) = sample.primary_used else {
            continue;
        };
        let key = sample.primary_resets_at.unwrap_or(0);
        let _ = used;
        by_window.entry(key).or_default().push(*sample);
    }
    let group = by_window
        .into_iter()
        .filter(|(_, samples)| samples.len() >= 2)
        .max_by_key(|(key, samples)| (samples.iter().map(|s| s.at_ms).max().unwrap_or(0), *key))
        .map(|(_, mut samples)| {
            samples.sort_by_key(|s| s.at_ms);
            samples
        });
    let Some(samples) = group else {
        return FusionBurn::default();
    };
    let first = (*samples.first().unwrap()).clone();
    let last = (*samples.last().unwrap()).clone();
    let used = last.primary_used.unwrap_or(0.0);
    let span_hours = (last.at_ms - first.at_ms) as f64 / 3_600_000.0;
    let slope = if span_hours >= 0.1
        && last.primary_used.unwrap_or(0.0) >= first.primary_used.unwrap_or(0.0)
    {
        let delta = last.primary_used.unwrap_or(0.0) - first.primary_used.unwrap_or(0.0);
        (delta / span_hours).max(0.0)
    } else {
        0.0
    };
    let minutes = if used >= 100.0 {
        Some(0.0)
    } else if slope > 0.05 {
        Some(((100.0 - used) / slope * 60.0).max(0.0))
    } else {
        None
    };

    // Tokens/hour over the last 3 hours for the active account.
    let mut tokens_3h = 0u64;
    let mut earliest = now;
    for summary in summaries {
        let owner = resolve_account(summary.account_id.as_deref(), summary.user_id.as_deref());
        let matches = match (
            active_codex_id,
            owner.as_ref().map(|a| a.account_id.clone()),
        ) {
            (Some(active), Some(account)) => account
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(active)),
            _ => true,
        };
        if !matches {
            continue;
        }
        for event in &summary.usage {
            if event.at_ms >= now - 3 * 3_600_000 && event.at_ms <= now + 60_000 {
                tokens_3h = tokens_3h.saturating_add(event.total);
                earliest = earliest.min(event.at_ms);
            }
        }
    }
    let hours = ((now - earliest) as f64 / 3_600_000.0).clamp(0.25, 3.0);
    let tokens_per_hour = (tokens_3h > 0).then(|| tokens_3h as f64 / hours);

    let sample_list: Vec<FusionQuotaSample> = samples
        .iter()
        .rev()
        .take(24)
        .rev()
        .map(|sample| FusionQuotaSample {
            at: util::date_from_ms(sample.at_ms),
            account_id: None,
            primary_used: sample.primary_used,
            secondary_used: sample.secondary_used,
            plan_type: sample.plan_type.clone(),
        })
        .collect();

    FusionBurn {
        tokens_per_hour,
        quota_percent_per_hour: (slope > 0.0).then_some(slope),
        primary_used: Some(used),
        primary_remaining: Some((100.0 - used).clamp(0.0, 100.0)),
        secondary_used: last.secondary_used,
        secondary_remaining: last
            .secondary_used
            .map(|value| (100.0 - value).clamp(0.0, 100.0)),
        window_minutes: last.primary_window_minutes,
        minutes_to_exhaustion: minutes,
        projected_at: minutes.map(|m| util::date_from_ms(now + (m * 60_000.0) as i64)),
        last_sample_at: Some(util::date_from_ms(last.at_ms)),
        samples: sample_list,
        ..Default::default()
    }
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vault-fusion-{}", util::new_uuid()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_rollout_tail_usage_and_rate_limits() {
        let dir = temp_dir();
        let path = dir.join("rollout-test.jsonl");
        let lines = vec![
            json!({"timestamp":"2026-12-26T10:00:00.000Z","type":"session_meta","payload":{
                "creator_account_id":"acc-1","creator_user_id":"user-1","cwd":"E:\\GitHub\\Demo",
                "originator":"Codex Desktop","cli_version":"0.180.0","source":"vscode"}}),
            json!({"timestamp":"2026-12-26T10:00:01.000Z","type":"turn_context","payload":{"model":"gpt-6.3-astra"}}),
            json!({"timestamp":"2026-12-26T10:00:02.000Z","type":"token_usage_record","payload":{
                "response_id":"resp-1","model":"gpt-6.3-astra","thread_id":"thread-1",
                "usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}),
            json!({"timestamp":"2026-12-26T10:00:03.000Z","type":"event_msg","payload":{
                "type":"token_count",
                "info":{"total_token_usage":{"total_tokens":1200}},
                "rate_limits":{"limit_id":"codex","plan_type":"plus",
                    "primary":{"used_percent":4,"window_minutes":300,"resets_at":1798111475},
                    "secondary":{"used_percent":97,"window_minutes":10080,"resets_at":1798354878},
                    "credits":{"has_credits":false,"unlimited":false,"balance":"0"}}}}),
            json!({"timestamp":"2026-12-26T10:05:00.000Z","type":"event_msg","payload":{
                "type":"token_count","rate_limits":{"limit_id":"premium","plan_type":"plus",
                    "primary":null,"secondary":null}}}),
        ];
        let text = lines
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        fs::write(&path, text).unwrap();
        let summary = parse_rollout(&path, 1_000, 100);
        assert_eq!(summary.account_id.as_deref(), Some("acc-1"));
        assert_eq!(summary.cwd.as_deref(), Some("E:\\GitHub\\Demo"));
        assert_eq!(summary.cli_version.as_deref(), Some("0.180.0"));
        assert_eq!(summary.usage.len(), 1);
        let event = &summary.usage[0];
        assert_eq!(
            (
                event.input,
                event.cached,
                event.output,
                event.reasoning,
                event.total
            ),
            (1000, 600, 200, 50, 1200)
        );
        assert_eq!(event.model.as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(event.thread_id.as_deref(), Some("thread-1"));
        // The empty "premium" snapshot must not replace the real quota reading.
        assert_eq!(summary.rates.len(), 1);
        let sample = &summary.rates[0];
        assert_eq!(sample.plan_type.as_deref(), Some("plus"));
        assert_eq!(sample.primary_used, Some(4.0));
        assert_eq!(sample.secondary_used, Some(97.0));
        assert_eq!(sample.primary_window_minutes, Some(300.0));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quota_pass_preserves_analytics_cache() {
        let root = temp_dir();
        let sessions = root.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        for i in 0..12 {
            fs::write(sessions.join(format!("rollout-{i}.jsonl")), "{}").unwrap();
        }
        let mut cache = FusionCache::default();
        assert_eq!(
            scan_rollouts(&root, &mut cache, MAX_ROLLOUT_FILES).len(),
            12
        );
        assert_eq!(scan_rollouts(&root, &mut cache, 8).len(), 8);
        assert_eq!(cache.rollouts.len(), 12);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn separate_model_limit_does_not_overwrite_main_quota() {
        let mut summary = RolloutSummary::default();
        parse_rate(
            &mut summary,
            &json!({"payload":{"rate_limits":{"limit_id":"review","primary":{"used_percent":98}}}}),
            1,
        );
        assert!(summary.rates.is_empty());
    }

    #[test]
    fn converts_rate_limits_into_quota_windows() {
        let sample = RateSample {
            at_ms: 1_798_111_000_000,
            plan_type: Some("plus".into()),
            primary_used: Some(4.0),
            primary_window_minutes: Some(300.0),
            primary_resets_at: Some(1_798_111_475),
            secondary_used: Some(97.0),
            secondary_window_minutes: Some(10080.0),
            secondary_resets_at: Some(1_798_354_878),
            ..Default::default()
        };
        let snapshot = rate_to_quota(&sample, sample.at_ms).unwrap();
        let primary = snapshot.primary.unwrap();
        assert_eq!(primary.label, "5 小时窗口");
        assert_eq!(primary.remaining_percent, 96.0);
        assert_eq!(primary.window_seconds, Some(18000.0));
        assert_eq!(
            primary.resets_at.as_deref(),
            Some("2026-12-24T11:24:35.000Z")
        );
        let secondary = snapshot.secondary.unwrap();
        assert_eq!(secondary.label, "每周窗口");
        assert_eq!(
            secondary.resets_at.as_deref(),
            Some("2026-12-27T07:01:18.000Z")
        );
        assert_eq!(secondary.limit_reached, Some(false));
        assert!(!snapshot.limit_reached);
        let mut empty = sample.clone();
        empty.primary_used = None;
        empty.secondary_used = None;
        assert!(rate_to_quota(&empty, 0).is_none());
    }

    #[test]
    fn config_profile_parses_safe_keys_and_warns() {
        let dir = temp_dir();
        fs::write(
            dir.join("config.toml"),
            "model = \"gpt-6.3-astra\"\nmodel_reasoning_effort = \"high\"\nsandbox_mode = \"danger-full-access\"\napproval_policy = \"never\"\nmodel_provider = \"openai\"\n\n[mcp_servers.node_repl]\nargs = []\n[mcp_servers.\"docs\"]\ncommand = 'x'\n[plugins.\"pdf@openai-primary-runtime\"]\nenabled = true\n[plugins.\"spreadsheets@openai-primary-runtime\"]\nenabled = false\n[marketplaces.local-tools]\nsource_type = \"local\"\n",
        )
        .unwrap();
        let profile = parse_config(&dir, None);
        assert!(profile.present);
        assert_eq!(profile.model.as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(profile.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(
            profile.mcp_servers,
            vec!["docs".to_string(), "node_repl".to_string()]
        );
        assert_eq!(profile.plugin_count, 1);
        assert_eq!(profile.marketplace_count, 1);
        assert!(profile.warnings.iter().any(|w| w.contains("完全访问")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn project_lookup_matches_longest_root_and_falls_back_to_folder() {
        let mut projects = HashMap::new();
        projects.insert(normalize_path("E:\\GitHub"), "GitHub".to_string());
        projects.insert(
            normalize_path("\\\\?\\E:\\GitHub\\CodexVault"),
            "CodexVault".to_string(),
        );
        assert_eq!(
            project_for(Some("E:/GitHub/CodexVault/ui"), &projects).as_deref(),
            Some("CodexVault")
        );
        assert_eq!(
            project_for(Some("E:\\GitHub\\Other"), &projects).as_deref(),
            Some("GitHub")
        );
        assert_eq!(
            project_for(Some("D:\\Standalone\\Demo"), &projects).as_deref(),
            Some("demo")
        );
        assert_eq!(project_for(None, &projects), None);
    }

    #[test]
    fn calibration_uses_quota_deltas_between_rate_samples() {
        let first = RateSample {
            at_ms: 0,
            primary_used: Some(10.0),
            primary_resets_at: Some(1_000),
            ..Default::default()
        };
        let second = RateSample {
            at_ms: 10 * 60_000,
            primary_used: Some(20.0),
            primary_resets_at: Some(1_000),
            ..Default::default()
        };
        let samples = vec![&first, &second];
        let events = vec![(1_000i64, 60_000u64), (9 * 60_000, 40_000u64)];
        let calibration = compute_calibration(&samples, &events, Some(50.0));
        assert_eq!(calibration.samples, 1);
        assert!((calibration.tokens_per_percent.unwrap() - 10_000.0).abs() < 0.01);
        assert!((calibration.estimated_tokens_remaining.unwrap() - 500_000.0).abs() < 0.01);
        assert!(calibration.confidence > 0.0);
        // A window reset must not be treated as a negative delta.
        let reset = RateSample {
            at_ms: 20 * 60_000,
            primary_used: Some(2.0),
            primary_resets_at: Some(2_000),
            ..Default::default()
        };
        let samples = vec![&first, &second, &reset];
        let calibration = compute_calibration(&samples, &events, Some(98.0));
        assert_eq!(calibration.samples, 1);
    }

    #[test]
    fn insights_flag_low_quota_and_imminent_exhaustion() {
        let settings = Settings::default();
        let mut account = StoredAccount {
            id: "a".into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            ..Default::default()
        };
        account.quota = Some(QuotaSnapshot {
            primary: Some(QuotaWindow {
                kind: "primary".into(),
                label: "5h".into(),
                used_percent: 95.0,
                remaining_percent: 5.0,
                ..Default::default()
            }),
            ..Default::default()
        });
        let totals = FusionTotals {
            tokens: 1_000,
            input: 1_000,
            ..Default::default()
        };
        let buckets = vec![FusionBucket {
            start: "2026-01-01T00:00:00.000Z".into(),
            input: 1_000,
            total: 1_000,
            ..Default::default()
        }];
        let burn = FusionBurn {
            minutes_to_exhaustion: Some(30.0),
            ..Default::default()
        };
        let insights = compute_insights(
            &settings,
            &[account],
            Some("a"),
            &totals,
            &buckets,
            &burn,
            1,
            24,
            &CodexReconnectSummary::default(),
        );
        assert!(insights.iter().any(|insight| insight.key == "low-quota"));
        assert!(insights.iter().any(|insight| insight.key == "exhaustion"));
        assert!(!insights.iter().any(|insight| insight.key == "no-usage"));
    }

    #[test]
    fn bucket_plan_matches_range() {
        assert_eq!(bucket_plan(24), (3_600_000, 24));
        assert_eq!(bucket_plan(168), (6 * 3_600_000, 28));
        assert_eq!(bucket_plan(720), (24 * 3_600_000, 30));
    }

    fn test_state(dir: &Path) -> AppState {
        let vault_dir = dir.join("vault");
        fs::create_dir_all(&vault_dir).unwrap();
        let mut store = VaultStore::new(&vault_dir);
        store.accounts.push(StoredAccount {
            id: "vault-1".into(),
            space_id: "SP-TEST".into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            account_id: Some("codex-account-1".into()),
            email: Some("demo@example.test".into()),
            name: Some("Demo".into()),
            plan_type: Some("plus".into()),
            created_at: util::now_iso(),
            updated_at: util::now_iso(),
            ..Default::default()
        });
        AppState {
            maintenance: crate::maintenance::Maintenance::new(),
            fusion: Mutex::new(FusionCache::default()),
            store: Mutex::new(store),
            scanner: Mutex::new(crate::scanner::LocalScanner::new()),
            data_dir: vault_dir,
            capabilities: Mutex::new(CodexCapabilities::default()),
            network_history: Mutex::new(Vec::new()),
        }
    }

    #[test]
    fn fuses_rollout_quota_and_aggregates_usage() {
        let dir = temp_dir();
        let codex_home = dir.join("codex");
        let sessions = codex_home
            .join("sessions")
            .join("2026")
            .join("12")
            .join("26");
        fs::create_dir_all(&sessions).unwrap();
        let now = util::now_ms();
        let at = util::date_from_ms(now - 60_000);
        let lines = vec![
            json!({"timestamp": at, "type":"session_meta","payload":{
                "session_id":"thread-1","creator_account_id":"codex-account-1","cwd":"E:\\GitHub\\Demo",
                "source":"vscode","cli_version":"0.180.0","originator":"Codex Desktop"}}),
            json!({"timestamp": at, "type":"token_usage_record","payload":{
                "response_id":"r1","model":"gpt-6.3-astra","thread_id":"thread-1",
                "usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}),
            json!({"timestamp": at, "type":"event_msg","payload":{
                "type":"token_count","rate_limits":{"limit_id":"codex","plan_type":"plus",
                    "primary":{"used_percent":40,"window_minutes":300,"resets_at":1798111475},
                    "secondary":{"used_percent":90,"window_minutes":10080,"resets_at":1798354878},
                    "credits":{"has_credits":false,"unlimited":false,"balance":"0"}}}}),
        ];
        let text = lines
            .iter()
            .map(|value| value.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        fs::write(
            sessions.join("rollout-2026-12-26T00-00-00-thread-1.jsonl"),
            text,
        )
        .unwrap();

        let conn = Connection::open(codex_home.join("state_5.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE threads (id TEXT, title TEXT, name TEXT, preview TEXT, model TEXT, tokens_used INTEGER, cwd TEXT, git_branch TEXT, creator_account_id TEXT, updated_at_ms INTEGER, archived INTEGER, source TEXT, cli_version TEXT);
             CREATE TABLE projects (id TEXT, name TEXT);
             CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO threads (id, title, model, tokens_used, cwd, git_branch, creator_account_id, updated_at_ms, archived, source)
             VALUES ('thread-1', 'Demo task', 'gpt-6.3-astra', 1200, 'E:\\GitHub\\Demo', 'main', 'codex-account-1', ?1, 0, 'vscode')",
            [now],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO projects (id, name) VALUES ('p1', 'Demo');
             INSERT INTO project_roots (project_id, position, path) VALUES ('p1', 0, 'E:\\GitHub\\Demo');",
        )
        .unwrap();
        drop(conn);

        let state = test_state(&dir);
        let sync = sync_quota_at(&state, &codex_home);
        assert_eq!(sync.updated.len(), 1);
        assert_eq!(sync.updated[0].account_id, "vault-1");
        {
            let store = state.store.lock().unwrap();
            let account = store.get_account("vault-1").unwrap();
            let quota = account.quota.as_ref().unwrap();
            assert_eq!(quota.plan_type.as_deref(), Some("plus"));
            assert_eq!(quota.primary.as_ref().unwrap().used_percent, 40.0);
            assert_eq!(quota.primary.as_ref().unwrap().remaining_percent, 60.0);
            assert_eq!(quota.secondary.as_ref().unwrap().used_percent, 90.0);
        }
        // The same snapshot must not be applied twice.
        assert!(sync_quota_at(&state, &codex_home).updated.is_empty());

        let overview = overview_at(&state, 24, &codex_home);
        assert_eq!(overview.totals.tokens, 1200);
        assert_eq!(overview.totals.cached, 600);
        assert_eq!(overview.totals.sessions, 1);
        assert_eq!(overview.models[0].label, "gpt-6.3-astra");
        assert_eq!(overview.projects[0].label, "Demo");
        assert_eq!(overview.sessions.len(), 1);
        assert_eq!(overview.sessions[0].title, "Demo task");
        assert_eq!(overview.accounts[0].id, "vault-1");
        assert_eq!(overview.accounts[0].tokens, 1200);
        assert_eq!(overview.sources.usage_events, 1);
        assert_eq!(overview.sources.quota_snapshots, 1);
        assert!(overview.sources.threads_db);
        fs::remove_dir_all(dir).unwrap();
    }
}
