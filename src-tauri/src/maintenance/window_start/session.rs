//! One isolated, ephemeral App Server thread. No refresh grant or project resume.
use super::Candidate;
use crate::stdio::{outcome, Channel};
use serde_json::json;
use std::path::Path;

pub(super) async fn prepare(ch: &mut Channel, c: &Candidate, work: &Path) -> Option<String> {
    ch.rpc(0,"initialize",json!({"clientInfo":{"name":"codexvault","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
    ch.send(json!({"method":"initialized"})).await?;
    let login = ch
        .rpc(
            1,
            "account/login/start",
            json!({"type":"chatgptAuthTokens","accessToken":c.token,"chatgptAccountId":c.account}),
        )
        .await?;
    if login["type"] != "chatgptAuthTokens" {
        return None;
    }
    let started=ch.rpc(3,"thread/start",json!({"ephemeral":true,"cwd":work,"sandbox":"read-only","approvalPolicy":"never","config":{"web_search":"disabled"}})).await?;
    if started["sandbox"]["type"] != "readOnly"
        || started["sandbox"]["networkAccess"] == true
        || started["thread"]["ephemeral"] != true
        || started["approvalPolicy"] != "never"
    {
        return None;
    }
    Some(started["thread"]["id"].as_str()?.to_owned())
}
pub(super) async fn send_once(ch: &mut Channel, thread: &str) -> Option<bool> {
    let response=ch.rpc(4,"turn/start",json!({"threadId":thread,"approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false},
        "input":[{"type":"text","text":"只回复 OK。不要调用工具、读写文件或执行任何命令。"}]})).await?;
    let turn = response["turn"]["id"].as_str()?;
    if let Some(done) = ch.early_outcome(thread, turn) {
        return done;
    }
    loop {
        let msg = ch.receive().await?;
        if let Some(done) = outcome(&msg, thread, turn) {
            return done;
        }
    }
}
