use crate::model::*;
use crate::util::{now_iso, read_json_file};
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

static LEVEL_LINE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^(\d{4}-\d{2}-\d{2}T\S+)\s+(error|fatal|critical|crit|warn|warning)\b\s*(.*)$").unwrap());
static QUOTED_MESSAGE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"message="([^"]+)""#).unwrap());
static QUOTED_ERROR_MSG: Lazy<Regex> = Lazy::new(|| Regex::new(r#"errorMessage="([^"]+)""#).unwrap());
static STREAM_SQLITE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)failed to connect to Responses WebSocket|stream connection failed|error sending request for url|tls handshake eof|prewarm setup failed|reconnect_attempt=")
        .unwrap()
});

#[derive(Debug, Clone, Default)]
struct ReconnectAccumulator {
    scheduled: u32,
    errors: u32,
    sqlite_stream_failures: u32,
    last_at: Option<String>,
    last_message: Option<String>,
    last_connected_at: Option<String>,
}

impl ReconnectAccumulator {
    fn note_time(&mut self, at: &str, message: Option<String>) {
        if self.last_at.as_deref().map(|cur| at >= cur).unwrap_or(true) {
            self.last_at = Some(at.to_string());
            if message.is_some() {
                self.last_message = message;
            }
        }
    }

    fn note_connected(&mut self, at: &str) {
        if self
            .last_connected_at
            .as_deref()
            .map(|cur| at >= cur)
            .unwrap_or(true)
        {
            self.last_connected_at = Some(at.to_string());
        }
    }

    fn summary(&self) -> CodexReconnectSummary {
        let count = self.scheduled.max(self.errors) + self.sqlite_stream_failures;
        if count == 0 {
            return CodexReconnectSummary::default();
        }
        let active = match (&self.last_at, &self.last_connected_at) {
            (Some(last), Some(connected)) => last > connected,
            (Some(_), None) => true,
            _ => false,
        };
        CodexReconnectSummary {
            count,
            last_at: self.last_at.clone(),
            last_message: self.last_message.clone(),
            last_connected_at: self.last_connected_at.clone(),
            active,
        }
    }
}

fn local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

pub fn codex_home() -> PathBuf {
    if let Ok(raw) = std::env::var("CODEX_HOME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    crate::util::home_dir().join(".codex")
}

pub fn log_sources() -> Vec<CodexLogSource> {
    let mut sources = Vec::new();
    if let Some(local) = local_app_data() {
        let packages = local.join("Packages");
        if let Ok(entries) = fs::read_dir(&packages) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.to_lowercase().starts_with("openai.codex_") {
                    continue;
                }
                let root = entry
                    .path()
                    .join("LocalCache")
                    .join("Local")
                    .join("Codex")
                    .join("Logs");
                let available = root.is_dir();
                sources.push(CodexLogSource {
                    key: "store".into(),
                    label: "Store 应用日志".into(),
                    path: root.to_string_lossy().to_string(),
                    available,
                    detail: if available {
                        None
                    } else {
                        Some("容器内暂无日志目录；当前 Store 版把桌面日志写入「Codex 桌面日志」".into())
                    },
                });
            }
        }
        let desktop = local.join("Codex").join("Logs");
        sources.push(CodexLogSource {
            key: "legacy".into(),
            label: "Codex 桌面日志".into(),
            path: desktop.to_string_lossy().to_string(),
            available: desktop.is_dir(),
            detail: None,
        });
    }
    let sqlite_path = codex_home().join("logs_2.sqlite");
    let sqlite_available = sqlite_path.is_file();
    sources.push(CodexLogSource {
        key: "sqlite".into(),
        label: "核心日志数据库".into(),
        path: sqlite_path.to_string_lossy().to_string(),
        available: sqlite_available,
        detail: if sqlite_available { None } else { Some("未找到 logs_2.sqlite".into()) },
    });
    sources
}

fn collect_files(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, u128)>) {
    if depth > 4 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir {
            collect_files(&path, depth + 1, out);
        } else if path.extension().map(|e| e.to_string_lossy().eq_ignore_ascii_case("log")).unwrap_or(false) {
            let mtime = fs::metadata(&path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            out.push((path, mtime));
        }
    }
}

fn newest_desktop_logs(limit: usize) -> Vec<PathBuf> {
    let mut files: Vec<(PathBuf, u128)> = Vec::new();
    for source in log_sources() {
        if source.key != "sqlite" && source.available {
            collect_files(Path::new(&source.path), 0, &mut files);
        } else if source.key == "sqlite" && source.available {
            collect_files(Path::new(&source.path), 0, &mut files);
        }
    }
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files.dedup_by(|a, b| a.0 == b.0);
    files.into_iter().take(limit).map(|(p, _)| p).collect()
}

fn line_time(line: &str) -> Option<String> {
    let first = line.split_whitespace().next()?;
    if first.len() < 20 || !first.contains('T') {
        return None;
    }
    if chrono::DateTime::parse_from_rfc3339(first).is_ok() {
        Some(first.to_string())
    } else {
        None
    }
}

fn quoted(re: &Regex, line: &str) -> Option<String> {
    re.captures(line)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().chars().take(300).collect())
}

fn normalize_key(text: &str) -> String {
    static UUIDS: Lazy<Regex> = Lazy::new(|| Regex::new(r"[0-9a-fA-F]{8}-[0-9a-fA-F-]{27,}").unwrap());
    static LONG_HEX: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b[0-9a-fA-F]{12,}\b").unwrap());
    static LONG_NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b\d{5,}\b").unwrap());
    let s = UUIDS.replace_all(text, "<uuid>");
    let s = LONG_HEX.replace_all(&s, "<hex>");
    let s = LONG_NUM.replace_all(&s, "<num>");
    s.chars().take(160).collect()
}

fn classify_raw(level: &str, message: &str, detail: &str) -> (String, String, String, String, bool, String, Option<String>, Option<String>) {
    let lower = message.to_lowercase();
    let hay = format!("{}\n{}", message, detail).to_lowercase();
    if hay.contains("resizeobserver loop completed")
        || hay.contains("ignoring interface.icon_large")
        || hay.contains("failed to create shell snapshot")
        || hay.contains("chatgpt_pubsub")
        || hay.contains("browser-sidebar-manager")
        || hay.contains("iab_lifecycle")
        || hay.contains("sa_server_request_failed")
        || hay.contains("mcp_app_sandbox")
        || hay.contains("git.command.complete")
        || hay.contains("tpp-local-executor")
        || hay.contains("noise_reason=\"websocket_error\"")
        || hay.contains("skills/list")
        || hay.contains("plugins_for_config")
        || hay.contains("app_server.request{otel.kind")
    {
        return (
            "noise".into(),
            "noise".into(),
            "运行时噪声".into(),
            lower.clone(),
            true,
            String::new(),
            None,
            None,
        );
    }
    if hay.contains("error retrieving eligible distro") || hay.contains("wsl_discovery_refresh_failed") || message.contains("[wsl]") {
        return (
            "text/wsl-distro".into(),
            "environment".into(),
            "WSL 发行版检测失败".into(),
            "桌面端无法枚举可用的 WSL 发行版。".into(),
            false,
            "未使用 WSL 可忽略；否则运行 wsl --status 检查。".into(),
            Some("未安装 WSL 发行版时属于 Codex 的预期提示。".into()),
            None,
        );
    }
    if hay.contains("app_server_connection.websocket_error")
        || hay.contains("connection_failed_before_ready")
        || hay.contains("reconnect_failed")
    {
        return (
            "text/app-server-connection-error".into(),
            "network".into(),
            "Codex 远程连接中断".into(),
            "桌面端与 Codex 后端的 durable WebSocket 连接失败。".into(),
            false,
            "检查系统代理是否作用于 Codex，或执行「应用代理并重启 Codex」。".into(),
            Some("1.6.3+ 起 durable WebSocket 依赖 NODE_USE_ENV_PROXY=1 + HTTPS_PROXY/HTTP_PROXY 注入。".into()),
            None,
        );
    }
    if hay.contains("responses_retry") || hay.contains("retrying response stream") || hay.contains("request_timeout") {
        return (
            "sqlite/responses-retry".into(),
            "network".into(),
            "模型响应重试".into(),
            "模型请求失败后自动重试，通常与网络波动或代理节点有关。".into(),
            false,
            "切换代理节点或检查网络；频繁重试时可执行「应用代理并重启 Codex」。".into(),
            None,
            None,
        );
    }
    if hay.contains("failed to connect to responses websocket") || hay.contains("stream connection failed") {
        return (
            "sqlite/responses-websocket".into(),
            "network".into(),
            "模型流式 WebSocket 连接失败".into(),
            "Codex 核心无法建立到 Responses WebSocket 的连接。".into(),
            false,
            "检查代理链路与节点稳定性；确认代理绕过列表未包含 OpenAI 域名。".into(),
            None,
            None,
        );
    }
    if hay.contains("failed to refresh available models") {
        return (
            "sqlite/models-refresh-timeout".into(),
            "network".into(),
            "模型列表刷新超时".into(),
            "Codex 无法在限定时间内刷新可用模型。".into(),
            false,
            "检查网络/代理延迟，稍后重试。".into(),
            None,
            None,
        );
    }
    if level == "warn" || level == "warning" {
        return ("warn/generic".into(), "runtime".into(), "未归类警告".into(), "WARN 级别日志默认归入噪声。".into(), true, String::new(), None, None);
    }
    (
        "generic/error".into(),
        "unknown".into(),
        "Codex 运行错误".into(),
        "未命中已知规则的 Codex 错误。".into(),
        false,
        "展开原始样本查看详情。".into(),
        None,
        None,
    )
}

fn merge_error(map: &mut HashMap<String, CodexErrorEntry>, at: &str, level: &str, message: &str, detail: &str, file: Option<String>, source: &str) -> bool {
    let (rule_id, category, title, cause, noise, suggestion, raw_detail, target) = classify_raw(level, message, detail);
    let key = if rule_id == "generic/error" || rule_id == "warn/generic" {
        format!("{}:{}", rule_id, normalize_key(message))
    } else {
        format!("{}:{}", rule_id, noise)
    };
    let sample: String = detail.chars().take(600).collect();
    let entry = map.entry(key).or_insert_with(|| CodexErrorEntry {
        at: at.to_string(),
        level: level.to_string(),
        message: message.to_string(),
        title: Some(title.clone()),
        cause: Some(cause.clone()),
        suggestion: if suggestion.is_empty() { None } else { Some(suggestion.clone()) },
        rule_id: Some(rule_id.clone()),
        category: Some(category.clone()),
        id: Some(rule_id.clone()),
        source: Some(source.to_string()),
        noise: Some(noise),
        occurrences: Some(0),
        first_at: Some(at.to_string()),
        last_at: Some(at.to_string()),
        file: file.clone(),
        detail: if sample.is_empty() { None } else { Some(sample.clone()) },
        samples: Some(Vec::new()),
        target: target.clone(),
        ..Default::default()
    });
    entry.occurrences = Some(entry.occurrences.unwrap_or(0) + 1);
    let newer = entry.last_at.as_deref().map(|v| at >= v).unwrap_or(true);
    if newer {
        entry.at = at.to_string();
        entry.last_at = Some(at.to_string());
        entry.message = message.to_string();
        if let Some(d) = raw_detail {
            entry.detail = Some(d);
        }
    }
    if let Some(samples) = entry.samples.as_mut() {
        if samples.len() < 3 {
            samples.push(sample);
        }
    }
    noise
}

fn read_sqlite_rows(codex_home: &Path, since_ms: Option<i64>) -> Vec<(String, String, String, String, String)> {
    let path = codex_home.join("logs_2.sqlite");
    if !path.is_file() {
        return Vec::new();
    }
    let conn = match rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn.prepare(
        "SELECT ts, level, target, feedback_log_body FROM logs WHERE level IN ('ERROR','WARN','FATAL','CRITICAL') ORDER BY id DESC LIMIT 1200",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map([], |row| {
        let ts: f64 = row.get(0)?;
        let level: String = row.get(1)?;
        let target: String = row.get(2)?;
        let body: String = row.get::<_, Option<String>>(3)?.unwrap_or_default();
        Ok((ts, level, target, body))
    });
    let mut out = Vec::new();
    if let Ok(rows) = rows {
        for row in rows.flatten() {
            let ms = (row.0 * 1000.0) as i64;
            if since_ms.map(|s| ms <= s).unwrap_or(false) {
                continue;
            }
            let at = chrono::DateTime::from_timestamp_millis(ms)
                .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                .unwrap_or_else(now_iso);
            out.push((at, row.1.to_lowercase(), row.2, row.3, "sqlite".into()));
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out
}

pub fn cleared_at(data_dir: &Path) -> Option<String> {
    read_json_file(&data_dir.join("logs").join("codex-cleared.json"))
        .and_then(|v| v.get("clearedAt").and_then(|s| s.as_str()).map(|s| s.to_string()))
}

pub fn clear_diagnostics(data_dir: &Path) -> Result<(), String> {
    let dir = data_dir.join("logs");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cleared = now_iso();
    let payload = serde_json::json!({ "clearedAt": cleared });
    fs::write(
        dir.join("codex-cleared.json"),
        serde_json::to_string_pretty(&payload).unwrap_or_default(),
        )
    .map_err(|e| e.to_string())?;
    let _ = fs::write(dir.join("diagnostics.jsonl"), "");
    Ok(())
}

pub fn scan(data_dir: &Path, caps: &CodexCapabilities) -> DiagnosticsSummary {
    let cleared = cleared_at(data_dir);
    let cleared_ms = cleared
        .as_deref()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis());
    let files = newest_desktop_logs(4);
    let mut reconnect = ReconnectAccumulator::default();
    let mut errors: HashMap<String, CodexErrorEntry> = HashMap::new();
    let mut noise_count: f64 = 0.0;
    let mut error_count: f64 = 0.0;
    let mut voice_failures: u32 = 0;
    let mut last_voice_at: Option<String> = None;
    let mut last_voice_message: Option<String> = None;
    let mut available = !files.is_empty();

    for file in &files {
        let text = match fs::read_to_string(file) {
            Ok(t) => t,
            Err(_) => continue,
        };
        // Bound memory for large rolling logs.
        let text = if text.len() > 512 * 1024 {
            let mut start = text.len() - 512 * 1024;
            while start < text.len() && !text.is_char_boundary(start) {
                start += 1;
            }
            &text[start..]
        } else {
            text.as_str()
        };
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() {
                continue;
            }
            let at = match line_time(line) {
                Some(t) => t,
                None => continue,
            };
            if let Some(since) = cleared_ms {
                if chrono::DateTime::parse_from_rfc3339(&at)
                    .map(|d| d.timestamp_millis() <= since)
                    .unwrap_or(false)
                {
                    continue;
                }
            }
            if line.contains("app_server_connection.reconnect_scheduled") {
                reconnect.scheduled += 1;
                reconnect.note_time(&at, None);
            } else if line.contains("app_server_connection.websocket_error") {
                reconnect.errors += 1;
                reconnect.note_time(&at, quoted(&QUOTED_MESSAGE, line).or_else(|| Some("Codex 远程连接失败".into())));
            } else if line.contains("connection_failed_before_ready") {
                reconnect.note_time(&at, quoted(&QUOTED_ERROR_MSG, line).or_else(|| quoted(&QUOTED_MESSAGE, line)));
            }
            if line.contains("next=connected") && line.contains("hostId=durable") {
                reconnect.note_connected(&at);
            }
            if line.contains("Voice chat took too long to start") || line.contains("Failed to start realtime") {
                voice_failures += 1;
                if last_voice_at.as_deref().map(|v| at.as_str() >= v).unwrap_or(true) {
                    last_voice_at = Some(at.clone());
                    last_voice_message = Some(line.chars().take(240).collect());
                }
            }
            let caps_match = match LEVEL_LINE.captures(line) {
                Some(c) => c,
                None => continue,
            };
            let level = caps_match.get(2).map(|m| m.as_str().to_lowercase()).unwrap_or_default();
            let message = caps_match.get(3).map(|m| m.as_str()).unwrap_or("").to_string();
            // A line with websocket_error is already counted as reconnect; keep it in errors too.
            let noise = merge_error(
                &mut errors,
                &at,
                &level,
                &message,
                line,
                file.file_name().map(|n| n.to_string_lossy().to_string()),
                "text",
            );
            if noise {
                noise_count += 1.0;
            } else {
                error_count += 1.0;
            }
        }
    }

    for (at, level, target, body, source) in read_sqlite_rows(&codex_home(), cleared_ms) {
        available = true;
        let is_stream = STREAM_SQLITE.is_match(&body)
            && (target.contains("responses")
                || target.contains("http_client")
                || target.contains("remote_control")
                || target.contains("startup_prewarm")
                || target.contains("responses_retry"));
        if is_stream {
            reconnect.sqlite_stream_failures += 1;
            reconnect.note_time(&at, Some(body.chars().take(200).collect()));
        }
        if target.contains("realtime")
            && (body.contains("failed to start realtime conversation")
                || body.contains("stream disconnected before completion"))
        {
            voice_failures += 1;
            last_voice_at = Some(at.clone());
            last_voice_message = Some(body.chars().take(200).collect());
        }
        let noise = merge_error(
            &mut errors,
            &at,
            &level,
            &body.chars().take(300).collect::<String>(),
            &body,
            Some(target.clone()),
            &source,
        );
        if noise {
            noise_count += 1.0;
        } else {
            error_count += 1.0;
        }
    }

    let reconnect_summary = reconnect.summary();
    let mut grouped: Vec<CodexErrorEntry> = errors.into_values().collect();
    grouped.sort_by(|a, b| {
        b.last_at
            .as_deref()
            .unwrap_or("")
            .cmp(a.last_at.as_deref().unwrap_or(""))
    });
    let sources = log_sources();
    let log_sources_info = CodexLogSourcesInfo {
        sqlite: sources.iter().any(|s| s.key == "sqlite" && s.available),
        text: sources.iter().any(|s| s.key != "sqlite" && s.available),
    };
    let desktop = if cfg!(windows) && log_sources_info.text {
        Some(CodexFlavorInfo {
            flavor: "desktop-msix".into(),
            version: caps.version.clone(),
        })
    } else {
        None
    };
    let environment = CodexEnvironmentInfo {
        codex_home: codex_home().to_string_lossy().to_string(),
        desktop,
        cli: Some(CodexCliInfo { available: false, version: None }),
        log_sources: log_sources_info,
    };
    let realtime = CodexRealtimeSummary {
        available,
        voice_failures,
        stream_failures: reconnect.sqlite_stream_failures,
        last_at: last_voice_at,
        last_message: last_voice_message,
        advice: if voice_failures > 0 {
            Some("实时语音的媒体走 WebRTC（UDP），HTTP 代理无法承载；建议使用 TUN/全局代理，并确认绕过列表未包含 OpenAI 域名。".into())
        } else {
            None
        },
    };
    DiagnosticsSummary {
        checked_at: now_iso(),
        codex_log_available: available,
        codex_error_count: error_count as usize,
        codex_errors: grouped,
        app_errors: read_app_errors(data_dir),
        log_file: data_dir.join("logs").join("diagnostics.jsonl").to_string_lossy().to_string(),
        codex_cleared_at: cleared,
        codex_reconnects: Some(reconnect_summary),
        codex_noise_count: Some(noise_count as usize),
        codex_environment: Some(environment),
        codex_sources: Some(sources),
        codex_realtime: Some(realtime),
    }
}

pub fn read_reconnect(data_dir: &Path) -> CodexReconnectSummary {
    // Lightweight: reuse scan but only needs reconnect; acceptable cadence for manual/guided refresh.
    let caps = CodexCapabilities::default();
    scan(data_dir, &caps)
        .codex_reconnects
        .unwrap_or_default()
}

pub fn read_app_errors(data_dir: &Path) -> Vec<DiagnosticEntry> {
    let path = data_dir.join("logs").join("diagnostics.jsonl");
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    let mut entries: Vec<DiagnosticEntry> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<DiagnosticEntry>(line).ok())
        .collect();
    entries.reverse();
    entries.truncate(12);
    entries
}

pub fn append_app_error(data_dir: &Path, scope: &str, message: &str, detail: Option<&str>) {
    let dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    let entry = DiagnosticEntry {
        at: now_iso(),
        scope: scope.to_string(),
        message: message.chars().take(240).collect(),
        detail: detail.map(|s| s.to_string()),
    };
    let path = dir.join("diagnostics.jsonl");
    let mut lines: Vec<String> = fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .map(|s| s.to_string())
        .collect();
    lines.push(serde_json::to_string(&entry).unwrap_or_default());
    if lines.len() > 80 {
        lines = lines.split_off(lines.len() - 80);
    }
    let _ = fs::write(path, lines.join("\n") + "\n");
}

pub fn log_source_timestamp(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).ok()?.modified().ok()
}