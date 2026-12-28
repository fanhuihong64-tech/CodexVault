use super::VaultStore;
use crate::credential::decrypt_secret_payload;
use crate::dpapi;
use crate::model::SecretPayload;
use crate::model::StoredAccount;

impl VaultStore {
    pub fn encrypt_text(&self, plain: &str) -> Result<String, String> {
        if !dpapi::encryption_available(&self.data_dir) {
            return Err("系统安全存储当前不可用，CodexVault 不会以明文保存凭证。".into());
        }
        dpapi::encrypt_text(&self.data_dir, plain).map_err(|_| "凭证加密失败。".to_string())
    }

    pub fn encrypt_secret(&self, payload: &SecretPayload) -> Result<String, String> {
        let text = serde_json::to_string(payload).map_err(|_| "凭证加密失败。".to_string())?;
        self.encrypt_text(&text)
    }

    pub fn decrypt_secret(&self, account: &StoredAccount) -> Result<SecretPayload, String> {
        decrypt_secret_payload(account.secret_cipher.as_deref(), &self.data_dir)
    }
}
