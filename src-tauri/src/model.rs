use serde::{Deserialize, Serialize};
use serde_json::Value;

pub type ApiResult<T> = Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoginSecret {
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub password: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_digits: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_period: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SecretPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login: Option<LoginSecret>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub kind: String,
    pub label: String,
    pub used_percent: f64,
    pub remaining_percent: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_seconds: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_reached: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AdditionalLimit {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub windows: Vec<QuotaWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_reached: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodeReviewQuota {
    #[serde(default)]
    pub windows: Vec<QuotaWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_reached: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CreditsInfo {
    pub has_credits: bool,
    pub unlimited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub balance: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary: Option<QuotaWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary: Option<QuotaWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_review: Option<CodeReviewQuota>,
    #[serde(default)]
    pub additional: Vec<AdditionalLimit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credits: Option<CreditsInfo>,
    #[serde(default)]
    pub limit_reached: bool,
    #[serde(default)]
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResetCredit {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub granted_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResetCreditsSnapshot {
    #[serde(default)]
    pub available_count: u32,
    #[serde(default)]
    pub credits: Vec<ResetCredit>,
    #[serde(default)]
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionSnapshot {
    #[serde(default)]
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renews_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancels_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_start_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub billing_period: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub will_renew: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_active_subscription: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_delinquent: Option<bool>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub checked_at: String,
}

/// The on-disk account record, compatible with CodexVault v1 `vault.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub id: String,
    #[serde(default)]
    pub space_id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub note: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default = "default_auth_mode")]
    pub auth_mode: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub token_hint: String,
    #[serde(default)]
    pub has_refresh_token: bool,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_expires_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_refreshed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota: Option<QuotaSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscription: Option<SubscriptionSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<ResetCreditsSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_enabled: Option<bool>,
    /// Never serialized to vault.json or space metadata; written only to spaces/<id>/credential.enc.
    #[serde(skip)]
    pub secret_cipher: Option<String>,
}

fn default_source() -> String {
    "manual".into()
}
fn default_auth_mode() -> String {
    "oauth".into()
}
fn default_status() -> String {
    "idle".into()
}

impl Default for StoredAccount {
    fn default() -> Self {
        Self {
            id: String::new(),
            space_id: String::new(),
            label: String::new(),
            note: String::new(),
            source: "manual".into(),
            auth_mode: "oauth".into(),
            created_at: String::new(),
            updated_at: String::new(),
            token_hint: "••••".into(),
            has_refresh_token: false,
            status: "idle".into(),
            source_path: None,
            email: None,
            name: None,
            account_id: None,
            plan_type: None,
            user_id: None,
            token_expires_at: None,
            last_refreshed_at: None,
            status_code: None,
            status_message: None,
            last_synced_at: None,
            quota: None,
            subscription: None,
            reset_credits: None,
            login_enabled: None,
            totp_enabled: None,
            secret_cipher: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_refresh")]
    pub refresh_interval_min: u32,
    #[serde(default)]
    pub launch_at_login: bool,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_true")]
    pub low_quota_notify: bool,
    #[serde(default = "default_low_quota")]
    pub low_quota_threshold: f64,
    #[serde(default)]
    pub auto_switch_on_low_quota: bool,
    #[serde(default = "default_auto_switch")]
    pub auto_switch_threshold: f64,
    #[serde(default = "default_live_refresh")]
    pub live_refresh_secs: u32,
    #[serde(default = "default_true")]
    pub auto_renew_tokens: bool,
    #[serde(default = "default_true")]
    pub auto_check_subscription: bool,
    #[serde(default = "default_true")]
    pub auto_repair_codex_network: bool,
    #[serde(default = "default_true")]
    pub auto_restart_proxy: bool,
    #[serde(default = "default_true")]
    pub codex_global_proxy_env: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
}

fn default_refresh() -> u32 {
    5
}
fn default_true() -> bool {
    true
}
fn default_low_quota() -> f64 {
    20.0
}
fn default_auto_switch() -> f64 {
    15.0
}
fn default_live_refresh() -> u32 {
    60
}
fn default_theme() -> String {
    "light".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            refresh_interval_min: 5,
            launch_at_login: false,
            close_to_tray: true,
            low_quota_notify: true,
            low_quota_threshold: 20.0,
            auto_switch_on_low_quota: false,
            auto_switch_threshold: 15.0,
            live_refresh_secs: 60,
            auto_renew_tokens: true,
            auto_check_subscription: true,
            auto_repair_codex_network: true,
            auto_restart_proxy: true,
            codex_global_proxy_env: true,
            theme: "light".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub label: String,
    pub note: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    pub auth_mode: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    pub token_hint: String,
    pub space_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_expires_at: Option<String>,
    pub has_refresh_token: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_refreshed_at: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota: Option<QuotaSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscription: Option<SubscriptionSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<ResetCreditsSnapshot>,
    pub low_quota: bool,
    pub stale: bool,
    pub needs_relogin: bool,
    pub has_login_secret: bool,
    pub totp_enabled: bool,
}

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
pub struct ResumePoint {
    pub id: String,
    pub created_at: String,
    pub status: String,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchStage {
    pub key: String,
    pub label: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchCheck {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProgressEvent {
    pub account_id: String,
    pub account_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_account_name: Option<String>,
    pub reason: String,
    pub stage: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub stages: Vec<SwitchStage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchHistoryResult {
    #[serde(flatten)]
    pub summary: HistorySummary,
    pub preserved_count: u32,
    pub history_unchanged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProcessControl {
    pub was_running: bool,
    pub closed: u32,
    pub close_failed: u32,
    pub relaunched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launched_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchResult {
    pub snapshot: VaultSnapshot,
    pub account_id: String,
    pub switched_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_error: Option<String>,
    pub backup: String,
    pub history: SwitchHistoryResult,
    pub stages: Vec<SwitchStage>,
    pub checks: Vec<SwitchCheck>,
    pub runtime: RuntimeDetection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_point: Option<ResumePoint>,
    pub reason: String,
    pub target_quota: String,
    pub process_control: SwitchProcessControl,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AutoSwitchOutcome {
    pub switched: bool,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorAccountStatus {
    pub id: String,
    pub name: String,
    pub live: bool,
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
pub struct QuotaHistoryPoint {
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QuotaHistory {
    pub account_id: String,
    pub points: Vec<QuotaHistoryPoint>,
    pub fetched_at: String,
}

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
pub struct CodexConfigProfile {
    pub present: bool,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval_policy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_verbosity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub originator: Option<String>,
    #[serde(default)]
    pub mcp_servers: Vec<String>,
    pub plugin_count: u32,
    pub marketplace_count: u32,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FusionSources {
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
pub struct AppNotification {
    /// info | success | warn | error
    pub tone: String,
    pub title: String,
    pub detail: String,
    pub at: String,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorStatus {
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
pub struct ResumeActionResult {
    pub snapshot: VaultSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexAppControlResult {
    pub action: String,
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub already_running: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub was_running: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launched: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub message: String,
    pub snapshot: VaultSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexNetworkRepairResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_source: Option<String>,
    pub was_running: bool,
    pub launched: bool,
    pub env_applied: bool,
    pub message: String,
    pub snapshot: VaultSnapshot,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AddResult {
    pub account_id: String,
    pub snapshot: VaultSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_error: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TotpCodeResult {
    pub code: String,
    pub remaining_seconds: u64,
    pub period: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalCandidate {
    pub id: String,
    pub path: String,
    pub origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    pub auth_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_expires_at: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanPathInfo {
    pub path: String,
    pub origin: String,
    pub exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub candidates: Vec<LocalCandidate>,
    pub paths: Vec<ScanPathInfo>,
    pub scanned_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AddCredentialInput {
    AuthJson {
        #[serde(default)]
        raw: String,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        note: Option<String>,
    },
    Fields {
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        note: Option<String>,
        #[serde(default)]
        access_token: String,
        #[serde(default)]
        refresh_token: Option<String>,
        #[serde(default)]
        id_token: Option<String>,
        #[serde(default)]
        account_id: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAccountSummary {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub auth_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_login: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_totp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_refresh_token: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupImportResult {
    pub snapshot: VaultSnapshot,
    pub imported_count: u32,
    pub updated_count: u32,
    pub added_accounts: Vec<RestoreAccountSummary>,
    pub updated_accounts: Vec<RestoreAccountSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportResult {
    pub file_name: String,
    pub count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupSnapshotInfo {
    pub name: String,
    pub path: String,
    pub created_at: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupPassphraseStatus {
    pub has_passphrase: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEntry {
    pub at: String,
    pub scope: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexErrorEntry {
    pub at: String,
    pub level: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cause: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occurrences: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub samples: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexReconnectSummary {
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_connected_at: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexRealtimeSummary {
    pub available: bool,
    pub voice_failures: u32,
    pub stream_failures: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexLogSource {
    pub key: String,
    pub label: String,
    pub path: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexLogSourcesInfo {
    pub sqlite: bool,
    pub text: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexFlavorInfo {
    pub flavor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexCliInfo {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexEnvironmentInfo {
    pub codex_home: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub desktop: Option<CodexFlavorInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli: Option<CodexCliInfo>,
    pub log_sources: CodexLogSourcesInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSummary {
    pub checked_at: String,
    pub codex_log_available: bool,
    pub codex_error_count: usize,
    pub codex_errors: Vec<CodexErrorEntry>,
    pub app_errors: Vec<DiagnosticEntry>,
    pub log_file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_cleared_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_reconnects: Option<CodexReconnectSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_noise_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_environment: Option<CodexEnvironmentInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_sources: Option<Vec<CodexLogSource>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_realtime: Option<CodexRealtimeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexCapabilities {
    pub detected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub core_path: Option<String>,
    pub native_system_proxy: bool,
    pub env_proxy_required: bool,
    pub websocket_transport: bool,
    pub realtime_voice: bool,
    pub auth_mode_field: bool,
    pub source: String,
    pub checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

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
pub struct CodexCapabilityPolicy {
    pub capabilities: CodexCapabilities,
    pub injection: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub injection_detail: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub file_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SpaceMeta {
    pub space_id: String,
    pub account_id: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub label: String,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
    pub isolation: SpaceIsolation,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SpaceIsolation {
    pub credential: String,
    pub cache: String,
    pub history: String,
}

// Extra non-API helper payloads
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupAccount {
    #[serde(flatten)]
    pub account: StoredAccount,
    #[serde(default)]
    pub secret: SecretPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupPayload {
    pub version: u32,
    pub exported_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Value>,
    pub accounts: Vec<BackupAccount>,
}
