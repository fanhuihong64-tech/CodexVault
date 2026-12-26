use crate::model::NetworkUserEnvState;
use crate::util::{now_iso, read_json_file};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use url::Url;

#[derive(Debug, Clone)]
pub struct SystemProxyInfo {
    pub url: String,
    pub source: String,
    pub bypass: Vec<String>,
}

pub const MANAGED_ENV_KEYS: [&str; 3] = ["HTTPS_PROXY", "HTTP_PROXY", "NODE_USE_ENV_PROXY"];
pub const NO_PROXY_KEY: &str = "NO_PROXY";
const REG_ENV_KEY: &str = "HKCU\\Environment";

pub fn normalize_http_proxy_url(raw: Option<&str>) -> Option<String> {
    let value = raw?.trim();
    if value.is_empty() {
        return None;
    }
    static SCHEME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z][a-z0-9+.-]*://").unwrap());
    let candidate = if SCHEME.is_match(value) {
        value.to_string()
    } else {
        format!("http://{}", value)
    };
    let parsed = Url::parse(&candidate).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

pub fn parse_windows_proxy_server(raw: Option<&str>) -> Option<String> {
    let value = raw?.trim();
    if value.is_empty() {
        return None;
    }
    if !value.contains('=') {
        return normalize_http_proxy_url(Some(value));
    }
    let mut entries: Vec<(String, String)> = Vec::new();
    for part in value.split(';') {
        if let Some(idx) = part.find('=') {
            if idx == 0 {
                continue;
            }
            let key = part[..idx].trim().to_lowercase();
            let val = part[idx + 1..].trim().to_string();
            entries.retain(|(k, _)| *k != key);
            entries.push((key, val));
        }
    }
    for wanted in ["https", "http"] {
        if let Some((_, v)) = entries.iter().find(|(k, _)| k == wanted) {
            if let Some(found) = normalize_http_proxy_url(Some(v)) {
                return Some(found);
            }
        }
    }
    None
}

pub fn parse_windows_proxy_override(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split(|c| c == ';' || c == ',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.to_lowercase() != "<local>")
        .map(|s| s.to_string())
        .collect()
}

pub fn parse_windows_proxy_registry(stdout: &str) -> Option<SystemProxyInfo> {
    static ENABLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)\s*$").unwrap());
    static SERVER: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$").unwrap());
    static OVERRIDE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)^\s*ProxyOverride\s+REG_SZ\s+(.+?)\s*$").unwrap());
    let enable_hex = ENABLE.captures(stdout)?.get(1)?.as_str().to_string();
    let enabled = u32::from_str_radix(&enable_hex, 16).unwrap_or(0);
    if enabled == 0 {
        return None;
    }
    let server = SERVER.captures(stdout).and_then(|c| c.get(1).map(|m| m.as_str().to_string()));
    let url = parse_windows_proxy_server(server.as_deref())?;
    let bypass = OVERRIDE
        .captures(stdout)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .map(|s| parse_windows_proxy_override(Some(&s)))
        .unwrap_or_default();
    Some(SystemProxyInfo {
        url,
        source: "windows".into(),
        bypass,
    })
}

pub fn detect_system_proxy() -> Option<SystemProxyInfo> {
    // On Windows the OS proxy registry is authoritative. CodexVault writes user-level proxy
    // variables itself, so preferring inherited process env would let a stale managed value
    // shadow later proxy changes (or survive after the system proxy was disabled).
    #[cfg(windows)]
    {
        let mut cmd = Command::new("reg.exe");
        cmd.args(["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"]);
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                return parse_windows_proxy_registry(&stdout);
            }
        }
    }
    // Fallback when the registry cannot be read (or on non-Windows platforms).
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(val) = std::env::var(key) {
            if let Some(url) = normalize_http_proxy_url(Some(&val)) {
                return Some(SystemProxyInfo {
                    url,
                    source: "env".into(),
                    bypass: Vec::new(),
                });
            }
        }
    }
    None
}

pub fn merge_codex_no_proxy(raw: Option<&str>, extra: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();
    fn push_unique(parts: &mut Vec<String>, value: &str) {
        if !parts.iter().any(|p| p.eq_ignore_ascii_case(value)) {
            parts.push(value.to_string());
        }
    }
    fn keep(value: &str) -> bool {
        let lower = value.to_lowercase();
        let lower = lower.strip_prefix('.').unwrap_or(&lower);
        !(lower == "*"
            || lower == "<local>"
            || lower == "chatgpt.com"
            || lower.ends_with(".chatgpt.com")
            || lower == "openai.com"
            || lower.ends_with(".openai.com"))
    }
    for item in raw.unwrap_or("").split(',') {
        let v = item.trim();
        if !v.is_empty() && keep(v) {
            push_unique(&mut parts, v);
        }
    }
    for item in extra {
        let v = item.trim();
        if !v.is_empty() && keep(v) {
            push_unique(&mut parts, v);
        }
    }
    for req in ["localhost", "127.0.0.1", "::1"] {
        push_unique(&mut parts, req);
    }
    parts.join(",")
}

pub fn build_codex_launch_env(base: &BTreeMap<String, String>, proxy_url: Option<&str>, bypass: &[String]) -> (BTreeMap<String, String>, bool, Option<String>) {
    let url = match normalize_http_proxy_url(proxy_url) {
        Some(u) => u,
        None => return (base.clone(), false, None),
    };
    let mut env = base.clone();
    let existing_no_proxy = base.get("NO_PROXY").or_else(|| base.get("no_proxy")).cloned();
    let no_proxy = merge_codex_no_proxy(existing_no_proxy.as_deref(), bypass);
    for (k, v) in [
        ("HTTPS_PROXY", url.as_str()),
        ("https_proxy", url.as_str()),
        ("HTTP_PROXY", url.as_str()),
        ("http_proxy", url.as_str()),
        ("NODE_USE_ENV_PROXY", "1"),
        ("NO_PROXY", no_proxy.as_str()),
        ("no_proxy", no_proxy.as_str()),
    ] {
        env.insert(k.to_string(), v.to_string());
    }
    (env, true, Some(url))
}

pub fn check_tcp_reachable(proxy_url: Option<&str>, timeout_ms: u64) -> bool {
    let url = match normalize_http_proxy_url(proxy_url) {
        Some(u) => u,
        None => return false,
    };
    let parsed = match Url::parse(&url) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let host = match parsed.host_str() {
        Some(h) => h.to_string(),
        None => return false,
    };
    let port = parsed
        .port()
        .unwrap_or(if parsed.scheme() == "https" { 443 } else { 80 });
    let addr_str = if host.contains(':') && !host.starts_with('[') {
        format!("[{}]:{}", host, port)
    } else {
        format!("{}:{}", host, port)
    };
    let addrs: Vec<_> = match addr_str.to_socket_addrs() {
        Ok(a) => a.collect(),
        Err(_) => return false,
    };
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok() {
            return true;
        }
    }
    false
}

pub fn proxy_host_label(proxy_url: &str) -> String {
    match Url::parse(proxy_url) {
        Ok(u) => match (u.host_str(), u.port()) {
            (Some(h), Some(p)) => format!("{}:{}", h, p),
            (Some(h), None) => h.to_string(),
            _ => proxy_url.to_string(),
        },
        Err(_) => proxy_url.to_string(),
    }
}

fn hidden_command(program: &str) -> Command {
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c
}

pub fn run_reg(args: &[&str]) -> Result<String, String> {
    let out = hidden_command("reg.exe").args(args).output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.status.success() {
        // `reg query` on a missing value exits 1 but may still include useful output.
        if stdout.trim().is_empty() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
    }
    Ok(stdout)
}

pub fn parse_reg_environment(stdout: &str) -> BTreeMap<String, String> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^\s*([A-Za-z_][A-Za-z0-9_]*)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$").unwrap());
    let mut values = BTreeMap::new();
    for line in stdout.lines() {
        if let Some(c) = RE.captures(line) {
            values.insert(c[1].to_string(), c[2].trim().to_string());
        }
    }
    values
}

pub fn read_user_proxy_env() -> BTreeMap<String, String> {
    if !cfg!(windows) {
        return BTreeMap::new();
    }
    match run_reg(&["query", REG_ENV_KEY]) {
        Ok(stdout) => parse_reg_environment(&stdout),
        Err(_) => BTreeMap::new(),
    }
}

pub fn build_user_proxy_env(proxy_url: &str, existing_no_proxy: Option<&str>, bypass: &[String]) -> Result<BTreeMap<String, String>, String> {
    let url = normalize_http_proxy_url(Some(proxy_url)).ok_or_else(|| "代理地址无效，无法写入用户级环境变量。".to_string())?;
    let mut map = BTreeMap::new();
    map.insert("HTTPS_PROXY".into(), url.clone());
    map.insert("HTTP_PROXY".into(), url);
    map.insert("NODE_USE_ENV_PROXY".into(), "1".into());
    map.insert(NO_PROXY_KEY.into(), merge_codex_no_proxy(existing_no_proxy, bypass));
    Ok(map)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserEnvStateFile {
    pub version: u32,
    #[serde(default)]
    pub applied: BTreeMap<String, String>,
    #[serde(default)]
    pub previous_no_proxy: Option<String>,
    #[serde(default)]
    pub at: String,
}

pub fn read_user_proxy_env_state(state_path: &Path) -> Option<UserEnvStateFile> {
    let v = read_json_file(state_path)?;
    if v.get("version").and_then(|x| x.as_i64()) != Some(1) {
        return None;
    }
    if !v.get("applied").map(|x| x.is_object()).unwrap_or(false) {
        return None;
    }
    serde_json::from_value(v).ok()
}

pub fn user_env_state_view(state_path: &Path) -> NetworkUserEnvState {
    if !cfg!(windows) {
        return NetworkUserEnvState::default();
    }
    let state = read_user_proxy_env_state(state_path);
    match state {
        Some(s) => NetworkUserEnvState {
            supported: true,
            applied: true,
            values: s.applied,
        },
        None => NetworkUserEnvState {
            supported: true,
            applied: false,
            values: BTreeMap::new(),
        },
    }
}

pub fn broadcast_environment_change() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let script = r#"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class CodexVaultEnvBroadcast {
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
}
"@
$result = [UIntPtr]::Zero
[CodexVaultEnvBroadcast]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, "Environment", 0x2, 5000, [ref]$result) | Out-Null
"#;
    let out = hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output();
    out.map(|o| o.status.success()).unwrap_or(false)
}

pub fn apply_user_proxy_env(proxy_url: &str, state_path: &Path, bypass: &[String]) -> Result<(bool, BTreeMap<String, String>), String> {
    if !cfg!(windows) {
        return Ok((false, BTreeMap::new()));
    }
    let current = read_user_proxy_env();
    let previous_state = read_user_proxy_env_state(state_path);
    let base_no_proxy: Option<String> = match &previous_state {
        Some(prev) if current.get(NO_PROXY_KEY) == prev.applied.get(NO_PROXY_KEY) => prev.previous_no_proxy.clone(),
        _ => current.get(NO_PROXY_KEY).cloned(),
    };
    let desired = build_user_proxy_env(proxy_url, base_no_proxy.as_deref(), bypass)?;
    let mut changed = false;
    for (key, value) in &desired {
        if current.get(key) == Some(value) {
            continue;
        }
        run_reg(&["add", REG_ENV_KEY, "/v", key, "/t", "REG_SZ", "/d", value, "/f"])?;
        changed = true;
    }
    // Keep the management record even when the registry already matches the desired values.
    // Otherwise a missing state file leaves the managed variables impossible to clear safely.
    let state_matches = previous_state
        .as_ref()
        .map(|s| s.applied == desired)
        .unwrap_or(false);
    if changed || !state_matches {
        let state = UserEnvStateFile {
            version: 1,
            applied: desired.clone(),
            previous_no_proxy: base_no_proxy,
            at: now_iso(),
        };
        if let Some(parent) = state_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(state_path, serde_json::to_string_pretty(&state).unwrap_or_default());
    }
    if changed {
        broadcast_environment_change();
    }
    Ok((changed, desired))
}

pub fn clear_user_proxy_env(state_path: &Path, force: bool) -> (bool, Option<String>) {
    if !cfg!(windows) {
        return (false, None);
    }
    let state = read_user_proxy_env_state(state_path);
    let current = read_user_proxy_env();
    let state = match state {
        Some(s) => s,
        None => {
            if !force {
                return (false, None);
            }
            let managed = current.get("NODE_USE_ENV_PROXY").map(|s| s == "1").unwrap_or(false)
                && current.get("HTTPS_PROXY").map(|s| !s.is_empty()).unwrap_or(false)
                && current.get("HTTPS_PROXY") == current.get("HTTP_PROXY");
            if !managed {
                return (false, Some("未发现 CodexVault 写入的代理变量".into()));
            }
            let mut forced = false;
            for key in MANAGED_ENV_KEYS {
                if current.contains_key(key) {
                    let _ = run_reg(&["delete", REG_ENV_KEY, "/v", key, "/f"]);
                    forced = true;
                }
            }
            if forced {
                broadcast_environment_change();
            }
            return (
                forced,
                if forced {
                    Some("已移除遗留的代理变量（未找到状态文件，NO_PROXY 保持原样）".into())
                } else {
                    None
                },
            );
        }
    };
    let mut changed = false;
    for key in MANAGED_ENV_KEYS {
        if let Some(cur) = current.get(key) {
            if state.applied.get(key) == Some(cur) {
                let _ = run_reg(&["delete", REG_ENV_KEY, "/v", key, "/f"]);
                changed = true;
            }
        }
    }
    if current.get(NO_PROXY_KEY) == state.applied.get(NO_PROXY_KEY) {
        match &state.previous_no_proxy {
            None => {
                let _ = run_reg(&["delete", REG_ENV_KEY, "/v", NO_PROXY_KEY, "/f"]);
            }
            Some(prev) => {
                let _ = run_reg(&["add", REG_ENV_KEY, "/v", NO_PROXY_KEY, "/t", "REG_SZ", "/d", prev, "/f"]);
            }
        }
        changed = true;
    }
    if changed {
        let _ = std::fs::remove_file(state_path);
        broadcast_environment_change();
        (true, Some("已移除代理变量并还原 NO_PROXY".into()))
    } else {
        (false, Some("代理变量与记录不一致，未做改动".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_proxy() {
        assert_eq!(normalize_http_proxy_url(Some("127.0.0.1:7890")).as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(normalize_http_proxy_url(Some("socks5://127.0.0.1:1080")), None);
        assert_eq!(normalize_http_proxy_url(Some("http://example.com:80/")).as_deref(), Some("http://example.com"));
        assert_eq!(parse_windows_proxy_server(Some("http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080")).as_deref(), Some("http://127.0.0.1:7891"));
    }

    #[test]
    fn parses_registry_and_builds_launch_env() {
        let enabled = r#"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;*.local;chatgpt.com
"#;
        let info = parse_windows_proxy_registry(enabled).unwrap();
        assert_eq!(info.url, "http://127.0.0.1:7890");
        assert_eq!(info.source, "windows");
        assert!(info.bypass.contains(&"*.local".to_string()));
        // The raw OS bypass keeps its entries; merge_codex_no_proxy strips OpenAI domains when injecting.
        assert!(info.bypass.contains(&"chatgpt.com".to_string()));
        let disabled = enabled.replace("0x1", "0x0");
        assert!(parse_windows_proxy_registry(&disabled).is_none());
        let mut base = BTreeMap::new();
        base.insert("NO_PROXY".to_string(), "localhost,chatgpt.com".to_string());
        let (env, applied, url) = build_codex_launch_env(&base, Some("127.0.0.1:7890"), &["10.*".to_string()]);
        assert!(applied);
        assert_eq!(url.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(env.get("NODE_USE_ENV_PROXY").map(String::as_str), Some("1"));
        assert_eq!(env.get("HTTPS_PROXY").map(String::as_str), Some("http://127.0.0.1:7890"));
        assert!(env.get("NO_PROXY").unwrap().contains("10.*"));
        assert!(!env.get("NO_PROXY").unwrap().contains("chatgpt.com"));
    }

    #[test]
    fn merges_no_proxy() {
        let merged = merge_codex_no_proxy(Some("localhost,*.chatgpt.com,.openai.com,10.0.0.0/8"), &["*.local".into()]);
        assert!(merged.contains("localhost"));
        assert!(merged.contains("10.0.0.0/8"));
        assert!(merged.contains("*.local"));
        assert!(merged.contains("127.0.0.1"));
        assert!(!merged.contains("chatgpt.com"));
        assert!(!merged.contains("openai.com"));
    }
}
