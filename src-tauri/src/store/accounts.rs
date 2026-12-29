use super::{spaces::valid_space_id, AccountPatch, VaultStore};
use crate::model::StoredAccount;
use std::fs;

impl VaultStore {
    pub fn get_account(&self, id: &str) -> Option<StoredAccount> {
        self.accounts.iter().find(|a| a.id == id).cloned()
    }

    pub fn save_account(&mut self, account: StoredAccount) -> Result<StoredAccount, String> {
        if account.id.trim().is_empty() {
            return Err("账户 ID 无效。".into());
        }
        if account
            .secret_cipher
            .as_deref()
            .unwrap_or_default()
            .trim()
            .is_empty()
        {
            return Err("缺少加密凭证，无法保存账户。".into());
        }
        let index = self.accounts.iter().position(|a| a.id == account.id);
        self.commit_account(account, index)
    }

    pub fn update_account(
        &mut self,
        id: &str,
        patch: AccountPatch,
    ) -> Result<StoredAccount, String> {
        let idx = self
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
        let mut next = self.accounts[idx].clone();
        patch.apply(&mut next)?;
        self.commit_account(next, Some(idx))
    }

    pub fn remove_account(&mut self, id: &str) -> Result<bool, String> {
        let Some(index) = self.accounts.iter().position(|a| a.id == id) else {
            return Ok(false);
        };
        let mut vault = self.pending()?;
        vault.accounts.remove(index);
        let mut settings = self.settings.clone();
        settings.window_accounts.retain(|value| value != id);
        settings.start_five_hour &= !settings.window_accounts.is_empty();
        vault.settings = &settings;
        let clear_active = vault.active_account_id == Some(id);
        let clear_resume = vault
            .resume_point
            .is_some_and(|rp| rp.to_account_id == id || rp.from_account_id.as_deref() == Some(id));
        if clear_active {
            vault.active_account_id = None;
        }
        if clear_resume {
            vault.resume_point = None;
        }
        self.persist(&vault)?;
        self.settings = settings;
        let removed = self.accounts.remove(index);
        if clear_active {
            self.active_account_id = None;
        }
        if clear_resume {
            self.resume_point = None;
        }
        if valid_space_id(&removed.space_id) {
            let _ = fs::remove_dir_all(self.spaces_dir.join(removed.space_id));
        }
        Ok(true)
    }
}
