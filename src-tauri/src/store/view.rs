use super::VaultStore;
use crate::model::AccountView;
use crate::model::StoredAccount;

pub fn account_needs_relogin(account: &StoredAccount) -> bool {
    if account.auth_mode != "oauth" {
        return false;
    }
    account.status == "reauth"
        || (account.status == "error" && account.status_code.as_deref() == Some("auth"))
}

impl VaultStore {
    pub fn to_view(&self, account: &StoredAccount) -> AccountView {
        let threshold = self.settings.low_quota_threshold;
        let low = account.auth_mode == "oauth"
            && crate::util::is_low_quota(account.quota.as_ref(), threshold);
        let stale = (account.status == "reauth" || account.status == "error")
            && (account.quota.is_some() || account.subscription.is_some());
        let needs_relogin = account_needs_relogin(account);
        AccountView {
            id: account.id.clone(),
            label: account.label.clone(),
            note: account.note.clone(),
            source: account.source.clone(),
            source_path: account.source_path.clone(),
            auth_mode: account.auth_mode.clone(),
            created_at: account.created_at.clone(),
            updated_at: account.updated_at.clone(),
            email: account.email.clone(),
            name: account.name.clone(),
            account_id: account.account_id.clone(),
            plan_type: account.plan_type.clone(),
            token_hint: account.token_hint.clone(),
            space_id: if account.space_id.is_empty() {
                "SP-UNSET".into()
            } else {
                account.space_id.clone()
            },
            token_expires_at: account.token_expires_at.clone(),
            has_refresh_token: account.has_refresh_token,
            last_refreshed_at: account.last_refreshed_at.clone(),
            status: account.status.clone(),
            status_code: account.status_code.clone(),
            status_message: account.status_message.clone(),
            last_synced_at: account.last_synced_at.clone(),
            quota: account.quota.clone(),
            subscription: account.subscription.clone(),
            reset_credits: account.reset_credits.clone(),
            low_quota: low,
            stale,
            needs_relogin,
            has_login_secret: account.login_enabled == Some(true),
            totp_enabled: account.totp_enabled == Some(true),
        }
    }
}
