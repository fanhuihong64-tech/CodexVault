//! The same App Server process verifies the resumed thread and starts ONE turn.
//! It cannot accept arbitrary webview prompts or approve any server request.
use super::unattended::{authorized, commit_start, project};
use crate::{app_server, capabilities, model::ResumePoint, service::AppState};
use serde_json::{json, Value};
use tokio::time::{timeout, Duration};

const CONTINUE:&str="继续本会话中因额度耗尽而中断的原任务。先核对上轮工具结果、工作树和测试状态，保留用户的已有改动，只完成尚未完成的步骤。可以在授权项目内编辑代码和运行本地构建、测试命令。不要重复已有副作用的操作，不得发布、推送、部署、发送消息、访问凭据或执行破坏性操作。若无法确认某命令是否已完成，或原始要求不清楚，停止并说明需要人工确认的事项。";
use crate::stdio::{outcome, Channel};
#[derive(Clone, Copy, Debug)]
pub(super) enum Pause {
    Wait(&'static str),
    Stop(&'static str),
}
impl Pause {
    pub(super) fn reason(self) -> &'static str {
        match self {
            Self::Wait(v) | Self::Stop(v) => v,
        }
    }
}
use Pause::{Stop, Wait};

fn resume_request(id: &str, cwd: &str) -> Value {
    // A desktop thread may include a visualization root. Re-materialize only the
    // authorized project, then verify the effective policy returned by Codex.
    json!({"threadId":id,"excludeTurns":true,"runtimeWorkspaceRoots":[cwd],
           "approvalPolicy":"never","sandbox":"workspace-write"})
}

impl Channel {
    async fn resume(
        &mut self,
        state: &AppState,
        p: &ResumePoint,
        id: &str,
        cwd: &str,
    ) -> Result<(), Pause> {
        let a = state
            .store
            .lock()
            .unwrap()
            .get_account(&p.to_account_id)
            .ok_or(Stop("目标账户已移除"))?;
        let rpc = Wait("Codex 尚未就绪");
        self.rpc(
            0,
            "initialize",
            json!({"capabilities":{"experimentalApi":true},"clientInfo":{"name":"codexvault","version":env!("CARGO_PKG_VERSION")}}),
        )
        .await.ok_or(rpc)?;
        self.send(json!({"method":"initialized"}))
            .await
            .ok_or(rpc)?;
        let account = self
            .rpc(1, "account/read", json!({"refreshToken":false}))
            .await
            .ok_or(rpc)?;
        let response = self
            .rpc(2, "thread/resume", resume_request(id, cwd))
            .await
            .ok_or(Wait("无法恢复原会话，请检查 Codex 版本"))?;
        if !safe_resume(&response, cwd) {
            return Err(Stop("会话目录或写入权限超出授权范围"));
        }
        let turns = self
            .rpc(
                3,
                "thread/turns/list",
                json!({"threadId":id,"sortDirection":"desc","itemsView":"notLoaded","limit":1}),
            )
            .await
            .ok_or(rpc)?;
        let check = app_server::inspect_replies(
            [Some(account), Some(response), Some(turns)],
            id,
            a.email.as_deref(),
            a.user_id.as_deref(),
        );
        if !check.login_matches {
            return Err(Wait("等待目标账户登录生效"));
        }
        if !check.readable {
            return Err(Wait("原会话尚未空闲"));
        }
        if check.turn.is_none() || check.turn != p.interrupted_turn || check.cwd != p.task.cwd {
            return Err(Stop("原会话已有新轮次或项目已变更"));
        }
        if !check.quota_failure {
            return Err(Stop("原轮次缺少额度中断记录"));
        }
        Ok(())
    }
}

fn safe_resume(v: &Value, cwd: &str) -> bool {
    let policy = &v["sandbox"];
    v["approvalPolicy"] == "never"
        && policy["type"] == "workspaceWrite"
        && policy["networkAccess"] == false
        && crate::codex_home::normalize_codex_cwd(v["cwd"].as_str()).as_deref() == Some(cwd)
        && v["runtimeWorkspaceRoots"].as_array().is_some_and(|roots| {
            roots.len() == 1
                && crate::codex_home::normalize_codex_cwd(roots[0].as_str()).as_deref() == Some(cwd)
        })
        && policy["writableRoots"].as_array().is_some_and(|roots| {
            roots
                .iter()
                .all(|r| crate::codex_home::normalize_codex_cwd(r.as_str()).as_deref() == Some(cwd))
        })
}

fn request(id: &str, point: &str, cwd: &str) -> Value {
    json!({"threadId":id,"clientUserMessageId":point,"cwd":cwd,"runtimeWorkspaceRoots":[cwd],"approvalPolicy":"never",
        "sandboxPolicy":{"type":"workspaceWrite","writableRoots":[cwd],"networkAccess":false,"excludeSlashTmp":true,"excludeTmpdirEnvVar":true},
        "input":[{"type":"text","text":CONTINUE}]})
}

pub(super) async fn run(
    app: &tauri::AppHandle,
    state: &AppState,
    p: &ResumePoint,
) -> Result<Option<bool>, Pause> {
    if !authorized(state, p, "queued") || p.task.source != "sqlite" {
        return Err(Stop("项目或账户授权已变更"));
    }
    let missing = Stop("原会话或项目路径无效");
    let id = p.task.thread_id.as_deref().ok_or(missing)?;
    super::thread_url(Some(id)).map_err(|_| missing)?;
    let cwd = p.task.cwd.as_deref().ok_or(missing)?;
    if project(cwd).map_err(|_| missing)? != cwd {
        return Err(missing);
    }
    if super::busy() {
        return Err(Wait("等待当前任务结束"));
    }
    let core = capabilities::installed_core().ok_or(Stop("未找到 Codex"))?;
    let mut child = app_server::launch(&core).map_err(|_| Wait("Codex 启动失败"))?;
    let mut ch = Channel::attach(&mut child).ok_or(Wait("等待连接 Codex"))?;
    timeout(Duration::from_secs(30), ch.resume(state, p, id, cwd))
        .await
        .map_err(|_| Wait("核验会话超时"))??;
    // After this durable claim, no failure can lead back to automatic submission.
    commit_start(app, state, p)?;
    let result = execute(&mut ch, state, p, id, cwd).await;
    drop(ch);
    let _ = timeout(Duration::from_secs(2), child.wait()).await;
    Ok(result)
}

async fn execute(
    ch: &mut Channel,
    state: &AppState,
    p: &ResumePoint,
    id: &str,
    cwd: &str,
) -> Option<bool> {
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
    loop {
        if let Some(done) = ch.early_outcome(id, turn) {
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
    }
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
        assert_eq!(
            resume_request("id", "repo")["runtimeWorkspaceRoots"],
            json!(["repo"])
        );
        assert_eq!(
            request("id", "point", "repo")["runtimeWorkspaceRoots"],
            json!(["repo"])
        );
        let mut r = json!({"runtimeWorkspaceRoots":["repo"],"approvalPolicy":"never","cwd":"repo","sandbox":{"type":"workspaceWrite","networkAccess":false,"writableRoots":[]}});
        assert!(safe_resume(&r, "repo"));
        assert!(!safe_resume(&r, "elsewhere"));
        r["runtimeWorkspaceRoots"] = json!(["repo", "visualizations"]);
        assert!(!safe_resume(&r, "repo"));
        r["runtimeWorkspaceRoots"] = json!(["repo"]);
        r["sandbox"]["writableRoots"] = json!(["other"]);
        assert!(!safe_resume(&r, "repo"));
        r["sandbox"]["writableRoots"] = json!([]);
        r["sandbox"]["networkAccess"] = json!(true);
        assert!(!safe_resume(&r, "repo"));
    }
}
