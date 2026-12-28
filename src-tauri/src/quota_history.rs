//! Append-only quota history used by the live sparklines. One compact JSON line
//! per successful refresh; reads take the newest points for one account.

use crate::model::{QuotaHistory, QuotaHistoryPoint};
use crate::util;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_LIMIT: usize = 240;
const PRUNE_BYTES: u64 = 512 * 1024;
const PRUNE_KEEP: usize = 4000;

#[derive(serde::Serialize, serde::Deserialize)]
struct Entry {
    #[serde(rename = "a")]
    account_id: String,
    #[serde(rename = "t")]
    at: String,
    #[serde(rename = "p", default, skip_serializing_if = "Option::is_none")]
    primary: Option<f64>,
    #[serde(rename = "s", default, skip_serializing_if = "Option::is_none")]
    secondary: Option<f64>,
}

fn history_path(data_dir: &Path) -> PathBuf {
    data_dir.join("logs").join("quota-history.jsonl")
}

pub fn record(data_dir: &Path, account_id: &str, at: &str, primary: Option<f64>, secondary: Option<f64>) {
    if account_id.is_empty() || at.is_empty() || (primary.is_none() && secondary.is_none()) {
        return;
    }
    let dir = data_dir.join("logs");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let entry = Entry {
        account_id: account_id.to_string(),
        at: at.to_string(),
        primary,
        secondary,
    };
    let Ok(line) = serde_json::to_string(&entry) else {
        return;
    };
    let path = history_path(data_dir);
    let written = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| writeln!(file, "{line}"));
    if written.is_ok() {
        prune_if_needed(&path);
    }
}

fn prune_if_needed(path: &Path) {
    let Ok(meta) = fs::metadata(path) else { return };
    if meta.len() < PRUNE_BYTES {
        return;
    }
    let text = fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= PRUNE_KEEP {
        return;
    }
    let mut keep = lines[lines.len() - PRUNE_KEEP..].join("\n");
    keep.push('\n');
    let _ = util::atomic_write(path, keep.as_bytes());
}

pub fn read(data_dir: &Path, account_id: &str, limit: usize) -> QuotaHistory {
    let limit = limit.clamp(2, MAX_LIMIT);
    let text = fs::read_to_string(history_path(data_dir)).unwrap_or_default();
    let mut points = Vec::new();
    let mut last_at: Option<String> = None;
    for line in text.lines().rev() {
        let Ok(entry) = serde_json::from_str::<Entry>(line) else {
            continue;
        };
        if entry.account_id != account_id {
            continue;
        }
        // A retry can record the same fetch timestamp twice; keep one point.
        if last_at.as_deref() == Some(entry.at.as_str()) {
            continue;
        }
        last_at = Some(entry.at.clone());
        points.push(QuotaHistoryPoint {
            at: entry.at,
            primary: entry.primary,
            secondary: entry.secondary,
        });
        if points.len() >= limit {
            break;
        }
    }
    points.reverse();
    QuotaHistory {
        account_id: account_id.to_string(),
        points,
        fetched_at: util::now_iso(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vault-quota-history-{}", util::new_uuid()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn newest_points_are_returned_in_order_and_scoped_per_account() {
        let dir = temp_dir();
        for (account, at, primary) in [
            ("a", "2026-01-01T00:00:00.000Z", 90.0),
            ("b", "2026-01-01T00:01:00.000Z", 10.0),
            ("a", "2026-01-01T00:02:00.000Z", 80.0),
            ("a", "2026-01-01T00:02:00.000Z", 80.0),
            ("a", "2026-01-01T00:03:00.000Z", 70.0),
        ] {
            record(&dir, account, at, Some(primary), None);
        }
        let history = read(&dir, "a", 10);
        let ats: Vec<&str> = history.points.iter().map(|p| p.at.as_str()).collect();
        assert_eq!(ats, ["2026-01-01T00:00:00.000Z", "2026-01-01T00:02:00.000Z", "2026-01-01T00:03:00.000Z"]);
        assert_eq!(history.points.last().unwrap().primary, Some(70.0));
        assert!(read(&dir, "missing", 10).points.is_empty());
        let limited = read(&dir, "a", 2);
        assert_eq!(limited.points.len(), 2);
        assert_eq!(limited.points[1].primary, Some(70.0));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn empty_or_blank_readings_are_not_recorded() {
        let dir = temp_dir();
        record(&dir, "a", "", Some(1.0), None);
        record(&dir, "a", "2026-01-01T00:00:00.000Z", None, None);
        assert!(!history_path(&dir).exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
