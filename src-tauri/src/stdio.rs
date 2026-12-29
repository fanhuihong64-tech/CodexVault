//! Shared bounded App Server transport for isolated windows and authorized continuations.
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines, Take},
    process::{Child, ChildStdin, ChildStdout},
};
pub(crate) struct Channel {
    early: Vec<Value>,
    input: ChildStdin,
    output: Lines<BufReader<Take<ChildStdout>>>,
}

impl Channel {
    pub(crate) fn attach(child: &mut Child) -> Option<Self> {
        Some(Self {
            early: Vec::new(),
            input: child.stdin.take()?,
            output: BufReader::new(child.stdout.take()?.take(64 * 1024 * 1024)).lines(),
        })
    }
    pub(crate) fn early_outcome(&mut self, thread: &str, turn: &str) -> Option<Option<bool>> {
        self.early
            .drain(..)
            .find_map(|msg| outcome(&msg, thread, turn))
    }

    pub(crate) async fn send(&mut self, message: Value) -> Option<()> {
        self.input
            .write_all(format!("{message}\n").as_bytes())
            .await
            .ok()
    }
    pub(crate) async fn receive(&mut self) -> Option<Value> {
        let line = self.output.next_line().await.ok()??;
        let msg: Value = serde_json::from_str(&line).ok()?;
        // Fail closed on approval, tool and user-input requests.
        if msg.get("method").is_some() && msg.get("id").is_some() {
            return None;
        }
        Some(msg)
    }
    pub(crate) async fn rpc(&mut self, id: u64, method: &str, params: Value) -> Option<Value> {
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
}
pub(crate) fn outcome(msg: &Value, thread: &str, turn: &str) -> Option<Option<bool>> {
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
