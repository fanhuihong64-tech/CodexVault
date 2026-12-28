use super::SecretPayload;
use super::StoredAccount;
use super::VaultSnapshot;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;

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
