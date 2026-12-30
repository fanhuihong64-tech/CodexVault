use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Default)]
pub struct DetectedProcess {
    pub name: String,
    pub pid: u32,
    pub path: Option<String>,
    pub role: String, // "main" | "helper"
}

#[derive(Debug, Clone, Default)]
pub struct ProcessDetection {
    pub running: bool,
    pub names: Vec<String>,
    pub processes: Vec<DetectedProcess>,
    pub main_running: bool,
    pub helpers: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ProcessCloseResult {
    pub closed: u32,
    pub failed: u32,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ProcessLaunchResult {
    pub launched: bool,
    pub path: Option<String>,
    pub error: Option<String>,
    pub method: Option<String>,
    pub env_applied: Option<bool>,
    pub package_identity: Option<bool>,
    pub warning: Option<String>,
}

const WINDOWS_CODEX_APP_IDS: [&str; 2] = ["OpenAI.Codex_2p2nqsd0c76g0!App", "OpenAI.Codex!App"];
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn base_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn is_excluded_name(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    stem == "codex-windows-sandbox-service"
}

/// Returns "main", "helper" or empty string.
pub fn classify_process_name(name: &str) -> &'static str {
    let value = name.trim();
    if value.is_empty() || is_excluded_name(value) {
        return "";
    }
    let lower = value.to_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    if stem == "codex" || stem == "chatgpt" {
        return "main";
    }
    if stem == "codex-code-mode-host" || stem == "codex-computer-use-swift" {
        return "helper";
    }
    ""
}

pub fn is_packaged_app_exe(file_path: &str) -> bool {
    let lower = file_path.replace('/', "\\").to_lowercase();
    if let Some(idx) = lower.find("\\windowsapps\\openai.codex") {
        let rest = &lower[idx..];
        if rest.contains("\\app\\") {
            return true;
        }
    }
    false
}

pub fn is_app_execution_alias(file_path: &str) -> bool {
    let value = file_path.replace('/', "\\");
    let lower = value.to_lowercase();
    if !lower.contains("\\microsoft\\windowsapps\\") {
        return false;
    }
    if is_packaged_app_exe(file_path) {
        return false;
    }
    matches!(
        base_name(&value).to_lowercase().as_str(),
        "chatgpt-desktop.exe" | "chatgpt.exe" | "codex.exe"
    )
}

fn is_main_executable_path(file_path: &str) -> bool {
    let lower = file_path.replace('/', "\\").to_lowercase();
    if lower.contains("\\resources\\") {
        return false;
    }
    let base = base_name(&lower);
    base == "chatgpt.exe" || base == "codex.exe"
}

/// Native process snapshots avoid launching tasklist.exe on every heartbeat
/// and do not depend on the current console language or code page.
#[cfg(windows)]
pub(crate) fn tasklist_processes() -> Result<Vec<(String, u32)>, String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
    };
    // SAFETY: the handle is owned exclusively here and closed after enumeration.
    // ToolHelp requires a zeroed struct with its size initialized before use.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err("无法读取进程列表。".into());
        }
        let mut row: PROCESSENTRY32W = std::mem::zeroed();
        row.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut rows = Vec::new();
        let mut found = Process32FirstW(snapshot, &mut row);
        while found != 0 {
            if row.th32ProcessID != 0 {
                let len = row
                    .szExeFile
                    .iter()
                    .position(|ch| *ch == 0)
                    .unwrap_or(row.szExeFile.len());
                rows.push((
                    String::from_utf16_lossy(&row.szExeFile[..len]),
                    row.th32ProcessID,
                ));
            }
            found = Process32NextW(snapshot, &mut row);
        }
        let err = GetLastError();
        CloseHandle(snapshot);
        if err != ERROR_NO_MORE_FILES {
            return Err("进程列表不完整，已暂停操作。".into());
        }
        Ok(rows)
    }
}

#[cfg(all(test, windows))]
#[test]
fn process_snapshot_contains_test_process() {
    assert!(tasklist_processes()
        .unwrap()
        .iter()
        .any(|(_, pid)| *pid == std::process::id()));
}

#[cfg(not(windows))]
pub(crate) fn tasklist_processes() -> Result<Vec<(String, u32)>, String> {
    let out = hidden_command("ps")
        .args(["-axo", "pid=,comm="])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("系统未能列出进程，已暂停操作。".into());
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut list = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let pid_str = parts.next().unwrap_or("");
        let comm = parts.next().unwrap_or("").trim();
        let pid: u32 = match pid_str.trim().parse() {
            Ok(p) => p,
            Err(_) => continue,
        };
        let name = if comm.contains('/') {
            comm.rsplit('/').next().unwrap_or(comm).to_string()
        } else {
            comm.to_string()
        };
        list.push((name, pid));
    }
    Ok(list)
}

pub fn detect_codex_processes() -> ProcessDetection {
    detect_codex_processes_checked().unwrap_or_default()
}

pub(crate) fn detect_codex_processes_checked() -> Result<ProcessDetection, String> {
    let list = tasklist_processes()?;
    if list.is_empty() {
        return Err("无法确认 Codex 运行状态，已暂停操作。".into());
    }
    let mut names: HashSet<String> = HashSet::new();
    let mut processes: Vec<DetectedProcess> = Vec::new();
    for (name, pid) in list {
        let role = classify_process_name(&name);
        if role.is_empty() {
            continue;
        }
        names.insert(name.clone());
        processes.push(DetectedProcess {
            name,
            pid,
            path: None,
            role: role.to_string(),
        });
    }
    let mut sorted_names: Vec<String> = names.into_iter().collect();
    sorted_names.sort();
    let main_running = processes.iter().any(|p| p.role == "main");
    let mut helper_set: Vec<String> = processes
        .iter()
        .filter(|p| p.role == "helper")
        .map(|p| p.name.clone())
        .collect();
    helper_set.sort();
    helper_set.dedup();
    Ok(ProcessDetection {
        running: !processes.is_empty(),
        names: sorted_names,
        processes,
        main_running,
        helpers: helper_set,
    })
}

#[derive(Debug, Deserialize)]
struct CimProcess {
    #[serde(rename = "ProcessId")]
    process_id: Option<u32>,
    #[serde(rename = "ParentProcessId")]
    parent_process_id: Option<u32>,
    #[serde(rename = "Name")]
    name: Option<String>,
    #[serde(rename = "ExecutablePath")]
    executable_path: Option<String>,
}

#[derive(Debug, Clone)]
struct WindowsProcessInfo {
    pid: u32,
    parent_pid: u32,
    name: String,
    path: Option<String>,
}

fn resolve_windows_process_tree(
    names: &[String],
    processes: &[DetectedProcess],
) -> HashMap<u32, WindowsProcessInfo> {
    let mut map: HashMap<u32, WindowsProcessInfo> = HashMap::new();
    let safe_names: Vec<String> = names
        .iter()
        .map(|n| n.replace('\'', ""))
        .filter(|n| !classify_process_name(n).is_empty())
        .collect();
    let filter = if !safe_names.is_empty() {
        safe_names
            .iter()
            .map(|n| format!("Name='{}'", n))
            .collect::<Vec<_>>()
            .join(" OR ")
    } else {
        let pids: Vec<u32> = processes.iter().map(|p| p.pid).filter(|p| *p > 0).collect();
        if pids.is_empty() {
            return map;
        }
        pids.iter()
            .map(|p| format!("ProcessId={}", p))
            .collect::<Vec<_>>()
            .join(" OR ")
    };
    let script = format!(
        "Get-CimInstance Win32_Process -Filter \"{}\" | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath | ConvertTo-Json -Compress",
        filter
    );
    let out = match hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
    {
        Ok(o) => o,
        Err(_) => return map,
    };
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        return map;
    }
    let parsed: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return map,
    };
    let items: Vec<serde_json::Value> = match parsed {
        serde_json::Value::Array(arr) => arr,
        other => vec![other],
    };
    for item in items {
        if let Ok(rec) = serde_json::from_value::<CimProcess>(item) {
            let pid = rec.process_id.unwrap_or(0);
            if pid == 0 {
                continue;
            }
            map.insert(
                pid,
                WindowsProcessInfo {
                    pid,
                    parent_pid: rec.parent_process_id.unwrap_or(0),
                    name: rec.name.unwrap_or_default(),
                    path: rec.executable_path.filter(|s| !s.is_empty()),
                },
            );
        }
    }
    map
}

fn main_executable_score(path: &str) -> u32 {
    let lower = path.replace('/', "\\").to_lowercase();
    if lower.contains("\\resources\\") {
        return 3;
    }
    if lower.ends_with("\\app\\chatgpt.exe") {
        return 0;
    }
    let base = base_name(&lower);
    if base == "chatgpt.exe" {
        1
    } else if base == "codex.exe" {
        2
    } else {
        4
    }
}

#[cfg(windows)]
fn run_taskkill(args: &[String]) {
    let _ = hidden_command("taskkill").args(args).output();
}

fn wait_gone(timeout_ms: u64) -> ProcessDetection {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut current = detect_codex_processes();
    while current.running && Instant::now() < deadline {
        sleep(Duration::from_millis(320));
        current = detect_codex_processes();
    }
    current
}

pub fn close_codex_processes(processes: &[DetectedProcess]) -> ProcessCloseResult {
    let mut paths: Vec<String> = Vec::new();
    let mut closed: u32 = 0;
    if processes.is_empty() {
        return ProcessCloseResult {
            closed: 0,
            failed: 0,
            paths,
        };
    }
    let mut names: Vec<String> = processes
        .iter()
        .map(|p| p.name.clone())
        .filter(|n| !n.is_empty())
        .collect();
    names.sort();
    names.dedup();
    let tree = resolve_windows_process_tree(&names, processes);
    let mut known_pids: HashSet<u32> = processes.iter().map(|p| p.pid).collect();
    known_pids.extend(tree.keys().copied());

    let mut roots: Vec<DetectedProcess> = Vec::new();
    if !tree.is_empty() {
        for info in tree.values() {
            if !known_pids.contains(&info.parent_pid) || info.parent_pid == info.pid {
                roots.push(DetectedProcess {
                    name: if info.name.is_empty() {
                        "Codex.exe".into()
                    } else {
                        info.name.clone()
                    },
                    pid: info.pid,
                    path: info.path.clone(),
                    role: classify_process_name(&info.name).to_string(),
                });
            }
        }
    }
    if roots.is_empty() {
        for p in processes {
            if p.pid > 0
                && (p.path.is_none() || is_main_executable_path(p.path.as_deref().unwrap_or("")))
            {
                roots.push(p.clone());
            }
        }
        if roots.is_empty() {
            roots.extend(processes.iter().cloned());
        }
    }
    roots.sort_by_key(|r| main_executable_score(r.path.as_deref().unwrap_or("")));

    let mut unique_paths: HashMap<String, u32> = HashMap::new();
    for root in &roots {
        if let Some(path) = &root.path {
            unique_paths.insert(path.clone(), main_executable_score(path));
        }
        let args: Vec<String> = if root.pid > 0 {
            vec![
                "/PID".into(),
                root.pid.to_string(),
                "/T".into(),
                "/F".into(),
            ]
        } else {
            vec!["/IM".into(), root.name.clone(), "/T".into(), "/F".into()]
        };
        #[cfg(windows)]
        {
            run_taskkill(&args);
            closed += 1;
        }
        #[cfg(not(windows))]
        {
            let _ = args;
            if root.pid > 0 {
                let _ = hidden_command("kill")
                    .args(["-9", &root.pid.to_string()])
                    .output();
                closed += 1;
            }
        }
    }
    let mut path_list: Vec<(String, u32)> = unique_paths.into_iter().collect();
    path_list.sort_by_key(|(_, score)| *score);
    paths.extend(path_list.into_iter().map(|(p, _)| p));

    let mut remaining = wait_gone(2600);
    if remaining.running {
        for name in &remaining.names {
            let args = vec!["/IM".to_string(), name.clone(), "/T".into(), "/F".into()];
            #[cfg(windows)]
            run_taskkill(&args);
            #[cfg(not(windows))]
            {
                let _ = args;
                let _ = hidden_command("kill").args(["-9", name]).output();
            }
        }
        remaining = wait_gone(1400);
    }
    let failed = if remaining.running {
        (remaining.processes.len() as u32).max(1)
    } else {
        0
    };
    if failed == 0 && closed == 0 {
        closed = 1;
    }
    ProcessCloseResult {
        closed,
        failed,
        paths,
    }
}

pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        tasklist_processes().is_ok_and(|rows| rows.iter().any(|(_, id)| *id == pid))
    }
    #[cfg(not(windows))]
    {
        hidden_command("ps")
            .args(["-p", &pid.to_string(), "-o", "pid="])
            .output()
            .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
            .unwrap_or(false)
    }
}

fn wait_for_running(timeout_ms: u64) -> bool {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    while Instant::now() < deadline {
        sleep(Duration::from_millis(350));
        let detection = detect_codex_processes();
        if detection.main_running {
            return true;
        }
    }
    false
}

fn spawn_detached(
    exe: &str,
    args: &[String],
    env: Option<&BTreeMap<String, String>>,
    raw_args: Option<&str>,
) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    if let Some(raw) = raw_args {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(raw);
        }
        #[cfg(not(windows))]
        {
            cmd.args(args);
        }
    } else {
        cmd.args(args);
    }
    if let Some(extra) = env {
        let mut merged: BTreeMap<String, String> = std::env::vars().collect();
        for (k, v) in extra {
            merged.insert(k.clone(), v.clone());
        }
        cmd.env_clear();
        cmd.envs(merged);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let lower = exe.to_lowercase();
        let flags = if lower.ends_with(".exe")
            && !lower.ends_with("cmd.exe")
            && !lower.ends_with("explorer.exe")
        {
            DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        } else {
            CREATE_NO_WINDOW
        };
        cmd.creation_flags(flags);
    }
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    // Detach: dropping Child does not terminate it on Windows.
    let _ = child.id();
    Ok(())
}

fn list_directory_safe(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn env_value(key: &str) -> String {
    std::env::var(key).unwrap_or_default()
}

fn path_exists(path: &str) -> bool {
    Path::new(path).exists()
}

fn main_exe_from_preferred(preferred: Option<&str>) -> Option<String> {
    let preferred = preferred?;
    let lower = preferred.replace('/', "\\").to_lowercase();
    if lower.contains("\\resources\\")
        && (lower.ends_with("codex.exe") || lower.ends_with("codex-core-command-runner.exe"))
    {
        let p = Path::new(preferred);
        let app_dir = p.parent()?.parent()?;
        for name in ["ChatGPT.exe", "Codex.exe"] {
            let candidate = app_dir.join(name);
            if candidate.exists() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
        return None;
    }
    if path_exists(preferred) && is_main_executable_path(preferred) {
        Some(preferred.to_string())
    } else {
        None
    }
}

fn windows_launch_candidates(preferred: Option<&str>) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut push = |candidate: Option<String>| {
        if let Some(c) = candidate {
            if !c.is_empty() && !candidates.iter().any(|item| item.eq_ignore_ascii_case(&c)) {
                candidates.push(c);
            }
        }
    };
    push(main_exe_from_preferred(preferred));
    let local = env_value("LOCALAPPDATA");
    let program_files = env_value("ProgramFiles");
    let program_files_x86 = env_value("ProgramFiles(x86)");
    if !local.is_empty() {
        let l = PathBuf::from(&local);
        push(Some(
            l.join("Programs")
                .join("ChatGPT")
                .join("ChatGPT.exe")
                .to_string_lossy()
                .to_string(),
        ));
        push(Some(
            l.join("Programs")
                .join("Codex")
                .join("Codex.exe")
                .to_string_lossy()
                .to_string(),
        ));
        push(Some(
            l.join("Codex")
                .join("Codex.exe")
                .to_string_lossy()
                .to_string(),
        ));
        push(Some(
            l.join("Microsoft")
                .join("WindowsApps")
                .join("Codex.exe")
                .to_string_lossy()
                .to_string(),
        ));
        let alias_root = l.join("Microsoft").join("WindowsApps");
        push(Some(
            alias_root
                .join("chatgpt-desktop.exe")
                .to_string_lossy()
                .to_string(),
        ));
        for dir in list_directory_safe(&alias_root) {
            let low = dir.to_lowercase();
            if low.starts_with("openai.codex_") && !low.contains("primaryruntime") {
                push(Some(
                    alias_root
                        .join(dir)
                        .join("chatgpt-desktop.exe")
                        .to_string_lossy()
                        .to_string(),
                ));
            }
        }
        push(Some(
            alias_root
                .join("OpenAI.Codex_2p2nqsd0c76g0")
                .join("chatgpt-desktop.exe")
                .to_string_lossy()
                .to_string(),
        ));
    }
    if !program_files.is_empty() {
        push(Some(
            PathBuf::from(&program_files)
                .join("Codex")
                .join("Codex.exe")
                .to_string_lossy()
                .to_string(),
        ));
    }
    if !program_files_x86.is_empty() {
        push(Some(
            PathBuf::from(&program_files_x86)
                .join("Codex")
                .join("Codex.exe")
                .to_string_lossy()
                .to_string(),
        ));
    }
    let root = Path::new("C:\\Program Files\\WindowsApps");
    for dir in list_directory_safe(root) {
        let low = dir.to_lowercase();
        if low.starts_with("openai.codex_") && !low.contains("primaryruntime") {
            push(Some(
                root.join(&dir)
                    .join("app")
                    .join("ChatGPT.exe")
                    .to_string_lossy()
                    .to_string(),
            ));
            push(Some(
                root.join(&dir)
                    .join("app")
                    .join("Codex.exe")
                    .to_string_lossy()
                    .to_string(),
            ));
        }
    }
    for key in ["APPDATA", "ProgramData"] {
        let val = env_value(key);
        if !val.is_empty() {
            let dir = PathBuf::from(val)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs");
            for shortcut in [
                "Codex.lnk",
                "OpenAI Codex.lnk",
                "ChatGPT.lnk",
                "OpenAI ChatGPT.lnk",
            ] {
                push(Some(dir.join(shortcut).to_string_lossy().to_string()));
            }
        }
    }
    candidates
}

fn resolve_windows_codex_app_id() -> Option<String> {
    let script = "Get-StartApps | Where-Object { $_.Name -in @('ChatGPT','Codex','OpenAI Codex') } | Select-Object -First 1 -ExpandProperty AppID";
    let out = hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .ok()?;
    let app_id = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if app_id.is_empty() {
        return None;
    }
    let parts: Vec<&str> = app_id.split('!').collect();
    if parts.len() == 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
        })
    {
        Some(app_id)
    } else {
        None
    }
}

fn pending_launch() -> ProcessLaunchResult {
    ProcessLaunchResult {
        error: Some(
            "已发送 Codex 启动请求，20 秒内未检测到主进程，为避免重复打开已停止重试。".into(),
        ),
        ..Default::default()
    }
}

#[cfg(windows)]
fn launch_windows(
    preferred: Option<&str>,
    child_env: Option<&BTreeMap<String, String>>,
) -> ProcessLaunchResult {
    if detect_codex_processes().main_running {
        return ProcessLaunchResult {
            launched: true,
            method: Some("existing".into()),
            ..Default::default()
        };
    }
    let discovered = windows_launch_candidates(preferred);
    let mut last_error: Option<String> = None;
    let mut candidates: Vec<String> = if child_env.is_some() {
        let mut ordered: Vec<String> = discovered
            .iter()
            .filter(|c| is_app_execution_alias(c))
            .cloned()
            .collect();
        ordered.extend(
            discovered
                .iter()
                .filter(|c| !is_app_execution_alias(c))
                .cloned(),
        );
        ordered
    } else {
        discovered.clone()
    };
    if candidates.is_empty() {
        candidates = discovered;
    }
    let prefer_packaged = child_env.is_none()
        && candidates
            .iter()
            .any(|c| is_packaged_app_exe(c) || is_app_execution_alias(c));
    if prefer_packaged {
        if let Some(shortcut) = candidates
            .iter()
            .find(|c| c.to_lowercase().ends_with(".lnk") && path_exists(c))
        {
            let raw = format!("/d /c start \"\" \"{}\"", shortcut);
            match spawn_detached("cmd.exe", &[], None, Some(&raw)) {
                Ok(()) => {
                    if !wait_for_running(20000) {
                        return pending_launch();
                    } else {
                        return ProcessLaunchResult {
                            launched: true,
                            path: Some(shortcut.clone()),
                            method: Some("shortcut".into()),
                            package_identity: Some(true),
                            ..Default::default()
                        };
                    }
                }
                Err(e) => last_error = Some(e),
            }
        }
        let mut early_ids: Vec<String> = Vec::new();
        if let Some(id) = resolve_windows_codex_app_id() {
            early_ids.push(id);
        }
        early_ids.extend(WINDOWS_CODEX_APP_IDS.iter().map(|s| s.to_string()));
        let mut tried: HashSet<String> = HashSet::new();
        for app_id in early_ids {
            if !tried.insert(app_id.clone()) {
                continue;
            }
            let target = format!("shell:AppsFolder\\{}", app_id);
            match spawn_detached("explorer.exe", std::slice::from_ref(&target), None, None) {
                Ok(()) => {
                    if !wait_for_running(20000) {
                        return pending_launch();
                    } else {
                        return ProcessLaunchResult {
                            launched: true,
                            path: Some(target),
                            method: Some("appid".into()),
                            package_identity: Some(true),
                            ..Default::default()
                        };
                    }
                }
                Err(e) => last_error = Some(e),
            }
        }
    }
    for candidate in &candidates {
        let lower = candidate.to_lowercase();
        if lower.ends_with(".exe") && path_exists(candidate) {
            match spawn_detached(candidate, &[], child_env, None) {
                Ok(()) => {}
                Err(e) => {
                    last_error = Some(e);
                    continue;
                }
            }
            if !wait_for_running(20000) {
                return pending_launch();
            } else {
                let packaged = is_packaged_app_exe(candidate);
                return ProcessLaunchResult {
                    launched: true,
                    path: Some(candidate.clone()),
                    method: Some("exe".into()),
                    env_applied: child_env.map(|_| true),
                    package_identity: Some(!packaged),
                    warning: if packaged {
                        Some("Codex 以直接启动打包程序的方式打开，缺少 MSIX 包身份，Skydive 等打包组件将无法使用。".into())
                    } else {
                        None
                    },
                    ..Default::default()
                };
            }
        }
    }
    if last_error.is_none() {
        if let Some(shortcut) = candidates
            .iter()
            .find(|c| c.to_lowercase().ends_with(".lnk") && path_exists(c))
        {
            let raw = format!("/d /c start \"\" \"{}\"", shortcut);
            match spawn_detached("cmd.exe", &[], child_env, Some(&raw)) {
                Ok(()) => {
                    if !wait_for_running(20000) {
                        return pending_launch();
                    } else {
                        return ProcessLaunchResult {
                            launched: true,
                            path: Some(shortcut.clone()),
                            method: Some("shortcut".into()),
                            ..Default::default()
                        };
                    }
                }
                Err(e) => last_error = Some(e),
            }
        }
    }
    let mut app_ids: Vec<String> = Vec::new();
    if let Some(id) = resolve_windows_codex_app_id() {
        app_ids.push(id);
    }
    app_ids.extend(WINDOWS_CODEX_APP_IDS.iter().map(|s| s.to_string()));
    let mut tried: HashSet<String> = HashSet::new();
    for app_id in app_ids {
        if !tried.insert(app_id.clone()) {
            continue;
        }
        let target = format!("shell:AppsFolder\\{}", app_id);
        match spawn_detached("explorer.exe", std::slice::from_ref(&target), None, None) {
            Ok(()) => {
                if !wait_for_running(20000) {
                    return pending_launch();
                } else {
                    return ProcessLaunchResult {
                        launched: true,
                        path: Some(target),
                        method: Some("appid".into()),
                        ..Default::default()
                    };
                }
            }
            Err(e) => last_error = Some(e),
        }
    }
    ProcessLaunchResult {
        launched: false,
        error: Some(last_error.unwrap_or_else(|| "未找到 Codex 程序".into())),
        method: Some("exe".into()),
        ..Default::default()
    }
}

pub fn launch_codex_app(
    preferred_path: Option<&str>,
    child_env: Option<&BTreeMap<String, String>>,
) -> ProcessLaunchResult {
    #[cfg(windows)]
    {
        launch_windows(preferred_path, child_env)
    }
    #[cfg(target_os = "macos")]
    {
        let home = env_value("HOME");
        let mut candidates: Vec<String> = Vec::new();
        if let Some(p) = preferred_path {
            candidates.push(p.to_string());
        }
        candidates.extend([
            "/Applications/Codex.app".into(),
            format!("{}/Applications/Codex.app", home),
            "/Applications/ChatGPT.app".into(),
            format!("{}/Applications/ChatGPT.app", home),
        ]);
        let app = match candidates.into_iter().find(|c| path_exists(c)) {
            Some(a) => a,
            None => {
                return ProcessLaunchResult {
                    launched: false,
                    error: Some("未找到 Codex 程序".into()),
                    ..Default::default()
                }
            }
        };
        return match spawn_detached("open", &["-a".to_string(), app.clone()], None, None) {
            Ok(()) => ProcessLaunchResult {
                launched: true,
                path: Some(app),
                method: Some("open".into()),
                ..Default::default()
            },
            Err(e) => ProcessLaunchResult {
                launched: false,
                path: Some(app),
                error: Some(e),
                ..Default::default()
            },
        };
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = preferred_path;
        let _ = child_env;
        ProcessLaunchResult {
            launched: false,
            error: Some("当前平台不支持自动打开".into()),
            ..Default::default()
        }
    }
}
