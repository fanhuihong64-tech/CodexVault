use super::AccountView;
use super::Settings;
use serde::Deserialize;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistorySummary {
    pub codex_home: String,
    pub session_files: u32,
    pub archived_files: u32,
    pub thread_database_present: bool,
    pub config_present: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultMeta {
    pub data_dir: String,
    pub platform: String,
    pub app_version: String,
    pub encryption_available: bool,
    pub codex_home: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history: Option<HistorySummary>,
    pub codex_paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskCheckpoint {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rollout_path: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub session_files: u32,
    #[serde(default)]
    pub archived_files: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContextSeal {
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResumePoint {
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub hold_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_seal: Option<ContextSeal>,
    pub id: String,
    pub created_at: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted_turn: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_account_name: Option<String>,
    pub to_account_id: String,
    pub to_account_name: String,
    pub task: TaskCheckpoint,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeDetection {
    pub checked_at: String,
    pub codex_home: String,
    pub auth_file_present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_auth_email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_auth_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_account_name: Option<String>,
    pub auth_matches_active: bool,
    pub token_usable: bool,
    pub refresh_token_present: bool,
    pub active_quota_status: String,
    pub history_state: String,
    pub session_files: u32,
    pub archived_files: u32,
    pub codex_process_running: bool,
    pub process_names: Vec<String>,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultSnapshot {
    #[serde(default)]
    pub revision: u64,
    pub accounts: Vec<AccountView>,
    pub settings: Settings,
    pub meta: VaultMeta,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime: Option<RuntimeDetection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_point: Option<ResumePoint>,
}
