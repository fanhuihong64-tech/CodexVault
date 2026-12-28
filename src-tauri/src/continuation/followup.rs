//! One user-confirmed, read-only follow-up. No arbitrary prompt or path from IPC.
use super::{busy, inspect};
use crate::{
    model::ResumePoint,
    service::{get_snapshot_inner, AppState},
    util,
};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const PROMPT:&str="仅根据此会话上下文继续上次因额度中断的分析，简要说明已完成的工作和下一步。不要调用任何工具，不要修改文件，不要执行外部操作。";

fn same_turn(point: &ResumePoint, check: &crate::app_server::ThreadCheck, now: i64) -> bool {
    point.task.source == "sqlite"
        && point.status == "opened"
        && util::parse_iso_ms(Some(&point.created_at))
            .is_some_and(|created| (0..=3_600_000).contains(&(now - created)))
        && check.login_matches
        && check.readable
        && point.task.cwd.is_some()
        && point.task.cwd == check.cwd
        && check.quota_failure
        && check.turn.is_some()
        && point.interrupted_turn == check.turn
}

// Neither a zero exit code nor a successful thread open confirms a completed turn.
fn completed(bytes: &[u8], id: &str) -> bool {
    let mut started = false;
    let mut done = false;
    for line in bytes.split(|b| *b == b'\n').filter(|s| !s.is_empty()) {
        let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
            return false;
        };
        match event["type"].as_str() {
            Some("thread.started") if event["thread_id"] == id && !started => started = true,
            Some("thread.started" | "turn.failed" | "error") => return false,
            Some("turn.completed") if started => done = true,
            _ => {}
        }
    }
    done
}

async fn run(core: &Path, dir: &Path, id: &str) -> bool {
    let mut cmd = Command::new(core);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let Ok(mut child) = cmd
        .current_dir(dir)
        .env("CODEX_HOME", crate::codex_home::resolve_shared_codex_home())
        .args([
            "exec",
            "--sandbox",
            "read-only",
            "--ignore-user-config",
            "--web-search",
            "disabled",
            "--json",
            "resume",
            id,
            PROMPT,
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    else {
        return false;
    };
    let Some(out) = child.stdout.take() else {
        return false;
    };
    let mut bytes = Vec::new();
    const LIMIT: u64 = 2 * 1024 * 1024;
    timeout(Duration::from_secs(120), async {
        out.take(LIMIT).read_to_end(&mut bytes).await.is_ok()
            && bytes.len() < LIMIT as usize
            && child.wait().await.is_ok_and(|s| s.success())
            && completed(&bytes, id)
    })
    .await
    .unwrap_or(false)
}

pub(crate) async fn continue_once(state: &AppState, point: &ResumePoint) -> Result<(), String> {
    let account = state
        .store
        .lock()
        .unwrap()
        .get_account(&point.to_account_id)
        .ok_or("账户已移除。")?;
    let (core, check) = inspect(point, &account).await?;
    if !same_turn(point, &check, util::now_ms()) || busy() {
        return Err("断点已过期、最新一轮已变化或任务仍在运行，请打开会话核对。".into());
    }
    let dir = Path::new(point.task.cwd.as_deref().ok_or("缺少原项目路径。")?);
    if !dir.is_absolute() || dir.to_string_lossy().starts_with(['\\', '/']) || !dir.is_dir() {
        return Err("原项目路径不可用，请手动继续。".into());
    }
    let id = point.task.thread_id.as_deref().ok_or("缺少会话 ID。")?;
    let snapshot = get_snapshot_inner(state);
    if !snapshot
        .runtime
        .is_some_and(|r| r.auth_matches_active && r.token_usable)
    {
        return Err("本机登录已变化，请核对当前账户。".into());
    }
    // Consume before launching. A crash or timeout must never replay the request.
    let mut next = point.clone();
    next.status = "unconfirmed".into();
    next.interrupted_turn = None;
    {
        let mut store = state.store.lock().unwrap();
        if store.active_account_id.as_ref() != Some(&point.to_account_id)
            || !store.resume_point.as_ref().is_some_and(|p| {
                p.id == point.id
                    && p.status == point.status
                    && p.interrupted_turn == point.interrupted_turn
            })
        {
            return Err("账户或断点已变化。".into());
        }
        super::unattended::claim(&state.data_dir, point)?;
        store.set_resume_point(Some(next.clone()))?;
    }
    if run(&core, dir, id).await {
        next.status = "continued".into();
        let mut store = state.store.lock().unwrap();
        if store
            .resume_point
            .as_ref()
            .is_some_and(|p| p.id == point.id)
        {
            store.set_resume_point(Some(next))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_same_fresh_unconsumed_failure() {
        let now = util::now_ms();
        let mut p = ResumePoint {
            created_at: util::date_from_ms(now),
            status: "opened".into(),
            interrupted_turn: Some("one".into()),
            ..Default::default()
        };
        p.task.source = "sqlite".into();
        p.task.cwd = Some("project".into());
        let mut check = crate::app_server::ThreadCheck {
            ended: None,
            cwd: p.task.cwd.clone(),
            login_matches: true,
            readable: true,
            turn: Some("one".into()),
            quota_failure: true,
        };
        assert!(same_turn(&p, &check, now));
        assert!(!same_turn(&p, &check, now + 3600001));
        check.cwd = Some("other".into());
        assert!(!same_turn(&p, &check, now));
        check.cwd = p.task.cwd.clone();
        check.turn = Some("two".into());
        assert!(!same_turn(&p, &check, now));
        check.turn = Some("one".into());
        p.status = "unconfirmed".into();
        assert!(!same_turn(&p, &check, now));
    }
    #[test]
    fn events_must_confirm_exact_thread_and_turn_completion() {
        let start = r#"{"type":"thread.started","thread_id":"a"}"#;
        let done = r#"{"type":"turn.completed"}"#;
        let success = format!("{start}\n{done}");
        assert!(completed(success.as_bytes(), "a"));
        assert!(!completed(success.as_bytes(), "b"));
        assert!(!completed(start.as_bytes(), "a"));
        assert!(!completed(done.as_bytes(), "a"));
        assert!(!completed(
            format!("{success}\n{{\"type\":\"turn.failed\"}}").as_bytes(),
            "a"
        ));
    }
}
