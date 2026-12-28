use super::QuotaSnapshot;
use super::ResetCreditsSnapshot;
use super::SubscriptionSnapshot;
use serde::Deserialize;
use serde::Serialize;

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
