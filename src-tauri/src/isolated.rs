//! No UI-provided paths, passwords or callback URLs. Codex owns the OAuth flow.
use crate::{
    capabilities, credential,
    model::AddResult,
    service::{self, AppState},
    util,
};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::{process::Command, sync::oneshot};

pub(crate) struct Scratch(pub PathBuf);
impl Scratch {
    pub fn create(root: &Path) -> Result<Self, String> {
        let path = root.join(format!("session-{}", util::new_uuid()));
        fs::create_dir(&path).map_err(|_| "无法创建临时会话目录。")?;
        Ok(Self(path))
    }
    pub fn command(&self, core: &Path) -> Command {
        let mut cmd = Command::new(core);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.current_dir(&self.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("CODEX_ACCESS_TOKEN")
            .env_remove("CODEX_HOME");
        cmd
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

type PendingLogin = (String, Option<oneshot::Sender<()>>);
static LOGIN: Mutex<Option<PendingLogin>> = Mutex::new(None);
pub(crate) fn logging_in() -> bool {
    LOGIN.lock().unwrap().is_some()
}
struct Session;
impl Drop for Session {
    fn drop(&mut self) {
        LOGIN.lock().unwrap().take();
    }
}
#[tauri::command]
pub fn cancel_browser_login(request: String) {
    let mut slot = LOGIN.lock().unwrap();
    if let Some((_, tx)) = slot.as_mut().filter(|(id, _)| id == &request) {
        if let Some(sender) = tx.take() {
            let _ = sender.send(());
        }
    }
}

async fn authorize(
    dir: &Scratch,
    mut command: Command,
    mut cancel: oneshot::Receiver<()>,
) -> Result<credential::ParsedCredential, String> {
    fs::write(
        dir.0.join("config.toml"),
        "cli_auth_credentials_store = \"file\"\n",
    )
    .map_err(|_| "无法隔离授权会话。")?;
    let mut child = command
        .env("CODEX_HOME", &dir.0)
        .spawn()
        .map_err(|_| "无法启动 Codex 登录。")?;
    let result = tokio::select! {
        biased;
        _=&mut cancel=>Err("已取消授权。"),
        _=tokio::time::sleep(Duration::from_secs(300))=>Err("登录超时，请重新授权。"),
        status=child.wait()=>if status.is_ok_and(|s|s.success()){Ok(())}else{Err("授权未完成，请检查浏览器或关闭其他登录窗口。")}
    };
    if let Err(err) = result {
        let _ = child.kill().await;
        return Err(err.into());
    }
    let raw = fs::read_to_string(dir.0.join("auth.json")).map_err(|_| "未收到登录凭证。")?;
    fs::remove_file(dir.0.join("auth.json")).map_err(|_| "无法清理临时授权文件。")?;
    let parsed = credential::parse_auth_json(&raw)?;
    if parsed.auth_mode != "oauth" {
        return Err("请使用 ChatGPT 账户登录。".into());
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn browser_login(
    state: tauri::State<'_, AppState>,
    request: String,
    expected_email: Option<String>,
    target_id: Option<String>,
) -> Result<AddResult, String> {
    let (tx, rx) = oneshot::channel();
    let _session = {
        let mut slot = LOGIN.lock().unwrap();
        if slot.is_some() {
            return Err("已有登录正在进行。".into());
        }
        *slot = Some((request.clone(), Some(tx)));
        Session
    };
    let core = capabilities::installed_core().ok_or("找不到本机 Codex，请安装桌面版。")?;
    let dir = Scratch::create(&state.data_dir)?;
    let mut command = dir.command(&core);
    command.arg("login");
    let parsed = authorize(&dir, command, rx).await?;
    drop(dir);
    if let Some(expected) = expected_email {
        let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
        if !meta
            .email
            .is_some_and(|e| e.eq_ignore_ascii_case(expected.trim()))
        {
            return Err("授权邮箱与队列不一致，未写入账户库。".into());
        }
    }
    let _operation = state.maintenance.operation()?;
    let slot = LOGIN.lock().unwrap();
    if !slot
        .as_ref()
        .is_some_and(|(id, tx)| id == &request && tx.is_some())
    {
        return Err("已取消授权。".into());
    }
    let mut store = state.store.lock().unwrap();
    if let Some(id) = &target_id {
        if store.get_account(id).is_none() {
            return Err("目标账户已移除，未写入登录信息。".into());
        }
    }
    service::upsert_from_parsed(&mut store, parsed, "login", None, None, None, target_id.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[tokio::test]
    async fn fixture_login_is_local_and_cancellation_discards_late_results() {
        let dir = Scratch::create(&std::env::temp_dir()).unwrap();
        let shell = PathBuf::from(std::env::var_os("SYSTEMROOT").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut fixture = dir.command(&shell);
        fixture.args(["-NoProfile","-NonInteractive","-Command",r#"if ($env:CODEX_HOME -ne $pwd.Path) {exit 1}
        [IO.File]::WriteAllText((Join-Path $env:CODEX_HOME 'auth.json'), '{"tokens":{"access_token":"fixture"}}')"#]);
        let (_tx, rx) = oneshot::channel();
        let parsed = authorize(&dir, fixture, rx).await.unwrap();
        assert_eq!(parsed.payload.access_token.as_deref(), Some("fixture"));
        assert!(!dir.0.join("auth.json").exists());
        let (tx, rx) = oneshot::channel();
        tx.send(()).unwrap();
        let mut waiting = dir.command(&shell);
        waiting.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Sleep -Seconds 5",
        ]);
        assert_eq!(
            authorize(&dir, waiting, rx).await.unwrap_err(),
            "已取消授权。"
        );
    }

    #[test]
    fn only_the_created_session_is_cleaned() {
        let outer = Scratch::create(&std::env::temp_dir()).unwrap();
        let nested = Scratch::create(&outer.0).unwrap();
        let path = nested.0.clone();
        fs::write(path.join("auth.json"), "test").unwrap();
        drop(nested);
        assert!(outer.0.exists() && !path.exists());
    }
}
