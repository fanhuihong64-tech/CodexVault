use super::AppState;
use crate::model::NetworkHistoryBucket;
use crate::model::NetworkHistoryEntry;
use crate::model::NetworkHistorySummary;
use serde_json::json;
use serde_json::Map;
use std::fs;
use std::path::Path;

const MAX_HISTORY: usize = 2000;
pub(super) fn load_history(data_dir: &Path) -> Vec<NetworkHistoryEntry> {
    let path = data_dir.join("logs").join("network-history.jsonl");
    let text = fs::read_to_string(path).unwrap_or_default();
    let mut out: Vec<NetworkHistoryEntry> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<NetworkHistoryEntry>(line).ok())
        .collect();
    trim(&mut out);
    out
}

fn append_history(data_dir: &Path, entry: &NetworkHistoryEntry) {
    let dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("network-history.jsonl");
    let line = serde_json::to_string(entry).unwrap_or_default();
    use std::io::Write;
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{}", line);
    }
}

pub(super) fn record(state: &AppState, entry: NetworkHistoryEntry) -> NetworkHistorySummary {
    let mut history = state.network_history.lock().unwrap();
    append_history(&state.data_dir, &entry);
    history.push(entry);
    trim(&mut history);
    summarize_history(&history)
}

fn trim(history: &mut Vec<NetworkHistoryEntry>) {
    if history.len() > MAX_HISTORY {
        history.drain(..history.len() - MAX_HISTORY);
    }
}

fn summarize_history(entries: &[NetworkHistoryEntry]) -> NetworkHistorySummary {
    let now_dt = chrono::Utc::now();
    let now_secs = now_dt.timestamp();
    let window_minutes = 60u32;
    let recent: Vec<&NetworkHistoryEntry> = entries
        .iter()
        .filter(|e| {
            chrono::DateTime::parse_from_rfc3339(&e.at)
                .map(|d| now_secs - d.timestamp() <= (window_minutes as i64) * 60)
                .unwrap_or(false)
        })
        .collect();
    let total = recent.len() as u32;
    let ok = recent.iter().filter(|e| e.severity == "ok").count() as u32;
    let mut by_cause = Map::new();
    for entry in &recent {
        let count = by_cause
            .get(&entry.cause)
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        by_cause.insert(entry.cause.clone(), json!(count + 1));
    }
    let bucket_count = 10usize;
    let bucket_secs = (window_minutes as i64 * 60) / bucket_count as i64;
    let mut buckets: Vec<NetworkHistoryBucket> = (0..bucket_count)
        .map(|i| {
            let start =
                now_dt - chrono::Duration::seconds((bucket_count - 1 - i) as i64 * bucket_secs);
            NetworkHistoryBucket {
                start: start.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                ..Default::default()
            }
        })
        .collect();
    for entry in &recent {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&entry.at) {
            let age = now_secs - dt.timestamp();
            if age >= 0 && age < (window_minutes as i64) * 60 {
                let idx = bucket_count - 1 - ((age / bucket_secs) as usize).min(bucket_count - 1);
                match entry.severity.as_str() {
                    "ok" => buckets[idx].ok += 1,
                    "warn" => buckets[idx].warn += 1,
                    _ => buckets[idx].danger += 1,
                }
            }
        }
    }
    NetworkHistorySummary {
        window_minutes,
        total,
        ok_rate: if total > 0 {
            (ok as f64) / (total as f64)
        } else {
            0.0
        },
        by_cause,
        buckets,
        latest: entries.last().cloned(),
    }
}

#[tauri::command]
pub fn clear_network_history(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut history = state.network_history.lock().unwrap();
    let path = state.data_dir.join("logs").join("network-history.jsonl");
    fs::write(path, "").map_err(|e| e.to_string())?;
    history.clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_caps_both_loaded_and_live_samples_and_ignores_partial_lines() {
        let root = std::env::temp_dir().join(crate::util::new_uuid());
        let sample = NetworkHistoryEntry {
            at: crate::util::now_iso(),
            severity: "ok".into(),
            cause: "healthy".into(),
            ..Default::default()
        };
        append_history(&root, &sample);
        let path = root.join("logs/network-history.jsonl");
        let mut text = fs::read_to_string(&path).unwrap();
        text.push_str("{incomplete");
        fs::write(path, text).unwrap();
        let mut samples = load_history(&root);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(samples.len(), 1);
        samples[0].cause = "oldest".into();
        samples.resize(MAX_HISTORY + 1, sample);
        trim(&mut samples);
        assert_eq!(samples.len(), MAX_HISTORY);
        let report = summarize_history(&samples);
        assert_eq!(report.ok_rate, 1.0);
        assert_eq!(report.by_cause["healthy"], MAX_HISTORY);
        assert!(!report.by_cause.contains_key("oldest"));
    }
}
