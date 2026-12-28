use super::{parser::parse_rollout, RolloutSummary, MAX_ROLLOUT_FILES};
use crate::service::AppState;
use crate::util;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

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
        let path = data_dir.join("logs").join("fusion-cache-v3.json");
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
                    entry.summary.truncated = true;
                }
                if entry.summary.rates.len() > PERSIST_RATE_SAMPLES {
                    let keep = entry.summary.rates.len() - PERSIST_RATE_SAMPLES;
                    entry.summary.rates.drain(..keep);
                }
                (path.to_string_lossy().to_string(), entry)
            })
            .collect();
        if let Ok(text) = serde_json::to_string(&trimmed) {
            let _ = util::atomic_write(&dir.join("fusion-cache-v3.json"), text.as_bytes());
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

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn newest_rollout_files(codex_home: &Path, limit: usize) -> Vec<(PathBuf, i64, u64)> {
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
    files.sort_by_key(|entry| std::cmp::Reverse(entry.1));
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

pub(super) fn scan_rollouts(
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
        let mut summary = parse_rollout(path, *mtime, *size);
        if let Some(prev) = cache
            .rollouts
            .get(path)
            .filter(|prev| prev.size < *size && summary.truncated)
        {
            preserve_events(&mut summary, &prev.summary);
        }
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
    // cache warm instead of evicting unchanged entries every tick.
    if max_files >= MAX_ROLLOUT_FILES || before > MAX_ROLLOUT_FILES * 2 {
        cache.rollouts.retain(|path, _| keep.contains(path));
    }
    if cache.rollouts.len() != before {
        cache.dirty = true;
    }
    out
}

pub(super) fn collect(state: &AppState, home: &Path, limit: usize) -> Vec<RolloutSummary> {
    let mut cache = state.fusion.lock().unwrap();
    let result = scan_rollouts(home, &mut cache, limit);
    cache.persist(&state.data_dir);
    result
}

#[cfg(test)]
impl FusionCache {
    pub(super) fn len(&self) -> usize {
        self.rollouts.len()
    }
}

// Append-only logs can grow past the tail window during long tasks. Preserve
// older observations but never mix identities or duplicate the overlap.
fn preserve_events(next: &mut RolloutSummary, old: &RolloutSummary) {
    if old.session_id.is_none()
        || old.session_id != next.session_id
        || old.account_id != next.account_id
        || old.user_id != next.user_id
    {
        return;
    }
    if !next.usage.is_empty() && old.estimated != next.estimated {
        return;
    }
    if next.usage.is_empty() {
        next.estimated = old.estimated;
    }
    let cutoff = next.usage.first().map_or(i64::MAX, |e| e.at_ms);
    let keep = super::parser::MAX_USAGE_EVENTS.saturating_sub(next.usage.len());
    let end = old.usage.partition_point(|e| e.at_ms < cutoff);
    next.usage.splice(
        ..0,
        old.usage[end.saturating_sub(keep)..end].iter().cloned(),
    );
}

#[test]
fn overlapping_rollout_tails_do_not_double_count_or_cross_accounts() {
    let sample = |id: &str, times: &[i64]| RolloutSummary {
        session_id: Some("thread".into()),
        account_id: Some(id.into()),
        usage: times
            .iter()
            .map(|&at_ms| super::UsageEvent {
                at_ms,
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    let old = sample("a", &[1, 2, 3]);
    let mut next = sample("a", &[3, 4]);
    preserve_events(&mut next, &old);
    assert_eq!(
        next.usage.iter().map(|e| e.at_ms).collect::<Vec<_>>(),
        [1, 2, 3, 4]
    );
    let mut other = sample("b", &[3, 4]);
    preserve_events(&mut other, &old);
    assert_eq!(other.usage.len(), 2);
}
