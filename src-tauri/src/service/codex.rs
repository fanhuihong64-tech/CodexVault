use super::{child_env_for_proxy, environment::user_env_state_path, get_snapshot_inner, AppState};
use crate::capabilities;
use crate::model::CodexAppControlResult;
use crate::model::CodexCapabilities;
use crate::model::CodexNetworkRepairResult;
use crate::netutil;
use crate::process;

#[tauri::command]
pub async fn open_codex(
    state: tauri::State<'_, AppState>,
) -> Result<CodexAppControlResult, String> {
    let _operation = state.maintenance.begin_switch()?;
    let detection = process::detect_codex_processes();
    let snapshot = get_snapshot_inner(&state);
    if detection.running {
        return Ok(CodexAppControlResult {
            action: "open".into(),
            changed: false,
            already_running: Some(true),
            launched: Some(true),
            message: "Codex 已在运行".into(),
            snapshot,
            ..Default::default()
        });
    }
    let proxy = netutil::detect_system_proxy();
    let (env, applied) = child_env_for_proxy(proxy.as_ref());
    let launch = process::launch_codex_app(None, if applied { Some(&env) } else { None });
    if !launch.launched {
        return Err(launch.error.unwrap_or_else(|| "未能打开 Codex。".into()));
    }
    Ok(CodexAppControlResult {
        action: "open".into(),
        changed: true,
        was_running: Some(false),
        launched: Some(true),
        path: launch.path,
        message: if applied {
            "已通过系统代理打开 Codex".into()
        } else {
            "已打开 Codex".into()
        },
        snapshot: get_snapshot_inner(&state),
        ..Default::default()
    })
}

#[tauri::command]
pub fn close_codex(state: tauri::State<'_, AppState>) -> Result<CodexAppControlResult, String> {
    let _operation = state.maintenance.begin_switch()?;
    let detection = process::detect_codex_processes();
    let snapshot = get_snapshot_inner(&state);
    if !detection.running {
        return Ok(CodexAppControlResult {
            action: "close".into(),
            changed: false,
            was_running: Some(false),
            message: "Codex 未在运行".into(),
            snapshot,
            ..Default::default()
        });
    }
    let result = process::close_codex_processes(&detection.processes);
    let after = process::detect_codex_processes();
    Ok(CodexAppControlResult {
        action: "close".into(),
        changed: result.closed > 0,
        was_running: Some(true),
        closed: Some(result.closed),
        failed: Some(if after.running {
            result.failed.max(1)
        } else {
            0
        }),
        message: if after.running {
            "Codex 未能完全关闭".into()
        } else {
            "已关闭 Codex".into()
        },
        snapshot: get_snapshot_inner(&state),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn repair_codex_network(
    state: tauri::State<'_, AppState>,
) -> Result<CodexNetworkRepairResult, String> {
    let _operation = state.maintenance.begin_switch()?;
    repair_codex_network_inner(&state)
}

/// Restarts Codex with the system proxy environment. Shared by the manual
/// command and the automatic network guard.
pub(crate) fn repair_codex_network_inner(
    state: &AppState,
) -> Result<CodexNetworkRepairResult, String> {
    let proxy = netutil::detect_system_proxy()
        .ok_or_else(|| "未检测到可用的系统 HTTP 代理。请先启动 VPN/代理后重试。".to_string())?;
    let (env, applied) = child_env_for_proxy(Some(&proxy));
    let detection = process::detect_codex_processes();
    let was_running = detection.running;
    let mut preferred = None;
    if was_running {
        let closed = process::close_codex_processes(&detection.processes);
        if process::detect_codex_processes().running {
            return Err("Codex 正在运行且无法关闭，请手动退出 Codex 后重试。".into());
        }
        preferred = closed.paths.first().cloned();
    }
    let launch = process::launch_codex_app(
        preferred.as_deref(),
        if applied { Some(&env) } else { None },
    );
    if !launch.launched {
        return Err(launch.error.unwrap_or_else(|| "未能启动 Codex。".into()));
    }
    let enabled = state.store.lock().unwrap().settings.codex_global_proxy_env;
    if enabled {
        let _ =
            netutil::apply_user_proxy_env(&proxy.url, &user_env_state_path(state), &proxy.bypass);
    }
    let action = if was_running { "重启" } else { "打开" };
    let ok_host = netutil::proxy_host_label(&proxy.url);
    let message = if launch.env_applied.unwrap_or(false) || applied {
        format!(
            "已应用系统代理 {} 并{} Codex（durable WebSocket 已注入环境变量）",
            ok_host, action
        )
    } else {
        format!(
            "已{} Codex，但未能注入代理环境变量；durable WebSocket 仍会直连",
            action
        )
    };
    Ok(CodexNetworkRepairResult {
        proxy_url: Some(proxy.url),
        proxy_source: Some(proxy.source),
        was_running,
        launched: true,
        env_applied: launch.env_applied.unwrap_or(false) || applied,
        message,
        snapshot: get_snapshot_inner(state),
    })
}

#[tauri::command]
pub async fn codex_capabilities(
    state: tauri::State<'_, AppState>,
) -> Result<CodexCapabilities, String> {
    let caps = state.capabilities.lock().unwrap().clone();
    if caps.source == "pending" {
        refresh_capabilities(state).await
    } else {
        Ok(caps)
    }
}

#[tauri::command]
pub async fn refresh_capabilities(
    state: tauri::State<'_, AppState>,
) -> Result<CodexCapabilities, String> {
    let caps = tauri::async_runtime::spawn_blocking(capabilities::detect_codex_capabilities)
        .await
        .map_err(|_| "检测 Codex 失败".to_string())?;
    *state.capabilities.lock().unwrap() = caps.clone();
    Ok(caps)
}
