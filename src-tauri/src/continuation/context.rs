//! Preserve the original rollout prefix across the account transition. Missing
//! tool results make replay unsafe, even when the turn ended with a quota error.
use crate::{
    codex_home,
    model::{ContextSeal, TaskCheckpoint},
    util,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read},
    path::Path,
};

fn open(task: &TaskCheckpoint) -> Option<File> {
    let id = uuid::Uuid::parse_str(task.thread_id.as_deref()?).ok()?;
    let file = Path::new(task.rollout_path.as_deref()?)
        .canonicalize()
        .ok()?;
    let sessions = codex_home::resolve_shared_codex_home()
        .join("sessions")
        .canonicalize()
        .ok()?;
    if !file.starts_with(sessions)
        || !file
            .file_name()?
            .to_str()?
            .ends_with(&format!("-{id}.jsonl"))
    {
        return None;
    }
    File::open(file).ok()
}

pub(super) fn seal(task: &TaskCheckpoint, turn: &str) -> Option<ContextSeal> {
    let file = open(task)?;
    let len = file.metadata().ok()?.len();
    let result = inspect(file.take(len), turn, task.thread_id.as_deref()?)?;
    (result.bytes == len).then_some(result)
}

fn inspect(input: impl Read, turn: &str, thread: &str) -> Option<ContextSeal> {
    let mut reader = BufReader::new(input);
    let mut line = Vec::new();
    let mut digest = Sha256::new();
    let mut bytes = 0;
    let mut started = false;
    let mut pending = HashSet::new();
    loop {
        line.clear();
        let n = reader
            .by_ref()
            .take(32 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .ok()?;
        if n == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            return None;
        }
        digest.update(&line);
        let first = bytes == 0;
        bytes += n as u64;
        if !first && !started && memchr::memmem::find(&line, turn.as_bytes()).is_none() {
            continue;
        }
        let event: Value = serde_json::from_slice(&line).ok()?;
        let p = &event["payload"];
        if first && (event["type"] != "session_meta" || p["id"] != thread) {
            return None;
        }
        if event["type"] == "event_msg" {
            match p["type"].as_str()? {
                "task_started" | "turn_started" if started => return None,
                "task_started" | "turn_started" => started = p["turn_id"] == turn,
                "turn_aborted" | "task_cancelled" if started => return None,
                _ => {}
            }
        } else if started && event["type"] == "response_item" {
            match p["type"].as_str()? {
                "function_call" | "custom_tool_call" => {
                    if !pending.insert(p["call_id"].as_str()?.to_owned()) {
                        return None;
                    }
                }
                "function_call_output" | "custom_tool_call_output" => {
                    pending.remove(p["call_id"].as_str()?);
                }
                "local_shell_call" if p["status"] != "completed" => return None,
                _ => {}
            }
        }
    }
    if !started || !pending.is_empty() {
        return None;
    }
    Some(ContextSeal {
        bytes,
        sha256: util::hex_encode(&digest.finalize()),
    })
}

pub(super) fn unchanged(task: &TaskCheckpoint, seal: &ContextSeal) -> bool {
    open(task)
        .and_then(|mut file| verify(&mut file, seal))
        .is_some()
}

fn verify(file: &mut impl Read, seal: &ContextSeal) -> Option<()> {
    let mut hash = Sha256::new();
    if std::io::copy(&mut file.take(seal.bytes), &mut hash).ok()? != seal.bytes
        || util::hex_encode(&hash.finalize()) != seal.sha256
    {
        return None;
    }
    // A metadata write from thread/resume is safe. A new message or tool is not.
    let mut suffix = Vec::new();
    file.take(1024 * 1024).read_to_end(&mut suffix).ok()?;
    if suffix.len() >= 1024 * 1024 {
        return None;
    }
    for line in suffix.split(|c| *c == b'\n').filter(|l| !l.is_empty()) {
        let v: Value = serde_json::from_slice(line).ok()?;
        if v["type"] != "session_meta"
            && v["type"] != "turn_context"
            && !(v["type"] == "event_msg"
                && matches!(
                    v["payload"]["type"].as_str(),
                    Some("token_count" | "thread_settings_applied")
                ))
        {
            return None;
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn original_prefix_and_all_tool_results_are_required() {
        let base=concat!("{\"type\":\"session_meta\",\"payload\":{\"id\":\"t\"}}\n","{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"abc\"}}\n","{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"call_id\":\"tool\"}}\n");
        assert!(inspect(base.as_bytes(), "abc", "t").is_none());
        let full=format!("{base}{{\"type\":\"response_item\",\"payload\":{{\"type\":\"function_call_output\",\"call_id\":\"tool\"}}}}\n");
        let seal = inspect(full.as_bytes(), "abc", "t").unwrap();
        assert!(verify(&mut full.as_bytes(), &seal).is_some());
        let settings =
            serde_json::json!({"type":"event_msg","payload":{"type":"thread_settings_applied"}});
        assert!(verify(&mut format!("{full}{settings}\n").as_bytes(), &seal).is_some());
        assert!(verify(&mut base.as_bytes(), &seal).is_none());
        assert!(verify(&mut full.replace("abc", "def").as_bytes(), &seal).is_none());
        assert!(verify(&mut format!("{full}{base}").as_bytes(), &seal).is_none());
    }
}
