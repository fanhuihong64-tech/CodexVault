use super::{decode::normalize_vault, VaultData, VaultStore};
use crate::{
    model::StoredAccount,
    util::{atomic_write, random_suffix},
};
use serde_json::Value;
use std::{collections::HashSet, fs, io::ErrorKind};

impl VaultStore {
    pub fn load(&mut self) {
        // Do not publish a partial load, or let a later background save replace
        // the original file with defaults. Only a successful reload unlocks it.
        match self.read_vault() {
            Ok(data) => {
                self.accounts = data.accounts;
                self.settings = data.settings;
                self.active_account_id = data.active_account_id;
                self.resume_point = data.resume_point;
                self.load_warning = None;
                // No worker survives a restart. Even if saving fails, keep the
                // in-memory point non-replayable and the durable claim intact.
                if let Some(point) = self.resume_point.as_mut().filter(|p| p.status == "executing") {
                    point.status = "uncertain".into();
                    point.interrupted_turn = None;
                    let recovered = point.clone();
                    let _ = self.set_resume_point(Some(recovered));
                }
            }
            Err(e) => {
                self.load_warning = Some(format!("{} 保险库已设为只读，请修复后重新加载。", e))
            }
        }
    }

    fn read_vault(&self) -> Result<VaultData, String> {
        let bytes = match fs::read(&self.file_path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(VaultData::default()),
            Err(e) => return Err(format!("读取保险库失败：{}", e)),
        };
        let mut data = serde_json::from_slice::<Value>(&bytes)
            .map_err(|e| e.to_string())
            .and_then(|v| normalize_vault(&v))
            .map_err(|_| {
                let backup = self.file_path.with_file_name(format!(
                    "vault.json.corrupt-{}-{}.bak",
                    crate::util::now_ms(),
                    random_suffix(8)
                ));
                match atomic_write(&backup, &bytes) {
                    Ok(()) => format!(
                        "本机数据文件损坏或格式不受支持，已备份为 {}。",
                        backup.display()
                    ),
                    Err(_) => "本机数据文件损坏或格式不受支持，且备份失败。".into(),
                }
            })?;
        self.rehydrate_spaces(&mut data.accounts)
            .map_err(|e| format!("加载账户空间失败：{}", e))?;
        Ok(data)
    }

    fn rehydrate_spaces(&self, accounts: &mut [StoredAccount]) -> Result<(), String> {
        let mut used: HashSet<_> = accounts
            .iter()
            .map(|a| a.space_id.to_ascii_uppercase())
            .collect();
        for account in accounts {
            if account.space_id.is_empty() {
                account.space_id = self.new_space_id(&used)?;
                used.insert(account.space_id.clone());
            }
            let path = self.credential_path(&account.space_id);
            let cipher = match fs::read_to_string(&path) {
                Ok(text) => text.trim().to_owned(),
                Err(e) if e.kind() == ErrorKind::NotFound => String::new(),
                Err(e) => return Err(e.to_string()),
            };
            if let Some(legacy) = account
                .secret_cipher
                .as_deref()
                .filter(|_| cipher.is_empty())
            {
                // The next v1 save omits inline ciphertext. It is only safe to
                // enable writes after its per-space copy is durable.
                atomic_write(&path, legacy.as_bytes()).map_err(|e| e.to_string())?;
            } else {
                account.secret_cipher = Some(cipher);
            }
            let meta = self.space_meta_path(&account.space_id);
            if !meta.try_exists().map_err(|e| e.to_string())? {
                atomic_write(&meta, &Self::space_meta(account)?).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
}
