use super::{
    environment::{network_user_env, sync_user_env_inner},
    history,
    probe::{http_probe, lookup},
    AppState,
};
use crate::diagnostics;
use crate::model::CodexCapabilities;
use crate::model::CodexCapabilityPolicy;
use crate::model::NetworkHealthSnapshot;
use crate::model::NetworkHistoryEntry;
use crate::model::NetworkProbeResult;
use crate::model::ProbeCheck;
use crate::model::ProbeCodex;
use crate::model::ProbeProxy;
use crate::netutil;
use crate::process;
use crate::util;

const DEFAULT_BACKEND_URL: &str = "https://codex-cloud-backend.chatgpt.com/";
#[tauri::command]
pub async fn network_probe(
    state: tauri::State<'_, AppState>,
) -> Result<NetworkHealthSnapshot, String> {
    sync_user_env_inner(&state);
    let caps = state.capabilities.lock().unwrap().clone();
    let target = std::env::var("CODEXVAULT_CODEX_BACKEND_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_BACKEND_URL.to_string());
    let proxy = netutil::detect_system_proxy();
    let listening = proxy
        .as_ref()
        .map(|p| netutil::check_tcp_reachable(Some(&p.url), 1500))
        .unwrap_or(false);
    let host = url::Url::parse(&target)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_string()))
        .unwrap_or_else(|| target.clone());

    let (dns, via) = tokio::join!(lookup(&host), async {
        if let Some(p) = proxy.as_ref() {
            http_probe(&target, Some(&p.url), 4000).await
        } else {
            ProbeCheck {
                probed: Some(false),
                ..Default::default()
            }
        }
    });
    let direct_probed = proxy.is_none() || via.ok != Some(true);
    let direct = if direct_probed {
        http_probe(&target, None, 4000).await
    } else {
        ProbeCheck {
            probed: Some(false),
            ..Default::default()
        }
    };
    let codex_running = process::detect_codex_processes().running;
    let diag = diagnostics::scan(&state.data_dir, &caps);
    let reconnect = diag.codex_reconnects.unwrap_or_default();
    let reconnect_active = codex_running && reconnect.active;
    let proxy_configured = proxy.is_some();
    let via_ok = proxy.is_some() && via.ok == Some(true);
    let direct_ok = direct.ok == Some(true);
    let checked_at = util::now_iso();

    let mut probe = NetworkProbeResult {
        checked_at: checked_at.clone(),
        target,
        dns,
        proxy: ProbeProxy {
            configured: proxy_configured,
            url: proxy.as_ref().map(|p| p.url.clone()),
            source: proxy.as_ref().map(|p| p.source.clone()),
            listening,
            owner: None,
        },
        via_proxy: via,
        direct,
        codex: ProbeCodex {
            running: codex_running,
            reconnect_count: reconnect.count,
            reconnect_active,
            last_reconnect_at: reconnect.last_at.clone(),
            last_reconnect_message: reconnect.last_message.clone(),
            last_connected_at: reconnect.last_connected_at.clone(),
        },

        ..Default::default()
    };
    classify(&mut probe);
    let entry = NetworkHistoryEntry {
        at: checked_at,
        route_latency_ms: if via_ok {
            probe.via_proxy.latency_ms
        } else if !proxy_configured && direct_ok {
            probe.direct.latency_ms
        } else {
            None
        },
        cause: probe.cause.clone(),
        severity: probe.severity.clone(),
        proxy_listening: listening,
        via_proxy_ok: via_ok,
        via_proxy_latency_ms: probe.via_proxy.latency_ms,
        direct_ok,
        codex_running,
        reconnect_count: reconnect.count,
        reconnect_active,
    };

    let summary = history::record(&state, entry);
    let user_env = network_user_env(&state);
    let (auto_restart_proxy, codex_global_proxy_env) = {
        let store = state.store.lock().unwrap();
        (
            store.settings.auto_restart_proxy,
            store.settings.codex_global_proxy_env,
        )
    };

    Ok(NetworkHealthSnapshot {
        probe,
        history: summary,
        user_env,
        proxy_control_enabled: true,
        auto_restart_proxy,
        codex_global_proxy_env,
        codex: Some(policy(caps)),
        realtime: diag.codex_realtime,
    })
}

fn policy(caps: CodexCapabilities) -> CodexCapabilityPolicy {
    let injection = if caps.env_proxy_required {
        "legacy".to_string()
    } else if caps.native_system_proxy {
        "native".to_string()
    } else {
        "off".to_string()
    };
    let injection_detail = if caps.env_proxy_required {
        "核心可原生读取系统代理，但 Electron durable WebSocket 仍需注入 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY；启动、切换与修复都会自动注入。"
    } else if caps.native_system_proxy {
        "新版 Codex 自行读取系统代理，无需注入代理环境变量。"
    } else {
        "当前未检测到可用的系统代理能力。"
    };

    CodexCapabilityPolicy {
        capabilities: caps,
        injection,
        injection_detail: Some(injection_detail.into()),
    }
}

fn classify(probe: &mut NetworkProbeResult) {
    let target = &probe.target;
    let host_label = probe
        .proxy
        .url
        .as_deref()
        .map(netutil::proxy_host_label)
        .unwrap_or_default();
    let route = if probe.proxy.configured {
        &probe.via_proxy
    } else {
        &probe.direct
    };
    let (cause, severity, title, detail, advice) =
        if route.status.is_some_and(|s| s >= 500 || s == 429) {
            (
                "upstream-busy",
                "warn",
                "上游服务暂不可用",
                format!("HTTP {} · 已连接到服务端", route.status.unwrap_or_default()),
                "稍后重试，暂不需要重启本机代理。",
            )
        } else if !probe.proxy.configured {
            if probe.direct.ok == Some(true) {
                (
                    "direct-ok",
                    "ok",
                    "直连可用",
                    format!(
                        "系统未配置 HTTP(S) 代理，Codex 后端 {} 可直连访问。",
                        target
                    ),
                    "无需处理。",
                )
            } else {
                (
                    "no-proxy",
                    "danger",
                    "未配置代理且直连不可用",
                    format!(
                        "系统没有可用的 HTTP(S) 代理，直连 {} 失败{}。",
                        target,
                        probe
                            .direct
                            .error
                            .as_deref()
                            .map(|e| format!("（{}）", e))
                            .unwrap_or_default()
                    ),
                    "请先启动 VPN/代理（如 FlClash），或检查本机网络。",
                )
            }
        } else if !probe.proxy.listening {
            (
                "proxy-down",
                "danger",
                "系统代理未启动",
                format!("系统代理 {} 当前没有进程监听。", host_label),
                "请在代理客户端中开启系统代理，或重新打开代理。",
            )
        } else if !probe.dns.ok {
            (
                "dns",
                "warn",
                "DNS 解析异常",
                format!(
                    "无法解析 {}{}。",
                    target,
                    probe
                        .dns
                        .error
                        .as_deref()
                        .map(|e| format!("（{}）", e))
                        .unwrap_or_default()
                ),
                "检查 DNS 设置后重新探测。",
            )
        } else if probe.via_proxy.ok != Some(true) {
            (
                "proxy-upstream",
                "danger",
                "代理可达但连不上 Codex 后端",
                format!(
                    "经代理 {} 访问 {} 失败{}。",
                    host_label,
                    target,
                    probe
                        .via_proxy
                        .error
                        .as_deref()
                        .map(|e| format!("（{}）", e))
                        .unwrap_or_default()
                ),
                "代理节点或分流规则可能异常，可切换节点后重试。",
            )
        } else if probe.codex.reconnect_active {
            (
                "codex-reconnect",
                "warn",
                "代理链路正常，但 Codex 仍在重连",
                format!(
                    "经代理访问 {} 正常，但 Codex 日志仍有未恢复的重连记录{}。",
                    target,
                    probe
                        .codex
                        .last_reconnect_message
                        .as_deref()
                        .map(|m| format!("（{}）", m))
                        .unwrap_or_default()
                ),
                "Codex 可能未带代理环境启动，可使用「修复并重启」重新应用系统代理。",
            )
        } else {
            (
                "healthy",
                "ok",
                "网络正常",
                format!(
                    "代理 {} 与 Codex 后端链路均可用{}。",
                    host_label,
                    if probe.codex.running {
                        "，Codex 连接稳定"
                    } else {
                        ""
                    }
                ),
                "无需处理。",
            )
        };

    probe.cause = cause.into();
    probe.severity = severity.into();
    probe.title = title.into();
    probe.detail = detail;
    probe.advice = advice.into();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnosis_prioritizes_the_first_broken_link() {
        fn check(probe: &mut NetworkProbeResult, cause: &str, severity: &str) {
            classify(probe);
            assert_eq!(probe.cause, cause);
            assert_eq!(probe.severity, severity);
            assert!(!probe.title.is_empty() && !probe.advice.is_empty());
        }
        let mut probe = NetworkProbeResult::default();
        check(&mut probe, "no-proxy", "danger");
        probe.direct.ok = Some(true);
        check(&mut probe, "direct-ok", "ok");
        probe.proxy.configured = true;
        check(&mut probe, "proxy-down", "danger");
        probe.proxy.listening = true;
        check(&mut probe, "dns", "warn");
        probe.dns.ok = true;
        check(&mut probe, "proxy-upstream", "danger");
        probe.via_proxy.ok = Some(true);
        probe.codex.running = true;
        probe.codex.reconnect_active = true;
        check(&mut probe, "codex-reconnect", "warn");
        probe.codex.reconnect_active = false;
        check(&mut probe, "healthy", "ok");
        for status in [429, 502, 503] {
            probe.via_proxy.status = Some(status);
            check(&mut probe, "upstream-busy", "warn");
        }
    }
}
