use super::account_needs_relogin;
use super::VaultStore;
use crate::model::ResumePoint;

impl VaultStore {
    pub fn commit_switch(&mut self, id: &str, point: ResumePoint) -> Result<(), String> {
        let target = self
            .accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or("账户不存在或已被移除。")?;
        if point.to_account_id != id {
            return Err("续接点与目标账户不匹配。".into());
        }
        if target.auth_mode != "oauth" || account_needs_relogin(target) {
            return Err("目标账户当前无法切换。".into());
        }
        let mut vault = self.pending()?;
        vault.active_account_id = Some(id);
        vault.resume_point = Some(&point);
        self.persist(&vault)?;
        self.active_account_id = Some(id.to_owned());
        self.resume_point = Some(point);
        Ok(())
    }

    pub fn set_active_account_id(&mut self, id: Option<String>) -> Result<(), String> {
        if let Some(target) = &id {
            if !self.accounts.iter().any(|a| &a.id == target) {
                return Err("账户不存在或已被移除。".into());
            }
        }
        if self.active_account_id == id {
            return Ok(());
        }
        let mut vault = self.pending()?;
        vault.active_account_id = id.as_deref();
        self.persist(&vault)?;
        self.active_account_id = id;
        Ok(())
    }

    pub fn set_resume_point(&mut self, rp: Option<ResumePoint>) -> Result<(), String> {
        let mut vault = self.pending()?;
        vault.resume_point = rp.as_ref();
        self.persist(&vault)?;
        self.resume_point = rp;
        Ok(())
    }
}
