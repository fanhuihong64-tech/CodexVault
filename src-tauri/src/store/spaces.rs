use super::VaultStore;
use crate::model::StoredAccount;
use crate::util::random_suffix;
use serde_json::json;
use std::collections::HashSet;
use std::path::PathBuf;

pub(super) fn valid_space_id(id: &str) -> bool {
    !id.is_empty() && id == id.trim() && !id.ends_with('.') && !id.contains(['/', '\\', ':', '\0'])
}

impl VaultStore {
    pub(super) fn new_space_id(&self, used: &HashSet<String>) -> Result<String, String> {
        for attempt in 0..32 {
            let len = if attempt < 20 { 4 } else { 8 };
            let candidate = format!("SP-{}", random_suffix(len).to_uppercase());
            if !used.contains(&candidate)
                && !self
                    .spaces_dir
                    .join(&candidate)
                    .try_exists()
                    .map_err(|e| e.to_string())?
            {
                return Ok(candidate);
            }
        }
        Err("无法分配独立账户空间。".into())
    }

    pub(super) fn credential_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("credential.enc")
    }

    pub(super) fn space_meta_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("space.json")
    }

    pub(super) fn space_meta(account: &StoredAccount) -> Result<Vec<u8>, String> {
        let meta = json!({
            "spaceId": account.space_id,
            "accountId": account.account_id,
            "email": account.email,
            "name": account.name,
            "label": account.label,
            "source": account.source,
            "createdAt": account.created_at,
            "updatedAt": account.updated_at,
            "isolation": {
                "credential": "encrypted-per-space",
                "cache": "per-account",
                "history": "shared"
            }
        });
        let mut bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        Ok(bytes)
    }
}
