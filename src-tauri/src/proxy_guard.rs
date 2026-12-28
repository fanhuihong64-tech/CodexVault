//! Remembers which process serves the system proxy port and relaunches it when
//! the port goes down while `autoRestartProxy` is enabled.
//!
//! Safety: the guard never kills a process. It only relaunches the executable
//! and command line captured from a previous healthy probe, and gives up after
//! a bounded wait.

use crate::netutil;
use crate::util;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProxyOwner {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub captured_at: String,
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("logs").join("proxy-owner.json")
}

pub fn read_owner(data_dir: &Path) -> Option<ProxyOwner> {
    let text = fs::read_to_string(state_path(data_dir)).ok()?;
    let owner: ProxyOwner = serde_json::from_str(&text).ok()?;
    if owner.path.trim().is_empty() {
        None
    } else {
        Some(owner)
    }
}

pub fn proxy_port(proxy_url: &str) -> Option<u16> {
    let parsed = url::Url::parse(proxy_url.trim()).ok()?;
    parsed.port_or_known_default()
}

fn hidden_output(program: &str, args: &[&str]) -> Option<String> {
    let mut command = Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Parses `netstat -ano` output and returns the PID listening on `port`.
fn listening_pid(port: u16) -> Option<u32> {
    let output = hidden_output("netstat.exe", &["-ano", "-p", "TCP"])?;
    let suffix = format!(":{port}");
    for line in output.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 5 {
            continue;
        }
        let local = tokens[1];
        if !local.ends_with(&suffix) {
            continue;
        }
        // Only listening rows (state is English on every Windows build).
        if !tokens.iter().any(|token| token.eq_ignore_ascii_case("LISTENING")) {
            continue;
        }
        if let Some(pid) = tokens.last().and_then(|value| value.parse::<u32>().ok()) {
            if pid > 0 {
                return Some(pid);
            }
        }
    }
    None
}

fn process_command_line(pid: u32) -> Option<String> {
    let filter = format!("ProcessId = {pid}");
    let output = hidden_output(
        "powershell.exe",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!("(Get-CimInstance Win32_Process -Filter \"{filter}\").CommandLine"),
        ],
    )?;
    let line = output.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.to_string())
}

/// Splits a Windows command line into tokens, honouring double quotes.
pub fn tokenize_command_line(command_line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in command_line.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes && ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            continue;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn parse_command_line(command_line: &str) -> Option<(String, Vec<String>)> {
    let mut tokens = tokenize_command_line(command_line.trim());
    if tokens.is_empty() {
        return None;
    }
    let exe = tokens.remove(0);
    Some((exe, tokens))
}

/// Captures (or refreshes) the proxy owner while the port is healthy.
pub fn capture_owner(data_dir: &Path, proxy_url: &str) -> Option<ProxyOwner> {
    let port = proxy_port(proxy_url)?;
    let pid = listening_pid(port)?;
    if let Some(existing) = read_owner(data_dir) {
        if existing.pid == Some(pid) && Path::new(&existing.path).is_file() {
            return Some(existing);
        }
    }
    let command_line = process_command_line(pid)?;
    let (path, args) = parse_command_line(&command_line)?;
    let name = Path::new(&path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    let owner = ProxyOwner {
        pid: Some(pid),
        name,
        path,
        args,
        captured_at: util::now_iso(),
    };
    let dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    if let Ok(text) = serde_json::to_string_pretty(&owner) {
        let _ = fs::write(state_path(data_dir), text);
    }
    Some(owner)
}

/// Relaunches the captured proxy executable and waits for the port to recover.
pub fn restart(data_dir: &Path, proxy_url: &str) -> Result<String, String> {
    let port = proxy_port(proxy_url).ok_or_else(|| "代理地址无效。".to_string())?;
    if netutil::check_tcp_reachable(Some(proxy_url), 1000) {
        return Ok("代理端口已恢复监听。".into());
    }
    let owner = read_owner(data_dir).ok_or_else(|| "尚未记录代理程序路径，无法自动重启，请手动启动代理。".to_string())?;
    if !Path::new(&owner.path).is_file() {
        return Err(format!("记录的代理程序不存在：{}", owner.path));
    }
    let mut command = Command::new(&owner.path);
    command.args(&owner.args);
    if let Some(parent) = Path::new(&owner.path).parent() {
        command.current_dir(parent);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: keep the proxy independent.
        command.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    command.spawn().map_err(|err| format!("重新启动代理失败：{err}"))?;
    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if netutil::check_tcp_reachable(Some(proxy_url), 800) {
            return Ok(format!("已重新启动 {}，端口 {} 恢复监听。", owner.name, port));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Err(format!("代理程序已启动，但端口 {port} 在 12 秒内未恢复监听。"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizes_quoted_command_lines() {
        let tokens = tokenize_command_line(r#""C:\Program Files\FlClash\FlClash.exe" --minimized --port 7890"#);
        assert_eq!(
            tokens,
            vec![
                r"C:\Program Files\FlClash\FlClash.exe".to_string(),
                "--minimized".to_string(),
                "--port".to_string(),
                "7890".to_string()
            ]
        );
        assert_eq!(parse_command_line("").is_none(), true);
        assert_eq!(parse_command_line("flclash.exe"), Some(("flclash.exe".to_string(), vec![])));
    }

    #[test]
    fn proxy_port_uses_explicit_or_default_port() {
        assert_eq!(proxy_port("http://127.0.0.1:7890"), Some(7890));
        assert_eq!(proxy_port("http://proxy.local"), Some(80));
        assert_eq!(proxy_port("https://proxy.local"), Some(443));
        assert_eq!(proxy_port("not a url"), None);
    }
}
