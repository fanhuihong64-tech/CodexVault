use crate::model::QuotaSnapshot;
use crate::model::ResetCreditsSnapshot;
use crate::model::StoredAccount;
use crate::model::SubscriptionSnapshot;

/// The nullable patch semantics mirror v1's `Partial<StoredAccount>` updates.
/// `None` means "leave untouched"; nested `Option<Option<T>>` lets service code clear a field.
#[derive(Default)]
pub struct AccountPatch {
    pub label: Option<String>,
    pub note: Option<String>,
    pub source: Option<String>,
    pub auth_mode: Option<String>,
    pub secret_cipher: Option<String>,
    pub token_hint: Option<String>,
    pub has_refresh_token: Option<bool>,
    pub source_path: Option<Option<String>>,
    pub email: Option<Option<String>>,
    pub name: Option<Option<String>>,
    pub account_id: Option<Option<String>>,
    pub plan_type: Option<Option<String>>,
    pub user_id: Option<Option<String>>,
    pub token_expires_at: Option<Option<String>>,
    pub last_refreshed_at: Option<Option<String>>,
    pub status: Option<String>,
    pub status_code: Option<Option<String>>,
    pub status_message: Option<Option<String>>,
    pub last_synced_at: Option<Option<String>>,
    pub quota: Option<Option<QuotaSnapshot>>,
    pub subscription: Option<Option<SubscriptionSnapshot>>,
    pub reset_credits: Option<Option<ResetCreditsSnapshot>>,
    pub login_enabled: Option<Option<bool>>,
    pub totp_enabled: Option<Option<bool>>,
}

impl AccountPatch {
    pub fn full_replace_from(next: &StoredAccount) -> Self {
        Self {
            label: Some(next.label.clone()),
            note: Some(next.note.clone()),
            source: None, // replaced account already carries these
            auth_mode: Some(next.auth_mode.clone()),
            secret_cipher: next.secret_cipher.clone(),
            token_hint: Some(next.token_hint.clone()),
            has_refresh_token: Some(next.has_refresh_token),
            source_path: Some(next.source_path.clone()),
            email: Some(next.email.clone()),
            name: Some(next.name.clone()),
            account_id: Some(next.account_id.clone()),
            plan_type: Some(next.plan_type.clone()),
            user_id: Some(next.user_id.clone()),
            token_expires_at: Some(next.token_expires_at.clone()),
            last_refreshed_at: Some(next.last_refreshed_at.clone()),
            status: Some(next.status.clone()),
            status_code: Some(next.status_code.clone()),
            status_message: Some(next.status_message.clone()),
            last_synced_at: Some(next.last_synced_at.clone()),
            quota: Some(next.quota.clone()),
            subscription: Some(next.subscription.clone()),
            reset_credits: Some(next.reset_credits.clone()),
            login_enabled: Some(next.login_enabled),
            totp_enabled: Some(next.totp_enabled),
        }
    }
}

impl AccountPatch {
    pub(super) fn apply(self, next: &mut StoredAccount) -> Result<(), String> {
        if let Some(v) = self.label {
            next.label = v;
        }
        if let Some(v) = self.note {
            next.note = v;
        }
        if let Some(v) = self.source {
            next.source = v;
        }
        if let Some(v) = self.auth_mode {
            next.auth_mode = v;
        }
        if let Some(v) = self.secret_cipher {
            if v.trim().is_empty() {
                return Err("缺少加密凭证，无法保存账户。".into());
            }
            next.secret_cipher = Some(v);
        }
        if let Some(v) = self.token_hint {
            next.token_hint = v;
        }
        if let Some(v) = self.has_refresh_token {
            next.has_refresh_token = v;
        }
        if let Some(v) = self.source_path {
            next.source_path = v;
        }
        if let Some(v) = self.email {
            next.email = v;
        }
        if let Some(v) = self.name {
            next.name = v;
        }
        if let Some(v) = self.account_id {
            next.account_id = v;
        }
        if let Some(v) = self.plan_type {
            next.plan_type = v;
        }
        if let Some(v) = self.user_id {
            next.user_id = v;
        }
        if let Some(v) = self.token_expires_at {
            next.token_expires_at = v;
        }
        if let Some(v) = self.last_refreshed_at {
            next.last_refreshed_at = v;
        }
        if let Some(v) = self.status {
            next.status = v;
        }
        if let Some(v) = self.status_code {
            next.status_code = v;
        }
        if let Some(v) = self.status_message {
            next.status_message = v;
        }
        if let Some(v) = self.last_synced_at {
            next.last_synced_at = v;
        }
        if let Some(v) = self.quota {
            next.quota = v;
        }
        if let Some(v) = self.subscription {
            next.subscription = v;
        }
        if let Some(v) = self.reset_credits {
            next.reset_credits = v;
        }
        if let Some(v) = self.login_enabled {
            next.login_enabled = v;
        }
        if let Some(v) = self.totp_enabled {
            next.totp_enabled = v;
        }

        Ok(())
    }
}
