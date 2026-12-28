//! Vault state. Writes publish to memory only after the on-disk commit succeeds.

mod accounts;
mod credentials;
mod decode;
mod load;
mod patch;
mod selection;
mod settings;
mod spaces;
mod transaction;
mod view;

pub use patch::AccountPatch;
pub use view::account_needs_relogin;

use crate::model::{ResumePoint, Settings, StoredAccount};
use crate::util::atomic_write;
use std::path::Path;
use std::path::PathBuf;

pub struct VaultStore {
    pub data_dir: PathBuf,
    pub file_path: PathBuf,
    pub spaces_dir: PathBuf,
    pub accounts: Vec<StoredAccount>,
    pub settings: Settings,
    pub active_account_id: Option<String>,
    pub resume_point: Option<ResumePoint>,
    pub load_warning: Option<String>,
}

// Build the next v1 image without changing the live store or cloning all ciphertexts.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultFile<'a> {
    version: u8,
    accounts: Vec<&'a StoredAccount>,
    settings: &'a Settings,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_account_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resume_point: Option<&'a ResumePoint>,
}

#[derive(Default)]
pub struct VaultData {
    pub accounts: Vec<StoredAccount>,
    pub settings: Settings,
    pub active_account_id: Option<String>,
    pub resume_point: Option<ResumePoint>,
}
impl VaultStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
            file_path: data_dir.join("vault.json"),
            spaces_dir: data_dir.join("spaces"),
            accounts: Vec::new(),
            settings: Settings::default(),
            active_account_id: None,
            resume_point: None,
            load_warning: None,
        }
    }

    fn pending(&self) -> Result<VaultFile<'_>, String> {
        if let Some(warning) = &self.load_warning {
            return Err(warning.clone());
        }
        Ok(VaultFile {
            version: 1,
            accounts: self.accounts.iter().collect(),
            settings: &self.settings,
            active_account_id: self.active_account_id.as_deref(),
            resume_point: self.resume_point.as_ref(),
        })
    }

    fn persist(&self, vault: &VaultFile<'_>) -> Result<(), String> {
        let bytes =
            serde_json::to_vec_pretty(vault).map_err(|e| format!("序列化保险库失败：{}", e))?;
        atomic_write(&self.file_path, &bytes).map_err(|e| format!("写入保险库失败：{}", e))
    }
}

#[cfg(test)]
mod tests;
