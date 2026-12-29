//! Three independent actions: navigate, confirm a read-only turn, or execute a scoped handoff.
mod unattended;
mod worker;
pub(crate) use unattended::{allows, dispatch, exhausted, prepare, project, recheck};
mod context;
mod evidence;
mod followup;
use crate::model::ResumePoint;
use crate::model::StoredAccount;
pub(crate) use evidence::failure_time;
pub(crate) use followup::continue_once;

pub(crate) fn busy() -> bool {
    crate::fusion::recent_activity()
}

pub(crate) fn turn_active(tail: &str, truncated: bool, age_ms: i64) -> bool {
    for line in tail.lines().rev() {
        if !line.contains("event_msg") {
            continue;
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if event["type"] != "event_msg" {
            continue;
        }
        match event
            .pointer("/payload/type")
            .and_then(|kind| kind.as_str())
        {
            Some("task_complete" | "turn_complete" | "turn_aborted" | "task_cancelled") => {
                return false
            }
            Some("error")
                if event
                    .pointer("/payload/codex_error_info")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| {
                        matches!(s, "usage_limit_exceeded" | "usageLimitExceeded")
                    }) =>
            {
                return false
            }
            Some("task_started" | "turn_started" | "user_message") => return true,
            _ => {}
        }
    }
    truncated || age_ms < 30_000
}

fn thread_url(id: Option<&str>) -> Result<String, String> {
    let id = id
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .filter(|id| !id.is_nil())
        .ok_or("未找到有效的会话 ID，请复制续接指令。")?;
    Ok(format!("codex://threads/{id}"))
}

pub(crate) async fn inspect(
    point: &ResumePoint,
    account: &StoredAccount,
) -> Result<(std::path::PathBuf, crate::app_server::ThreadCheck), String> {
    let id = point.task.thread_id.as_deref();
    thread_url(id)?;
    let core = tauri::async_runtime::spawn_blocking(crate::capabilities::installed_core)
        .await
        .ok()
        .flatten()
        .ok_or("找不到 Codex 内置 CLI，请手动打开会话。")?;
    let checked = crate::app_server::check_thread(
        &core,
        id.unwrap_or_default(),
        account.email.as_deref(),
        account.user_id.as_deref(),
    )
    .await?;
    if !checked.login_matches || !checked.readable {
        return Err("未能核实当前登录或原会话状态，请手动核对。".into());
    }
    Ok((core, checked))
}

pub(crate) async fn verified_reopen(
    point: &mut ResumePoint,
    account: &StoredAccount,
) -> Result<(), String> {
    if point.task.source != "sqlite" {
        return Err("缺少会话索引，请手动打开原会话。".into());
    }
    let (_, checked) = inspect(point, account).await?;
    if busy() {
        return Err("检测到运行中的任务，已保留断点。".into());
    }
    reopen(point)?;
    point.status = "opened".into();
    if checked.quota_failure && point.task.cwd.is_some() && point.task.cwd == checked.cwd {
        point.interrupted_turn = checked.turn;
    }
    Ok(())
}

pub(crate) fn reopen(point: &ResumePoint) -> Result<(), String> {
    let url = thread_url(point.task.thread_id.as_deref())?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg(url)
            .creation_flags(0x08000000)
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开 Codex 会话，请复制续接指令。".into())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("请在 Codex 中手动恢复会话。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deep_link_only_accepts_a_thread_uuid() {
        let id = "018f4444-1111-7777-8888-000000000001";
        assert_eq!(
            thread_url(Some(id)).unwrap(),
            format!("codex://threads/{id}")
        );
        for invalid in [
            None,
            Some("new"),
            Some("../other?prompt=run"),
            Some("00000000-0000-0000-0000-000000000000"),
        ] {
            assert!(thread_url(invalid).is_err());
        }
    }
    #[test]
    fn automated_actions_wait_until_the_turn_ends() {
        let event = |name: &str| {
            serde_json::json!({"type":"event_msg","payload":{"type":name}}).to_string()
        };
        let start = event("task_started");
        assert!(turn_active(&start, false, 1));
        for end in ["task_complete", "turn_aborted"] {
            assert!(!turn_active(
                &format!("{}\n{}", start, event(end)),
                false,
                0
            ));
        }
        assert!(turn_active("partial", true, 50000));
        assert!(!turn_active("partial", false, 50000));
    }
}

#[tauri::command]
pub async fn pick_project(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择允许自动续接的项目目录")
        .pick_folder(move |path| {
            let _ = tx.send(path);
        });
    let Some(path) = rx.await.map_err(|_| "已取消选择。")? else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|_| "无法读取目录。")?;
    project(&path.to_string_lossy()).map(Some)
}
