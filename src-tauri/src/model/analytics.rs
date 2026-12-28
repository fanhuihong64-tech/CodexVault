use super::CodexConfigProfile;
use serde::Deserialize;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionTotals {
    pub tokens: u64,
    pub input: u64,
    pub cached: u64,
    pub output: u64,
    pub reasoning: u64,
    pub cache_hit_rate: f64,
    pub sessions: u32,
    pub active_accounts: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionBucket {
    pub start: String,
    pub input: u64,
    pub cached: u64,
    pub output: u64,
    pub reasoning: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_used: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionAccount {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    pub tokens: u64,
    pub sessions: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_active_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_fetched_at: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionShare {
    pub key: String,
    pub label: String,
    pub tokens: u64,
    pub share: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionSession {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    pub tokens_used: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionQuotaSample {
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionBurn {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_per_hour: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_percent_per_hour: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes_to_exhaustion: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub projected_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sample_at: Option<String>,
    #[serde(default)]
    pub samples: Vec<FusionQuotaSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionSources {
    #[serde(default)]
    pub estimated_files: u32,
    #[serde(default)]
    pub last_hour_tokens: u64,
    pub threads_db: bool,
    pub rollout_files: u32,
    pub usage_events: u32,
    pub quota_snapshots: u32,
    pub truncated_files: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_rollout_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionCalibration {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_per_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_tokens_remaining: Option<f64>,
    pub samples: u32,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionInsight {
    pub key: String,
    /// info | warn | danger
    pub severity: String,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionOverview {
    pub range_hours: u32,
    pub generated_at: String,
    pub totals: FusionTotals,
    pub timeline: Vec<FusionBucket>,
    pub accounts: Vec<FusionAccount>,
    pub models: Vec<FusionShare>,
    pub projects: Vec<FusionShare>,
    pub sessions: Vec<FusionSession>,
    pub burn: FusionBurn,
    #[serde(default)]
    pub calibration: FusionCalibration,
    #[serde(default)]
    pub insights: Vec<FusionInsight>,
    pub config: CodexConfigProfile,
    pub sources: FusionSources,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionQuotaUpdate {
    pub account_id: String,
    pub account_name: String,
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_used: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionQuotaSync {
    pub checked_at: String,
    pub scanned: u32,
    pub snapshots: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sample_at: Option<String>,
    pub updated: Vec<FusionQuotaUpdate>,
}
