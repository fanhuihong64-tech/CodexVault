use super::ThreadRow;
use crate::codex_home;
use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use rusqlite::OpenFlags;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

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

pub(super) fn read_threads(codex_home: &Path, limit: u32) -> (bool, Vec<ThreadRow>) {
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

pub(super) fn normalize_path(raw: &str) -> String {
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(raw).trim();
    stripped
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub(super) fn read_projects(codex_home: &Path) -> HashMap<String, String> {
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

pub(super) fn project_for(cwd: Option<&str>, projects: &HashMap<String, String>) -> Option<String> {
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
