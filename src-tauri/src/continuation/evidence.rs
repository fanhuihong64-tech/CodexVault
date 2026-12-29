//! A reloaded Codex thread can omit the structured turn error. Inspect only
//! the latest turn and only an indexed session inside the local sessions root.
use crate::{codex_home, util};
use serde_json::Value;
use std::path::Path;

pub(crate) fn failure_time(thread: &Value, turn: &Value) -> Option<i64> {
    if !matches!(
        turn["status"].as_str(),
        Some("failed" | "interrupted" | "completed")
    ) || !turn["error"].is_null()
    {
        return None;
    }
    let id = uuid::Uuid::parse_str(thread["id"].as_str()?).ok()?;
    let path = Path::new(thread["path"].as_str()?).canonicalize().ok()?;
    let sessions = codex_home::resolve_shared_codex_home()
        .join("sessions")
        .canonicalize()
        .ok()?;
    if !path.starts_with(sessions)
        || !path
            .file_name()?
            .to_str()?
            .ends_with(&format!("-{id}.jsonl"))
    {
        return None;
    }
    let (tail, _) = crate::fusion::read_tail(&path, 4 * 1024 * 1024).ok()?;
    parse(&tail, turn["id"].as_str()?)
}

fn parse(tail: &str, turn: &str) -> Option<i64> {
    let mut failed = None;
    for line in tail.lines().rev().filter(|l| !l.trim().is_empty()) {
        let v: Value = serde_json::from_str(line).ok()?;
        if v["type"] != "event_msg" {
            if failed.is_none() && v["type"] == "response_item" {
                return None;
            }
            continue;
        }
        let p = &v["payload"];
        match p["type"].as_str()? {
            "turn_aborted" | "task_cancelled" => return None,
            "task_complete" | "turn_complete" if !p["error"].is_null() => {
                if failed.is_some()
                    || p["turn_id"] != turn
                    || !p["last_agent_message"].is_null()
                    || !matches!(
                        p["error"]["codex_error_info"].as_str(),
                        Some("usage_limit_exceeded" | "usageLimitExceeded")
                    )
                {
                    return None;
                }
                failed = Some(util::parse_iso_ms(v["timestamp"].as_str())?);
            }
            "task_complete" | "turn_complete"
                if failed.is_none()
                    && p["turn_id"] == turn
                    && p["last_agent_message"].is_null() => {}
            "task_complete" | "turn_complete" => return None,
            "task_started" | "turn_started" => return failed.filter(|_| p["turn_id"] == turn),
            "error" if failed.is_none() => {
                if !matches!(
                    p["codex_error_info"].as_str(),
                    Some("usage_limit_exceeded" | "usageLimitExceeded")
                ) {
                    return None;
                }
                failed = Some(util::parse_iso_ms(v["timestamp"].as_str())?);
            }
            "token_count" | "thread_settings_applied" => {}
            _ if failed.is_none() => return None,
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn log_needs_the_exact_terminal_error_and_turn() {
        let event = |p: Value| {
            serde_json::json!({"timestamp":"2026-12-01T10:00:00Z","type":"event_msg","payload":p})
                .to_string()
        };
        let start = event(serde_json::json!({"type":"task_started","turn_id":"a"}));
        let error =
            event(serde_json::json!({"type":"error","codex_error_info":"usage_limit_exceeded"}));
        let end = event(
            serde_json::json!({"type":"task_complete","turn_id":"a","last_agent_message":null}),
        );
        let nested = event(
            serde_json::json!({"type":"task_complete","turn_id":"a","error":{"codex_error_info":"usage_limit_exceeded"}}),
        );
        assert!(parse(&format!("{start}\n{nested}"), "a").is_some());
        assert!(parse(&format!("{start}\n{nested}"), "b").is_none());
        let log = format!("{start}\n{error}\n{end}");
        assert!(parse(&log, "a").is_some());
        let settings = event(serde_json::json!({"type":"thread_settings_applied"}));
        assert!(parse(&format!("{log}\n{settings}"), "a").is_some());
        assert!(parse(&log, "b").is_none());
        assert!(parse(&error, "a").is_none());
        assert!(parse(
            &log.replace("usage_limit_exceeded", "rate_limit_exceeded"),
            "a"
        )
        .is_none());
        for kind in [
            "turn_aborted",
            "user_message",
            "agent_message",
            "task_started",
        ] {
            let next = event(serde_json::json!({"type":kind}));
            assert!(parse(&format!("{log}\n{next}"), "a").is_none());
        }
    }
}
