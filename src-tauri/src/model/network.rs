use super::CodexCapabilityPolicy;
use super::CodexRealtimeSummary;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProxyOwner {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_line: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeCheck {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeProxy {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    pub listening: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<NetworkProxyOwner>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeDns {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub addresses: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeCodex {
    pub running: bool,
    pub reconnect_count: u32,
    pub reconnect_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_reconnect_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_reconnect_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_connected_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProbeResult {
    pub checked_at: String,
    pub cause: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub advice: String,
    pub target: String,
    pub proxy: ProbeProxy,
    pub dns: ProbeDns,
    pub via_proxy: ProbeCheck,
    pub direct: ProbeCheck,
    pub codex: ProbeCodex,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkHistoryEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_latency_ms: Option<u64>,
    pub at: String,
    pub cause: String,
    pub severity: String,
    pub proxy_listening: bool,
    pub via_proxy_ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via_proxy_latency_ms: Option<u64>,
    pub direct_ok: bool,
    pub codex_running: bool,
    pub reconnect_count: u32,
    pub reconnect_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkHistoryBucket {
    pub start: String,
    pub ok: u32,
    pub warn: u32,
    pub danger: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkHistorySummary {
    #[serde(default)]
    pub latency_p50_ms: Option<u64>,
    #[serde(default)]
    pub latency_p95_ms: Option<u64>,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default)]
    pub latency_samples: u32,
    pub window_minutes: u32,
    pub total: u32,
    pub ok_rate: f64,
    pub by_cause: serde_json::Map<String, Value>,
    pub buckets: Vec<NetworkHistoryBucket>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest: Option<NetworkHistoryEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub state: String,
    pub latency_ms: Option<u64>,
    pub checked_at: String,
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub consecutive_failures: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy: Option<NetworkProxyStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProxyStatus {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub reachable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkUserEnvState {
    pub supported: bool,
    pub applied: bool,
    pub values: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkHealthSnapshot {
    pub probe: NetworkProbeResult,
    pub history: NetworkHistorySummary,
    pub user_env: NetworkUserEnvState,
    pub proxy_control_enabled: bool,
    pub auto_restart_proxy: bool,
    pub codex_global_proxy_env: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex: Option<CodexCapabilityPolicy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub realtime: Option<CodexRealtimeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkCleanupStep {
    pub key: String,
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkCleanupResult {
    pub ok: bool,
    pub message: String,
    pub steps: Vec<NetworkCleanupStep>,
    pub snapshot: NetworkHealthSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRestartProxyResult {
    pub ok: bool,
    pub message: String,
    pub snapshot: NetworkHealthSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexNetworkGuardEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probe: Option<NetworkProbeResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LegacyCleanupStep {
    pub key: String,
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LegacyCleanupResult {
    pub ok: bool,
    pub message: String,
    pub steps: Vec<LegacyCleanupStep>,
}
