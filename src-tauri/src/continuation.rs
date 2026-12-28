//! Reopen an existing thread by its validated ID only. Never submit a turn.
use crate::model::ResumePoint;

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
