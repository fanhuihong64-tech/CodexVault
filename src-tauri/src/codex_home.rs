use crate::model::{HistorySummary, SecretPayload, TaskCheckpoint};
use crate::util::{date_from_ms, home_dir, parse_time_to_iso};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const CODEX_TRACKED_FILES: [&str; 5] = [
    "session_index.jsonl",
    ".codex-global-state.json",
    ".codex-global-state.sqlite",
    "config.toml",
    "sqlite/codex.db",
];

#[derive(Debug, Clone, Default)]
pub struct HistoryInspection {
    pub summary: HistorySummary,
    pub tracked: BTreeMap<String, String>,
}

pub fn resolve_shared_codex_home() -> PathBuf {
    let raw = std::env::var("CODEX_HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let base = match raw {
        Some(v) => PathBuf::from(v),
        None => home_dir().join(".codex"),
    };
    std::path::absolute(&base).unwrap_or(base)
}

pub fn resolve_shared_auth_path() -> PathBuf {
    resolve_shared_codex_home().join("auth.json")
}

/// Match exact versioned filenames only. Never pick a WAL, backup or journal.
pub fn database(home: &Path, prefix: &str) -> Option<PathBuf> {
    let prefix = format!("{prefix}_");
    fs::read_dir(home)
        .ok()?
        .flatten()
        .filter_map(|item| {
            let name = item.file_name();
            let digits = name
                .to_str()?
                .strip_prefix(&prefix)?
                .strip_suffix(".sqlite")?;
            if !digits.bytes().all(|b| b.is_ascii_digit()) || !item.file_type().ok()?.is_file() {
                return None;
            }
            Some((digits.parse::<u32>().ok()?, item.path()))
        })
        .max_by_key(|item| item.0)
        .map(|item| item.1)
}

fn count_files(dir: &Path) -> u32 {
    const MAX_COUNT: u32 = 5000;
    let mut stack = vec![dir.to_path_buf()];
    let mut count: u32 = 0;
    while !stack.is_empty() && count < MAX_COUNT {
        let current = stack.pop().unwrap();
        let entries = match fs::read_dir(&current) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            if count >= MAX_COUNT {
                break;
            }
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                stack.push(entry.path());
            } else {
                count += 1;
            }
        }
    }
    count
}

fn stat_signature(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(info) => {
            if info.is_file() {
                let size = info.len();
                let mtime_ms = info
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                format!("{}:{}", size, mtime_ms)
            } else {
                "not-a-file".into()
            }
        }
        Err(_) => "missing".into(),
    }
}

pub fn inspect_history(codex_home: &Path) -> HistoryInspection {
    let session_files = count_files(&codex_home.join("sessions"));
    let archived_files = count_files(&codex_home.join("archived_sessions"));
    let mut tracked = BTreeMap::new();
    for name in CODEX_TRACKED_FILES {
        tracked.insert(name.to_string(), stat_signature(&codex_home.join(name)));
    }
    let state_db = database(codex_home, "state");
    let db_present = state_db.is_some();
    for path in [
        state_db,
        database(codex_home, "thread_history"),
        database(codex_home, "turn_metadata"),
    ]
    .into_iter()
    .flatten()
    {
        tracked.insert(path.display().to_string(), stat_signature(&path));
    }
    let config_present = tracked
        .get("config.toml")
        .map(|s| s != "missing")
        .unwrap_or(false);
    HistoryInspection {
        summary: HistorySummary {
            codex_home: codex_home.to_string_lossy().to_string(),
            session_files,
            archived_files,
            thread_database_present: db_present,
            config_present,
        },
        tracked,
    }
}

pub fn history_equals(before: &HistoryInspection, after: &HistoryInspection) -> bool {
    if before.summary.session_files != after.summary.session_files
        || before.summary.archived_files != after.summary.archived_files
        || before.summary.thread_database_present != after.summary.thread_database_present
        || before.summary.config_present != after.summary.config_present
    {
        return false;
    }
    before.tracked == after.tracked
}

pub fn serialize_codex_auth(
    secret: &SecretPayload,
    fallback_account_id: Option<&str>,
    last_refresh: &str,
    base: Option<&Value>,
) -> String {
    let mut tokens: Map<String, Value> = Map::new();
    if let Some(id_token) = &secret.id_token {
        tokens.insert("id_token".into(), json!(id_token));
    }
    if let Some(access) = &secret.access_token {
        tokens.insert("access_token".into(), json!(access));
    }
    if let Some(refresh) = &secret.refresh_token {
        tokens.insert("refresh_token".into(), json!(refresh));
    }
    let account_id = secret.account_id.as_deref().or(fallback_account_id);
    if let Some(acc) = account_id {
        tokens.insert("account_id".into(), json!(acc));
    }
    let mut root: Map<String, Value> = Map::new();
    if let Some(Value::Object(base_obj)) = base {
        for (k, v) in base_obj {
            if !matches!(k.as_str(), "OPENAI_API_KEY" | "tokens" | "last_refresh") {
                root.insert(k.clone(), v.clone());
            }
        }
    }
    root.insert("auth_mode".into(), json!("chatgpt"));
    root.insert("OPENAI_API_KEY".into(), Value::Null);
    root.insert("tokens".into(), Value::Object(tokens));
    root.insert("last_refresh".into(), json!(last_refresh));
    serde_json::to_string_pretty(&Value::Object(root)).unwrap_or_default() + "\n"
}

pub fn atomic_write_codex_file(file_path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = file_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let tmp = file_path.with_file_name(format!(
        "{}.codexvault-{}-{}.tmp",
        file_name,
        std::process::id(),
        crate::util::now_ms()
    ));
    fs::write(&tmp, content.as_bytes())?;
    // On Windows rename replaces the destination atomically. Never unlink
    // the existing login if replacement fails (for example a sharing violation).
    fs::rename(&tmp, file_path).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        err
    })
}

fn normalize_codex_cwd(value: Option<&str>) -> Option<String> {
    let s = value?;
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(s).trim();
    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_string())
    }
}

fn text_of(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn read_from_sqlite(codex_home: &Path) -> Option<TaskCheckpoint> {
    let db_path = database(codex_home, "state")?;
    let meta = fs::metadata(&db_path).ok()?;
    if !meta.is_file() || meta.len() < 100 {
        return None;
    }
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(&db_path, flags).ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(400));
    let extended_sql = "SELECT id, title, cwd, updated_at, rollout_path, name, preview, updated_at_ms, recency_at_ms FROM threads WHERE archived = 0 ORDER BY COALESCE(recency_at_ms, updated_at_ms, updated_at * 1000) DESC LIMIT 3";
    let mid_sql = "SELECT id, title, cwd, updated_at, rollout_path FROM threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 3";
    let old_sql = "SELECT id, title, cwd, updated_at, rollout_path FROM threads ORDER BY updated_at DESC LIMIT 3";

    if let Some(task) = try_query(&conn, extended_sql, true) {
        return Some(task);
    }
    if let Some(task) = try_query(&conn, mid_sql, false) {
        return Some(task);
    }
    try_query(&conn, old_sql, false)
}

fn try_query(conn: &rusqlite::Connection, sql: &str, extended: bool) -> Option<TaskCheckpoint> {
    let mut stmt = conn.prepare(sql).ok()?;
    let col_count = if extended { 9 } else { 5 };
    let mut rows = stmt.query([]).ok()?;
    let mut first: Option<Vec<rusqlite::types::Value>> = None;
    let mut count = 0;
    while let Ok(Some(row)) = rows.next() {
        let mut vals = Vec::with_capacity(col_count);
        let mut ok = true;
        for i in 0..col_count {
            match row.get::<usize, rusqlite::types::Value>(i) {
                Ok(v) => vals.push(v),
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        if first.is_none() {
            first = Some(vals);
        }
        count += 1;
        if count >= 3 {
            break;
        }
    }
    let vals = first?;
    let to_json = |v: &rusqlite::types::Value| -> Value {
        match v {
            rusqlite::types::Value::Null => Value::Null,
            rusqlite::types::Value::Integer(i) => json!(i),
            rusqlite::types::Value::Real(f) => json!(f),
            rusqlite::types::Value::Text(s) => json!(s),
            rusqlite::types::Value::Blob(b) => json!(String::from_utf8_lossy(b).to_string()),
        }
    };
    let j: Vec<Value> = vals.iter().map(to_json).collect();
    let id = match &j[0] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let title_raw = text_of(j.get(1));
    let cwd = normalize_codex_cwd(j.get(2).and_then(|v| v.as_str()));
    let updated_raw = j.get(3).cloned().unwrap_or(Value::Null);
    let rollout_path = j.get(4).and_then(|v| v.as_str()).map(|s| s.to_string());

    let (name, preview, updated_val) = if extended {
        (
            text_of(j.get(5)),
            text_of(j.get(6)),
            j.get(8)
                .filter(|v| !v.is_null())
                .or_else(|| j.get(7))
                .cloned(),
        )
    } else {
        (None, None, Some(updated_raw.clone()))
    };
    let preview_line = preview
        .and_then(|p| p.lines().next().map(|l| l.trim().to_string()))
        .filter(|s| !s.is_empty());
    let title = name
        .or(title_raw)
        .or(preview_line)
        .unwrap_or_else(|| "未命名任务".into());
    let updated_at = parse_time_to_iso(updated_val.as_ref()).or_else(|| {
        if updated_raw.is_string() {
            updated_raw.as_str().map(|s| s.to_string())
        } else {
            None
        }
    });
    Some(TaskCheckpoint {
        thread_id: if id.is_empty() { None } else { Some(id) },
        title,
        cwd,
        updated_at,
        rollout_path,
        source: "sqlite".into(),
        session_files: 0,
        archived_files: 0,
    })
}

fn latest_session_file(sessions_dir: &Path) -> Option<TaskCheckpoint> {
    let mut stack = vec![sessions_dir.to_path_buf()];
    let mut best: Option<(PathBuf, u128)> = None;
    let mut visited = 0usize;
    while !stack.is_empty() && visited < 4000 {
        let dir = stack.pop().unwrap();
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited >= 4000 {
                break;
            }
            let path = entry.path();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                stack.push(path);
            } else {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.ends_with(".jsonl") {
                    if let Ok(meta) = fs::metadata(&path) {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis())
                            .unwrap_or(0);
                        if best.as_ref().map(|(_, m)| mtime > *m).unwrap_or(true) {
                            best = Some((path, mtime));
                        }
                    }
                }
            }
        }
    }
    best.map(|(path, mtime)| TaskCheckpoint {
        title: "最近 Codex 会话".into(),
        updated_at: Some(date_from_ms(mtime as i64)),
        rollout_path: Some(path.to_string_lossy().to_string()),
        source: "session_file".into(),
        ..Default::default()
    })
}

pub fn read_task_checkpoint(
    codex_home: &Path,
    session_files: u32,
    archived_files: u32,
) -> TaskCheckpoint {
    let found =
        read_from_sqlite(codex_home).or_else(|| latest_session_file(&codex_home.join("sessions")));
    match found {
        Some(mut task) => {
            task.session_files = session_files;
            task.archived_files = archived_files;
            task
        }
        None => TaskCheckpoint {
            title: if session_files + archived_files > 0 {
                "继续上次 Codex 会话".into()
            } else {
                String::new()
            },
            source: "none".into(),
            session_files,
            archived_files,
            ..Default::default()
        },
    }
}

pub fn build_resume_prompt(
    title: &str,
    cwd: Option<&str>,
    from_name: Option<&str>,
    to_name: &str,
) -> String {
    let mut lines = vec![
        format!("继续上一个任务「{}」。", title),
        format!(
            "Codex 账户已切换为 {}{}。",
            to_name,
            from_name
                .map(|f| format!("（原账户：{}）", f))
                .unwrap_or_default()
        ),
        "请先读取当前项目状态，确认上次进度，然后从中断处接着完成，不要重复已经完成的工作。".into(),
    ];
    if let Some(dir) = cwd {
        if !dir.is_empty() {
            lines.push(format!("工作目录：{}", dir));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_numeric_database_is_tracked() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        for file in ["state_9.sqlite", "state_11.sqlite-wal", "state_tmp.sqlite"] {
            fs::write(root.join(file), "old").unwrap();
        }
        let before = inspect_history(&root);
        fs::write(root.join("state_10.sqlite"), "new").unwrap();
        assert_eq!(database(&root, "state"), Some(root.join("state_10.sqlite")));
        assert!(!history_equals(&before, &inspect_history(&root)));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn serializes_auth_preserving_base() {
        let secret = SecretPayload {
            access_token: Some("at".into()),
            refresh_token: Some("rt".into()),
            id_token: Some("it".into()),
            account_id: Some("acc".into()),
            ..Default::default()
        };
        let base = json!({"auth_mode": "apikey", "tokens": {"old": 1}, "extra": true});
        let out = serialize_codex_auth(
            &secret,
            Some("fallback"),
            "2026-01-01T00:00:00.000Z",
            Some(&base),
        );
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["auth_mode"], "chatgpt");
        assert_eq!(v["extra"], true);
        assert!(v["OPENAI_API_KEY"].is_null());
        assert_eq!(v["tokens"]["account_id"], "acc");
        assert_eq!(v["tokens"]["access_token"], "at");
        assert!(out.ends_with('\n'));
    }
}
