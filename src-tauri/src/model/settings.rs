use serde::Deserialize;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unattended: Option<Unattended>,
    #[serde(default = "default_refresh")]
    pub refresh_interval_min: u32,
    #[serde(default)]
    pub start_five_hour: bool,
    #[serde(default)]
    pub window_accounts: Vec<String>,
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
    #[serde(default)]
    pub reopen_thread_after_switch: bool,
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
            unattended: None,
            refresh_interval_min: 5,
            start_five_hour: false,
            window_accounts: Vec::new(),
            launch_at_login: false,
            close_to_tray: true,
            low_quota_notify: true,
            low_quota_threshold: 20.0,
            auto_switch_on_low_quota: false,
            reopen_thread_after_switch: false,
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Unattended {
    pub project: String,
    pub accounts: Vec<String>,
    #[serde(default)]
    pub since: i64,
}

impl Settings {
    pub(crate) fn watches(&self, id: &str) -> bool {
        self.start_five_hour && self.window_accounts.iter().any(|v| v == id)
    }
}
