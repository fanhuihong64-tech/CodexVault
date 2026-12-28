//! On-demand desktop integration. Only these fixed read operations can be
//! requested by the webview. No turns, logins, resets or configuration writes.
use crate::{capabilities, service::AppState, util};
use serde::Serialize;
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    checked_at: String,
    models: Vec<Model>,
    limits: Vec<Limit>,
    features: Vec<String>,
    profiles: Vec<String>,
    resets: Option<u64>,
    unavailable: Vec<String>,
}
#[derive(Serialize)]
struct Model {
    id: String,
    reasoning: Vec<String>,
    inputs: Vec<String>,
    default: bool,
}
#[derive(Serialize)]
struct Limit {
    name: String,
    windows: Vec<Window>,
}
#[derive(Serialize)]
struct Window {
    label: String,
    remaining: f64,
    reset: Option<String>,
}

fn limit(key: &str, row: &Value) -> Option<Limit> {
    let windows: Vec<_> = ["primary", "secondary"]
        .iter()
        .filter_map(|kind| {
            let win = &row[*kind];
            let used = win["usedPercent"].as_f64()?;
            let seconds = win["windowDurationMins"].as_f64().map(|m| m * 60.);
            Some(Window {
                label: crate::quota::window_label(seconds, kind),
                remaining: (100. - used).clamp(0., 100.),
                reset: util::parse_time_to_iso(win.get("resetsAt")),
            })
        })
        .collect();
    if windows.is_empty() {
        return None;
    }
    Some(Limit {
        name: row["limitName"]
            .as_str()
            .or_else(|| row["limitId"].as_str())
            .unwrap_or(key)
            .to_owned(),
        windows,
    })
}
fn extract(report: &mut Report, id: usize, v: &Value) {
    let list = || v["data"].as_array().into_iter().flatten().take(256);
    match id {
        1 => {
            report.models = list()
                .filter(|m| m["hidden"] != true)
                .filter_map(|m| {
                    Some(Model {
                        id: m["model"].as_str().or_else(|| m["id"].as_str())?.into(),
                        reasoning: m["supportedReasoningEfforts"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|r| r["reasoningEffort"].as_str().map(str::to_string))
                            .collect(),
                        inputs: m["inputModalities"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|i| i.as_str().map(str::to_string))
                            .collect(),
                        default: m["isDefault"] == true,
                    })
                })
                .collect()
        }
        2 => {
            report.resets = v
                .pointer("/rateLimitResetCredits/availableCount")
                .and_then(Value::as_u64);
            let mut limits = std::collections::BTreeMap::new();
            if let Some(main) = limit("codex", &v["rateLimits"]) {
                limits.insert(
                    v["rateLimits"]["limitId"]
                        .as_str()
                        .unwrap_or("codex")
                        .to_owned(),
                    main,
                );
            }
            if let Some(entries) = v["rateLimitsByLimitId"].as_object() {
                for (key, row) in entries.iter().take(64) {
                    if let Some(item) = limit(key, row) {
                        limits.insert(key.clone(), item);
                    }
                }
            }
            report.limits = limits.into_values().collect();
        }
        3 => {
            report.features = list()
                .filter(|r| r["enabled"] == true)
                .filter_map(|r| r["name"].as_str().map(str::to_owned))
                .collect()
        }
        4 => {
            report.profiles = list()
                .filter(|r| r["allowed"] == true)
                .filter_map(|r| r["id"].as_str().map(str::to_owned))
                .collect()
        }
        _ => {}
    }
}

async fn query(core: &Path) -> Result<Report, String> {
    let mut cmd = Command::new(core);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "无法启动 Codex App Server")?;
    let mut writer = child.stdin.take().ok_or("无法连接 Codex")?;
    let mut lines = BufReader::new(
        child
            .stdout
            .take()
            .ok_or("无法连接 Codex")?
            .take(12 * 1024 * 1024),
    )
    .lines();
    let init = json!({"id":0,"method":"initialize","params":{"clientInfo":{"name":"codexvault","title":"CodexVault","version":env!("CARGO_PKG_VERSION")}}});
    writer
        .write_all(format!("{init}\n").as_bytes())
        .await
        .map_err(|_| "无法初始化 Codex")?;
    let calls = [
        ("model/list", json!({"limit":100})),
        ("account/rateLimits/read", Value::Null),
        ("experimentalFeature/list", json!({"limit":200})),
        ("permissionProfile/list", json!({"limit":100})),
    ];
    let mut report = Report::default();
    let mut initialized = false;
    let mut ok = [false; 4];
    let mut done = [false; 4];
    let _ = timeout(Duration::from_secs(18), async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if msg.get("method").is_some() {
                continue;
            }
            let Some(id) = msg["id"].as_u64().and_then(|i| usize::try_from(i).ok()) else {
                continue;
            };
            if id == 0 && !initialized {
                if msg.get("result").is_none() {
                    break;
                }
                initialized = true;
                let mut requests = String::from("{\"method\":\"initialized\"}\n");
                for (i, (method, params)) in calls.iter().enumerate() {
                    let request = json!({"id":i+1,"method":method,"params":params});
                    requests.push_str(&format!("{request}\n"));
                }
                if writer.write_all(requests.as_bytes()).await.is_err() {
                    break;
                }
            } else if initialized && (1..=calls.len()).contains(&id) && !done[id - 1] {
                done[id - 1] = true;
                if let Some(data) = msg.get("result").filter(|v| v.is_object()) {
                    extract(&mut report, id, data);
                    ok[id - 1] = true;
                }
                if done.iter().all(|v| *v) {
                    break;
                }
            }
        }
    })
    .await;
    drop(writer);
    if timeout(Duration::from_millis(500), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    if !initialized {
        return Err("Codex 未能完成握手，请检查版本和本机配置。".into());
    }
    report.checked_at = util::now_iso();
    report.unavailable = calls
        .iter()
        .zip(ok)
        .filter(|(_, ok)| !*ok)
        .map(|((key, _), _)| key.to_string())
        .collect();
    Ok(report)
}

#[tauri::command]
pub async fn codex_live(state: tauri::State<'_, AppState>) -> Result<Report, String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _lock = LOCK.try_lock().map_err(|_| "正在查询 Codex")?;
    let _guard = state.maintenance.operation()?;
    let core = tauri::async_runtime::spawn_blocking(capabilities::installed_core)
        .await
        .ok()
        .flatten()
        .ok_or("未找到桌面内置 CLI")?;
    query(&core).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_limits_keep_secondary_pools_and_filter_identifiers() {
        let mut report = Report::default();
        extract(
            &mut report,
            2,
            &json!({"accountId":"secret","rateLimits":{"limitId":"codex","primary":{"usedPercent":50}},"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":100}},"review":{"secondary":{"windowDurationMins":10080,"usedPercent":12.5}}},"rateLimitResetCredits":{"availableCount":2}}),
        );
        assert_eq!(report.limits.len(), 2);
        assert_eq!(report.limits[0].windows[0].remaining, 0.);
        assert_eq!(report.limits[1].windows[0].remaining, 87.5);
        assert_eq!(report.resets, Some(2));
        assert!(!serde_json::to_string(&report).unwrap().contains("secret"));
    }
    #[tokio::test]
    #[ignore = "explicit desktop read-only integration check"]
    async fn desktop_handshake() {
        let r = query(&capabilities::installed_core().unwrap())
            .await
            .unwrap();
        println!(
            "models={} limits={} features={} permissions={} unavailable={:?}",
            r.models.len(),
            r.limits.len(),
            r.features.len(),
            r.profiles.len(),
            r.unavailable
        );
        assert!(!r.models.is_empty());
    }
}
