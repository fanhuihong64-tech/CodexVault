//! The same App Server process verifies the resumed thread and starts ONE turn.
//! It cannot accept arbitrary webview prompts or approve any server request.
use super::unattended::{authorized, commit_start, project};
use crate::{app_server, capabilities, model::ResumePoint, service::AppState};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines, Take},
    process::{ChildStdin, ChildStdout},
    time::{timeout, Duration},
};

const CONTINUE:&str="继续本会话中因额度耗尽而中断的原任务。先核对上轮工具结果、工作树和测试状态，保留用户的已有改动，只完成尚未完成的步骤。可以在授权项目内编辑代码和运行本地构建、测试命令。不要重复已有副作用的操作，不得发布、推送、部署、发送消息、访问凭据或执行破坏性操作。若无法确认某命令是否已完成，或原始要求不清楚，停止并说明需要人工确认的事项。";
struct Channel {
    early: Vec<Value>,
    input: ChildStdin,
    output: Lines<BufReader<Take<ChildStdout>>>,
}

impl Channel {
    async fn send(&mut self, message: Value) -> Option<()> {
        self.input
            .write_all(format!("{message}\n").as_bytes())
            .await
            .ok()
    }
    async fn receive(&mut self) -> Option<Value> {
        let line = self.output.next_line().await.ok()??;
        let msg: Value = serde_json::from_str(&line).ok()?;
        // Fail closed on approval, tool and user-input requests.
        if msg.get("method").is_some() && msg.get("id").is_some() {
            return None;
        }
        Some(msg)
    }
    async fn rpc(&mut self, id: u64, method: &str, params: Value) -> Option<Value> {
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut msg = self.receive().await?;
            if method == "turn/start" && msg["method"] == "turn/completed" {
                // Stdio notifications can be delivered before the RPC response.
                // Match both IDs after the response, never resubmit a lost turn.
                if self.early.len() == 8 {
                    return None;
                }
                self.early.push(msg);
                continue;
            }
            if msg["id"] == id {
                return msg
                    .get_mut("result")
                    .filter(|v| v.is_object())
                    .map(Value::take);
            }
        }
    }
    async fn resume(
        &mut self,
        state: &AppState,
        p: &ResumePoint,
        id: &str,
        cwd: &str,
    ) -> Option<()> {
        let a = state.store.lock().ok()?.get_account(&p.to_account_id)?;
        self.rpc(
            0,
            "initialize",
            json!({"clientInfo":{"name":"codexvault","version":env!("CARGO_PKG_VERSION")}}),
        )
        .await?;
        self.send(json!({"method":"initialized"})).await?;
        let account = self
            .rpc(1, "account/read", json!({"refreshToken":false}))
            .await?;
        let response=self.rpc(2,"thread/resume",json!({"threadId":id,"excludeTurns":true,"approvalPolicy":"never","sandbox":"workspace-write"})).await?;
        if !safe_resume(&response, cwd) {
            return None;
        }
        let turns = self
            .rpc(
                3,
                "thread/turns/list",
                json!({"threadId":id,"sortDirection":"desc","itemsView":"notLoaded","limit":1}),
            )
            .await?;
        let check = app_server::inspect_replies(
            [Some(account), Some(response), Some(turns)],
            id,
            a.email.as_deref(),
            a.user_id.as_deref(),
        );
        if !check.login_matches
            || !check.readable
            || !check.quota_failure
            || check.turn.is_none()
            || check.turn != p.interrupted_turn
            || check.cwd != p.task.cwd
        {
            return None;
        }
        Some(())
    }
}

fn safe_resume(v: &Value, cwd: &str) -> bool {
    let policy = &v["sandbox"];
    v["approvalPolicy"] == "never"
        && policy["type"] == "workspaceWrite"
        && policy["networkAccess"] == false
        && crate::codex_home::normalize_codex_cwd(v["cwd"].as_str()).as_deref() == Some(cwd)
        && policy["writableRoots"].as_array().is_none_or(|roots| {
            roots
                .iter()
                .all(|r| crate::codex_home::normalize_codex_cwd(r.as_str()).as_deref() == Some(cwd))
        })
}

fn request(id: &str, point: &str, cwd: &str) -> Value {
    json!({"threadId":id,"clientUserMessageId":point,"cwd":cwd,"approvalPolicy":"never",
        "sandboxPolicy":{"type":"workspaceWrite","writableRoots":[cwd],"networkAccess":false,"excludeSlashTmp":true,"excludeTmpdirEnvVar":true},
        "input":[{"type":"text","text":CONTINUE}]})
}

fn outcome(msg: &Value, thread: &str, turn: &str) -> Option<Option<bool>> {
    let params = &msg["params"];
    if msg["method"] != "turn/completed"
        || params["threadId"] != thread
        || params["turn"]["id"] != turn
    {
        return None;
    }
    let t = &params["turn"];
    Some(if t["status"] == "completed" {
        Some(true)
    } else if t["status"] == "failed" && t["error"]["codexErrorInfo"] == "usageLimitExceeded" {
        Some(false)
    } else {
        None
    })
}

pub(super) async fn run(app: &tauri::AppHandle, state: &AppState, p: &ResumePoint) -> Option<bool> {
    if !authorized(state, p, "queued") || p.task.source != "sqlite" {
        return None;
    }
    let id = p.task.thread_id.as_deref()?;
    super::thread_url(Some(id)).ok()?;
    let cwd = p.task.cwd.as_deref()?;
    if project(cwd).ok()? != cwd {
        return None;
    }
    let core = capabilities::installed_core()?;
    let mut child = app_server::launch(&core).ok()?;
    let mut ch = Channel {
        early: Vec::new(),
        input: child.stdin.take()?,
        output: BufReader::new(child.stdout.take()?.take(64 * 1024 * 1024)).lines(),
    };
    timeout(Duration::from_secs(30), ch.resume(state, p, id, cwd))
        .await
        .ok()??;
    commit_start(app, state, p)?;
    if !authorized(state, p, "executing") {
        return None;
    }
    let started = timeout(
        Duration::from_secs(30),
        ch.rpc(4, "turn/start", request(id, &p.id, cwd)),
    )
    .await
    .ok()??;
    let turn = started
        .pointer("/turn/id")?
        .as_str()
        .filter(|v| !v.is_empty())?;
    let mut poll = tokio::time::interval(Duration::from_secs(1));
    let until = tokio::time::Instant::now() + Duration::from_secs(6 * 3600);
    let result = loop {
        if let Some(done) = ch.early.drain(..).find_map(|msg| outcome(&msg, id, turn)) {
            break done;
        }
        tokio::select! {
            msg=ch.receive()=>{
                if let Some(done)=outcome(&msg?,id,turn){break done;}
            }
            _=poll.tick()=>{
                if !authorized(state,p,"executing") || tokio::time::Instant::now()>=until{
                    let _=timeout(Duration::from_secs(4),ch.rpc(5,"turn/interrupt",json!({"threadId":id,"turnId":turn}))).await;
                    break None;
                }
            }
        }
    };
    drop(ch);
    let _ = timeout(Duration::from_secs(2), child.wait()).await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn early_completion_is_scoped_and_ambiguous_failure_stays_uncertain() {
        let event = |t: &str, status: &str| json!({"method":"turn/completed","params":{"threadId":"a","turn":{"id":t,"status":status}}});
        let events = [event("earlier", "completed"), event("live", "failed")];
        assert_eq!(
            events.iter().find_map(|v| outcome(v, "a", "live")),
            Some(None)
        );
        assert_eq!(
            events.iter().find_map(|v| outcome(v, "a", "earlier")),
            Some(Some(true))
        );
        assert_eq!(events.iter().find_map(|v| outcome(v, "b", "earlier")), None);
    }

    #[test]
    fn restricted_request_and_matching_completion_only() {
        let r = request("thread", "point", "repo");
        assert_eq!(r["threadId"], "thread");
        assert_eq!(r["approvalPolicy"], "never");
        assert_eq!(r["sandboxPolicy"]["networkAccess"], false);
        assert_eq!(r["sandboxPolicy"]["writableRoots"], json!(["repo"]));
        let mut m = json!({"method":"turn/completed","params":{"threadId":"t","turn":{"id":"x","status":"completed"}}});
        assert_eq!(outcome(&m, "t", "x"), Some(Some(true)));
        assert_eq!(outcome(&m, "t", "y"), None);
        assert_eq!(outcome(&m, "s", "x"), None);
        m["params"]["turn"] =
            json!({"id":"x","status":"failed","error":{"codexErrorInfo":"usageLimitExceeded"}});
        assert_eq!(outcome(&m, "t", "x"), Some(Some(false)));
        m["params"]["turn"]["status"] = json!("interrupted");
        assert_eq!(outcome(&m, "t", "x"), Some(None));
    }
    #[test]
    fn refuse_unsafe_resumed_scope() {
        let mut r = json!({"approvalPolicy":"never","cwd":"repo","sandbox":{"type":"workspaceWrite","networkAccess":false,"writableRoots":[]}});
        assert!(safe_resume(&r, "repo"));
        assert!(!safe_resume(&r, "elsewhere"));
        r["sandbox"]["writableRoots"] = json!(["other"]);
        assert!(!safe_resume(&r, "repo"));
        r["sandbox"]["writableRoots"] = json!([]);
        r["sandbox"]["networkAccess"] = json!(true);
        assert!(!safe_resume(&r, "repo"));
    }
}
