use super::AutoSwitchOutcome;
use super::VaultSnapshot;
use serde::Deserialize;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorAccountStatus {
    pub id: String,
    pub name: String,
    pub live: bool,
    #[serde(default)]
    pub window_status: Option<String>,
    pub window_phase: Option<String>,
    pub queue_position: Option<usize>,
    pub in_flight: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_attempt_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_refresh_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppNotification {
    /// info | success | warn | error
    pub tone: String,
    pub title: String,
    pub detail: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorStatus {
    #[serde(default)]
    pub quota_clock: Option<crate::quota_clock::Calibration>,
    pub enabled: bool,
    pub running: bool,
    pub codex_running: bool,
    pub active_account_id: Option<String>,
    pub live_interval_secs: u32,
    pub interval_secs: u32,
    pub tick_count: u64,
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_tick_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_refresh_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_refresh_duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_durations_ms: Vec<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default)]
    pub accounts: Vec<MonitorAccountStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RefreshResult {
    pub snapshot: VaultSnapshot,
    pub ok_count: u32,
    pub failed_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_switch: Option<AutoSwitchOutcome>,
}
