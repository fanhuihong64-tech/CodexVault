use super::{spaces::valid_space_id, VaultStore};
use crate::model::StoredAccount;
use crate::util::atomic_write;
use crate::util::now_iso;
use std::fs;
use std::io;
use std::io::ErrorKind;
use std::path::PathBuf;

// Keep the previous file in the same directory until vault.json commits. A
// rollback then needs just a rename, even if a write failed for lack of space.
struct SpaceBackup {
    path: PathBuf,
    previous: Option<PathBuf>,
}

impl SpaceBackup {
    fn replace(path: PathBuf, data: &[u8]) -> io::Result<Self> {
        let previous = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                let backup =
                    path.with_file_name(format!(".{}.{}.bak", name, crate::util::new_uuid()));
                if fs::hard_link(&path, &backup).is_err() {
                    // Some volumes do not support hard links.
                    atomic_write(&backup, &fs::read(&path)?)?;
                }
                Some(backup)
            }
            Ok(_) => {
                return Err(io::Error::new(
                    ErrorKind::InvalidInput,
                    "账户空间文件无效。",
                ))
            }
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let saved = Self { path, previous };
        if let Err(e) = atomic_write(&saved.path, data) {
            saved.discard();
            return Err(e);
        }
        Ok(saved)
    }

    fn discard(self) {
        if let Some(previous) = self.previous {
            let _ = fs::remove_file(previous);
        }
    }

    fn restore(self) -> io::Result<()> {
        match self.previous {
            Some(previous) => fs::rename(previous, self.path),
            None => fs::remove_file(self.path),
        }
    }
}

impl VaultStore {
    pub(super) fn commit_account(
        &mut self,
        mut next: StoredAccount,
        index: Option<usize>,
    ) -> Result<StoredAccount, String> {
        let mut vault = self.pending()?;
        let old = index.map(|i| &self.accounts[i]);
        if let Some(old) = old {
            if !next.space_id.is_empty() && next.space_id != old.space_id {
                return Err("账户空间不匹配。".into());
            }
            next.space_id.clone_from(&old.space_id);
        }
        if next.space_id.is_empty() {
            let used = self
                .accounts
                .iter()
                .map(|a| a.space_id.to_ascii_uppercase())
                .collect();
            next.space_id = self.new_space_id(&used)?;
        }
        if !valid_space_id(&next.space_id)
            || self
                .accounts
                .iter()
                .any(|a| a.id != next.id && a.space_id.eq_ignore_ascii_case(&next.space_id))
        {
            return Err("账户空间无效或已被占用。".into());
        }
        next.updated_at = now_iso();
        if let Some(i) = index {
            vault.accounts[i] = &next;
        } else {
            vault.accounts.push(&next);
        }

        let space = self.spaces_dir.join(&next.space_id);
        let credential = self.credential_path(&next.space_id);
        let meta = Self::space_meta(&next)?;
        let cipher = next.secret_cipher.as_deref().unwrap_or_default();
        let write_cipher = !cipher.is_empty()
            && (old.and_then(|a| a.secret_cipher.as_deref()) != Some(cipher)
                || !credential.try_exists().map_err(|e| e.to_string())?);
        if index.is_none() {
            // Never reuse an orphaned directory or overwrite its credential.
            fs::create_dir_all(&self.spaces_dir).map_err(|e| e.to_string())?;
            fs::create_dir(&space).map_err(|e| format!("创建账户空间失败：{}", e))?;
        }
        let mut backups = Vec::new();
        let result = (|| {
            let path = self.space_meta_path(&next.space_id);
            backups.push(
                SpaceBackup::replace(path, &meta)
                    .map_err(|e| format!("写入账户信息失败：{}", e))?,
            );
            if write_cipher {
                backups.push(
                    SpaceBackup::replace(credential, cipher.as_bytes())
                        .map_err(|e| format!("写入加密凭证失败：{}", e))?,
                );
            }
            self.persist(&vault)
        })();
        if let Err(e) = result {
            for backup in backups.into_iter().rev() {
                if let Err(err) = backup.restore() {
                    self.load_warning = Some(format!(
                        "恢复账户空间失败：{}。保险库已设为只读，请检查备份。",
                        err
                    ));
                }
            }
            if index.is_none() {
                let _ = fs::remove_dir(space);
            }
            return Err(self.load_warning.clone().unwrap_or(e));
        }
        for backup in backups {
            backup.discard();
        }
        if let Some(i) = index {
            self.accounts[i] = next.clone();
        } else {
            self.accounts.push(next.clone());
        }
        Ok(next)
    }
}
