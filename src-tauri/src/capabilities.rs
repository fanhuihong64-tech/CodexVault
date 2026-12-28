use crate::model::CodexCapabilities;
use crate::util::now_iso;
use serde::Deserialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

const CORE_MARKERS: [&str; 6] = [
    "thread/realtime",
    "auth_mode",
    "WinHttpGetIEProxyConfigForCurrentUser",
    "network.proxy_url",
    "Internet Settings",
    "responses_websocket",
];

#[derive(Debug, Deserialize)]
struct AppxPackage {
    #[serde(rename = "Version", default)]
    version: Option<String>,
    #[serde(rename = "InstallLocation", default)]
    install_location: Option<String>,
}

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

fn read_appx_package() -> Option<AppxPackage> {
    if !cfg!(windows) {
        return None;
    }
    let script = "$p = Get-AppxPackage OpenAI.Codex | Select-Object -First 1 Version,InstallLocation; if ($p) { $p | ConvertTo-Json -Compress }";
    let out = hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        return None;
    }
    serde_json::from_str(&text).ok()
}

fn find_store_package() -> Option<(Option<String>, PathBuf)> {
    if let Some(pkg) = read_appx_package() {
        if let Some(location) = pkg.install_location.filter(|s| !s.trim().is_empty()) {
            let root = PathBuf::from(location);
            if root.exists() {
                return Some((pkg.version, root));
            }
        }
    }
    let root = Path::new("C:\\Program Files\\WindowsApps");
    let mut best: Option<(String, PathBuf)> = None;
    for entry in fs::read_dir(root).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if !lower.starts_with("openai.codex_") || lower.contains("primaryruntime") {
            continue;
        }
        if let Some((_, path)) = &best {
            let current = entry.path();
            if current.to_string_lossy() > path.to_string_lossy() {
                best = Some((name.clone(), current));
            }
        } else {
            best = Some((name.clone(), entry.path()));
        }
    }
    best.map(|(name, path)| {
        let version = name
            .strip_prefix("OpenAI.Codex_")
            .and_then(|rest| rest.split('_').next())
            .map(|s| s.to_string());
        (version, path)
    })
}

pub fn installed_core() -> Option<PathBuf> {
    let path = find_store_package()?
        .1
        .join("app")
        .join("resources")
        .join("codex.exe");
    path.is_file().then_some(path)
}

/// Streams a binary once and reports which ASCII capability markers it contains.
pub fn scan_markers(path: &Path, markers: &[&str]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return found,
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let chunk_size = 4 * 1024 * 1024usize;
    let mut buffer = vec![0u8; chunk_size];
    let mut tail: Vec<u8> = Vec::new();
    let mut pos = 0u64;
    while pos < size && found.len() < markers.len() {
        let read = match file.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut window = Vec::with_capacity(tail.len() + read);
        window.extend_from_slice(&tail);
        window.extend_from_slice(&buffer[..read]);
        for marker in markers {
            if !found.iter().any(|m| m == marker)
                && memchr::memmem::find(&window, marker.as_bytes()).is_some()
            {
                found.push((*marker).to_string());
            }
        }
        let keep = window.len().min(512);
        tail = window[window.len() - keep..].to_vec();
        pos += read as u64;
    }
    found
}

fn joined(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

/// Inspects the installed Store desktop build. The Rust core reads the OS proxy natively,
/// while the Electron durable WebSocket only routes through the proxy when NODE_USE_ENV_PROXY=1
/// and HTTPS_PROXY/HTTP_PROXY are injected. The two capabilities are reported separately.
pub fn detect_codex_capabilities() -> CodexCapabilities {
    let checked_at = now_iso();
    let (version, package_root) = match find_store_package() {
        Some(v) => v,
        None => {
            return CodexCapabilities {
                detected: false,
                native_system_proxy: false,
                env_proxy_required: true,
                source: "unknown".into(),
                checked_at,
                detail: Some(
                    "未找到 Store 版 Codex 安装目录，按安全默认值继续注入代理环境变量。".into(),
                ),
                ..Default::default()
            };
        }
    };
    let resources = package_root.join("app").join("resources");
    let core_path = resources.join("codex.exe");
    let asar_path = resources.join("app.asar");
    let core_exists = core_path.is_file();
    let asar_exists = asar_path.is_file();
    let core_markers = if core_exists {
        scan_markers(&core_path, &CORE_MARKERS)
    } else {
        Vec::new()
    };
    let native = core_markers.iter().any(|m| {
        matches!(
            m.as_str(),
            "WinHttpGetIEProxyConfigForCurrentUser" | "network.proxy_url" | "Internet Settings"
        )
    });
    let websocket = core_markers.iter().any(|m| m == "responses_websocket");
    let asar_markers = if asar_exists {
        scan_markers(&asar_path, &["NODE_USE_ENV_PROXY", "responses_websocket"])
    } else {
        Vec::new()
    };
    let durable_ws_uses_env = asar_markers.iter().any(|m| m == "NODE_USE_ENV_PROXY");
    let env_proxy_required = if asar_exists {
        durable_ws_uses_env || asar_markers.is_empty() || !native
    } else {
        true
    };
    CodexCapabilities {
        detected: core_exists || asar_exists,
        version,
        core_path: if core_exists {
            Some(joined(&core_path))
        } else {
            None
        },
        native_system_proxy: native,
        env_proxy_required,
        websocket_transport: websocket || asar_markers.iter().any(|m| m == "responses_websocket"),
        realtime_voice: core_markers.iter().any(|m| m == "thread/realtime"),
        auth_mode_field: core_markers.iter().any(|m| m == "auth_mode"),
        source: if core_exists || asar_exists {
            "binary".into()
        } else {
            "package".into()
        },
        checked_at,
        detail: Some(if env_proxy_required {
            "启动时同步代理环境变量以支持桌面长连接。".into()
        } else {
            "未检测到 durable WebSocket 环境代理门控标记。".into()
        }),
    }
}

/// Builds the environment map for a Codex child process with the system proxy applied.
pub fn codex_child_env(
    proxy_url: Option<&str>,
    bypass: &[String],
) -> (
    std::collections::BTreeMap<String, String>,
    bool,
    Option<String>,
) {
    let base: std::collections::BTreeMap<String, String> = std::env::vars().collect();
    crate::netutil::build_codex_launch_env(&base, proxy_url, bypass)
}

/// Exposed for future cache invalidation checks: fingerprints the installed desktop bundle.
pub fn fingerprint(path: &Path) -> Option<(u64, u128)> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis();
    Some((meta.len(), mtime))
}
