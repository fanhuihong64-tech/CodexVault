use crate::credential::decrypt_secret_payload;
use crate::dpapi;
use crate::model::*;
use crate::util::{atomic_write, now_iso, random_suffix, str_field};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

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

fn valid_source(s: &str) -> bool {
    matches!(s, "local" | "manual" | "file" | "login")
}

fn valid_status(s: &str) -> bool {
    matches!(s, "idle" | "ok" | "error" | "reauth")
}

fn valid_status_code(s: &str) -> bool {
    matches!(s, "auth" | "network" | "unsupported" | "unknown")
}

fn opt_nonempty_str(raw: &Value, key: &str) -> Option<String> {
    raw.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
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

    pub fn load(&mut self) {
        self.load_warning = None;
        let text = match fs::read_to_string(&self.file_path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                self.accounts.clear();
                self.settings = Settings::default();
                self.active_account_id = None;
                self.resume_point = None;
                return;
            }
            Err(_) => String::new(),
        };
        let parsed = serde_json::from_str::<Value>(&text).ok().and_then(|v| Self::normalize_vault(&v).ok());
        match parsed {
            Some(data) => {
                self.accounts = data.accounts;
                self.settings = data.settings;
                self.active_account_id = data.active_account_id;
                self.resume_point = data.resume_point;
            }
            None => {
                let backup = self.file_path.with_file_name(format!(
                    "vault.json.corrupt-{}.bak",
                    crate::util::now_ms()
                ));
                match fs::copy(&self.file_path, &backup) {
                    Ok(_) => {
                        self.load_warning = Some(format!(
                            "本机数据文件损坏，已备份为 {}，并启用新的空保险库。",
                            backup.display()
                        ));
                    }
                    Err(_) => {
                        self.load_warning = Some("本机数据文件损坏，且备份失败；已启用新的空保险库。".into());
                    }
                }
                self.accounts.clear();
                self.settings = Settings::default();
                self.active_account_id = None;
                self.resume_point = None;
            }
        }
        self.rehydrate_spaces();
    }

    fn new_space_id(&self) -> String {
        let used: HashSet<String> = self.accounts.iter().map(|a| a.space_id.clone()).filter(|s| !s.is_empty()).collect();
        for _ in 0..20 {
            let candidate = format!("SP-{}", random_suffix(4).to_uppercase());
            if !used.contains(&candidate) {
                return candidate;
            }
        }
        format!("SP-{}", random_suffix(8).to_uppercase())
    }

    fn credential_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("credential.enc")
    }

    fn space_meta_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("space.json")
    }

    fn rehydrate_spaces(&mut self) {
        let mut accounts = std::mem::take(&mut self.accounts);
        for account in accounts.iter_mut() {
            if account.space_id.is_empty() {
                account.space_id = format!("SP-{}", random_suffix(4).to_uppercase());
            }
            let mut credential = fs::read_to_string(self.credential_path(&account.space_id))
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if credential.is_none() {
                if let Some(legacy) = account.secret_cipher.clone().filter(|s| !s.is_empty()) {
                    credential = Some(legacy.clone());
                    let _ = self.write_credential(&account.space_id, &legacy);
                }
            }
            account.secret_cipher = Some(credential.unwrap_or_default());
            let _ = self.write_space_meta(account);
        }
        self.accounts = accounts;
        if let Some(active) = &self.active_account_id {
            if !self.accounts.iter().any(|a| &a.id == active) {
                self.active_account_id = None;
            }
        }
        if let Some(rp) = &self.resume_point {
            if !self.accounts.iter().any(|a| a.id == rp.to_account_id) {
                self.resume_point = None;
            }
        }
    }

    fn normalize_vault(value: &Value) -> Result<VaultData, String> {
        let obj = value.as_object().ok_or("Unsupported vault format")?;
        if obj.get("version").and_then(|v| v.as_i64()) != Some(1) {
            return Err("Unsupported vault format".into());
        }
        let raw_accounts = obj.get("accounts").and_then(|v| v.as_array()).ok_or("Unsupported vault format")?;
        let now = now_iso();
        let mut accounts: Vec<StoredAccount> = Vec::new();
        let mut seen_spaces: HashSet<String> = HashSet::new();
        for raw in raw_accounts {
            let raw_obj = match raw.as_object() {
                Some(o) => o,
                None => continue,
            };
            let id = match raw_obj.get("id").and_then(|v| v.as_str()) {
                Some(s) if !s.is_empty() => s.to_string(),
                _ => continue,
            };
            let raw_cipher = raw_obj.get("secretCipher").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let raw_space = raw_obj
                .get("spaceId")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if raw_cipher.is_empty() && raw_space.is_none() {
                continue;
            }
            let mut space_id = raw_space.clone().unwrap_or_default();
            if space_id.is_empty() || seen_spaces.contains(&space_id) {
                loop {
                    space_id = format!("SP-{}", random_suffix(4).to_uppercase());
                    if !seen_spaces.contains(&space_id) {
                        break;
                    }
                }
            }
            seen_spaces.insert(space_id.clone());

            let get_str = |key: &str| raw_obj.get(key).and_then(|v| v.as_str());
            let source = get_str("source").filter(|s| valid_source(s)).unwrap_or("manual").to_string();
            let auth_mode = if get_str("authMode") == Some("api_key") { "api_key" } else { "oauth" }.to_string();
            let status = get_str("status").filter(|s| valid_status(s)).unwrap_or("idle").to_string();
            let mut account = StoredAccount {
                id,
                space_id,
                label: get_str("label").unwrap_or("").to_string(),
                note: get_str("note").unwrap_or("").to_string(),
                source,
                auth_mode,
                created_at: get_str("createdAt").unwrap_or(&now).to_string(),
                updated_at: get_str("updatedAt").unwrap_or(&now).to_string(),
                token_hint: get_str("tokenHint").unwrap_or("••••").to_string(),
                has_refresh_token: raw_obj.get("hasRefreshToken").and_then(|v| v.as_bool()) == Some(true),
                status,
                secret_cipher: if raw_cipher.is_empty() { None } else { Some(raw_cipher) },
                ..Default::default()
            };
            account.source_path = opt_nonempty_str(raw, "sourcePath");
            account.email = opt_nonempty_str(raw, "email");
            account.name = opt_nonempty_str(raw, "name");
            account.account_id = opt_nonempty_str(raw, "accountId");
            account.plan_type = opt_nonempty_str(raw, "planType");
            account.user_id = opt_nonempty_str(raw, "userId");
            account.token_expires_at = opt_nonempty_str(raw, "tokenExpiresAt");
            account.last_refreshed_at = opt_nonempty_str(raw, "lastRefreshedAt");
            account.status_message = opt_nonempty_str(raw, "statusMessage");
            account.last_synced_at = opt_nonempty_str(raw, "lastSyncedAt");
            if let Some(code) = get_str("statusCode").filter(|s| valid_status_code(s)) {
                account.status_code = Some(code.to_string());
            }
            if raw_obj.get("loginEnabled").and_then(|v| v.as_bool()) == Some(true) {
                account.login_enabled = Some(true);
            }
            if raw_obj.get("totpEnabled").and_then(|v| v.as_bool()) == Some(true) {
                account.totp_enabled = Some(true);
            }
            if let Some(q) = raw_obj.get("quota").filter(|v| v.is_object()) {
                if let Ok(parsed) = serde_json::from_value::<QuotaSnapshot>(q.clone()) {
                    account.quota = Some(parsed);
                }
            }
            if let Some(s) = raw_obj.get("subscription").filter(|v| v.is_object()) {
                if let Ok(parsed) = serde_json::from_value::<SubscriptionSnapshot>(s.clone()) {
                    account.subscription = Some(parsed);
                }
            }
            if let Some(r) = raw_obj.get("resetCredits").filter(|v| v.is_object()) {
                if let Ok(parsed) = serde_json::from_value::<ResetCreditsSnapshot>(r.clone()) {
                    account.reset_credits = Some(parsed);
                }
            }
            accounts.push(account);
        }
        let settings = Self::coerce_settings(obj.get("settings").unwrap_or(&Value::Null));
        let active_account_id = obj
            .get("activeAccountId")
            .and_then(|v| v.as_str())
            .filter(|id| accounts.iter().any(|a| a.id == *id))
            .map(|s| s.to_string());
        let resume_point = obj.get("resumePoint").and_then(|rp| {
            let o = rp.as_object()?;
            let id = o.get("id")?.as_str()?;
            let to_account_id = o.get("toAccountId")?.as_str()?;
            let prompt = o.get("prompt")?.as_str()?;
            if !o.get("task").map(|t| t.is_object()).unwrap_or(false) {
                return None;
            }
            Some(ResumePoint {
                id: id.to_string(),
                created_at: o.get("createdAt").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                status: o.get("status").and_then(|v| v.as_str()).unwrap_or("pending").to_string(),
                from_account_id: opt_nonempty_str(rp, "fromAccountId"),
                from_account_name: opt_nonempty_str(rp, "fromAccountName"),
                to_account_id: to_account_id.to_string(),
                to_account_name: o.get("toAccountName").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                task: serde_json::from_value(o.get("task")?.clone()).ok()?,
                prompt: prompt.to_string(),
            })
        });
        Ok(VaultData {
            accounts,
            settings,
            active_account_id,
            resume_point,
        })
    }

    pub fn coerce_settings(input: &Value) -> Settings {
        let mut settings = Settings::default();
        let obj = match input.as_object() {
            Some(o) => o,
            None => return settings,
        };
        if let Some(n) = obj.get("refreshIntervalMin").and_then(|v| v.as_f64()) {
            if [0.0, 1.0, 5.0, 15.0, 30.0].contains(&n) {
                settings.refresh_interval_min = n as u32;
            }
        }
        let bool_keys: [(&str, &mut bool); 9] = [
            ("launchAtLogin", &mut settings.launch_at_login),
            ("closeToTray", &mut settings.close_to_tray),
            ("lowQuotaNotify", &mut settings.low_quota_notify),
            ("autoSwitchOnLowQuota", &mut settings.auto_switch_on_low_quota),
            ("autoRenewTokens", &mut settings.auto_renew_tokens),
            ("autoCheckSubscription", &mut settings.auto_check_subscription),
            ("autoRepairCodexNetwork", &mut settings.auto_repair_codex_network),
            ("autoRestartProxy", &mut settings.auto_restart_proxy),
            ("codexGlobalProxyEnv", &mut settings.codex_global_proxy_env),
        ];
        for (k, target) in bool_keys {
            if let Some(b) = obj.get(k).and_then(|v| v.as_bool()) {
                *target = b;
            }
        }
        if let Some(n) = obj.get("lowQuotaThreshold").and_then(|v| v.as_f64()) {
            if n.is_finite() {
                settings.low_quota_threshold = n.round().clamp(5.0, 50.0);
            }
        }
        if let Some(n) = obj.get("autoSwitchThreshold").and_then(|v| v.as_f64()) {
            if n.is_finite() {
                settings.auto_switch_threshold = n.round().clamp(5.0, 30.0);
            }
        }
        if let Some(t) = obj.get("theme").and_then(|v| v.as_str()) {
            if ["system", "light", "dark"].contains(&t) {
                settings.theme = t.to_string();
            }
        }
        settings
    }

    pub fn update_settings(&mut self, patch: &Value) -> Result<(), String> {
        let obj: &Map<String, Value> = match patch.as_object() {
            Some(o) => o,
            None => return Err("设置内容无效。".into()),
        };
        let mut next = self.settings.clone();
        if let Some(v) = obj.get("refreshIntervalMin") {
            let num = v.as_f64().filter(|n| [0.0, 1.0, 5.0, 15.0, 30.0].contains(n));
            match num {
                Some(n) => next.refresh_interval_min = n as u32,
                None => return Err("自动刷新间隔无效。".into()),
            }
        }
        let bool_fields: [(&str, &str); 7] = [
            ("launchAtLogin", "开机启动设置无效。"),
            ("closeToTray", "托盘设置无效。"),
            ("lowQuotaNotify", "额度提醒设置无效。"),
            ("autoSwitchOnLowQuota", "自动切换设置无效。"),
            ("autoRepairCodexNetwork", "自动修复连接设置无效。"),
            ("autoRestartProxy", "自动重启代理设置无效。"),
            ("codexGlobalProxyEnv", "全局代理环境设置无效。"),
        ];
        for (key, err) in bool_fields {
            if let Some(v) = obj.get(key) {
                let b = v.as_bool().ok_or_else(|| err.to_string())?;
                match key {
                    "launchAtLogin" => next.launch_at_login = b,
                    "closeToTray" => next.close_to_tray = b,
                    "lowQuotaNotify" => next.low_quota_notify = b,
                    "autoSwitchOnLowQuota" => next.auto_switch_on_low_quota = b,
                    "autoRepairCodexNetwork" => next.auto_repair_codex_network = b,
                    "autoRestartProxy" => next.auto_restart_proxy = b,
                    "codexGlobalProxyEnv" => next.codex_global_proxy_env = b,
                    // v1 updateSettings intentionally ignores these two legacy toggles.
                    _ => {}
                }
            }
        }
        if let Some(v) = obj.get("lowQuotaThreshold") {
            let n = v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| "低额度阈值无效。".to_string())?;
            next.low_quota_threshold = n.round().clamp(5.0, 50.0);
        }
        if let Some(v) = obj.get("autoSwitchThreshold") {
            let n = v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| "自动切换阈值无效。".to_string())?;
            next.auto_switch_threshold = n.round().clamp(5.0, 30.0);
        }
        if let Some(v) = obj.get("theme") {
            match v.as_str() {
                Some("system") => next.theme = "system".into(),
                Some("light") => next.theme = "light".into(),
                Some("dark") => next.theme = "dark".into(),
                _ => return Err("外观设置无效。".into()),
            }
        }
        self.settings = next;
        self.persist()
    }

    fn serialize(&self) -> String {
        let mut payload = serde_json::Map::new();
        payload.insert("version".into(), json!(1));
        payload.insert("accounts".into(), serde_json::to_value(&self.accounts).unwrap_or(Value::Array(vec![])));
        payload.insert("settings".into(), serde_json::to_value(&self.settings).unwrap_or(Value::Null));
        if let Some(active) = &self.active_account_id {
            payload.insert("activeAccountId".into(), json!(active));
        }
        if let Some(rp) = &self.resume_point {
            payload.insert("resumePoint".into(), serde_json::to_value(rp).unwrap_or(Value::Null));
        }
        serde_json::to_string_pretty(&Value::Object(payload)).unwrap_or_default()
    }

    fn persist(&self) -> Result<(), String> {
        atomic_write(&self.file_path, self.serialize().as_bytes()).map_err(|e| format!("写入保险库失败：{}", e))
    }

    fn write_credential(&self, space_id: &str, cipher: &str) -> Result<(), String> {
        atomic_write(&self.credential_path(space_id), cipher.as_bytes()).map_err(|e| e.to_string())
    }

    fn write_space_meta(&self, account: &StoredAccount) -> Result<(), String> {
        if account.space_id.is_empty() {
            return Ok(());
        }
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
        let text = serde_json::to_string_pretty(&meta).unwrap_or_default() + "\n";
        atomic_write(&self.space_meta_path(&account.space_id), text.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn get_account(&self, id: &str) -> Option<StoredAccount> {
        self.accounts.iter().find(|a| a.id == id).cloned()
    }

    pub fn save_account(&mut self, account: StoredAccount) -> Result<StoredAccount, String> {
        let cipher = account
            .secret_cipher
            .clone()
            .filter(|c| !c.is_empty())
            .ok_or_else(|| "缺少加密凭证，无法保存账户。".to_string())?;
        let mut copy = account;
        if copy.space_id.is_empty() {
            copy.space_id = self.new_space_id();
        }
        copy.updated_at = now_iso();
        self.write_credential(&copy.space_id, &cipher)?;
        self.write_space_meta(&copy)?;
        if let Some(idx) = self.accounts.iter().position(|a| a.id == copy.id) {
            self.accounts[idx] = copy.clone();
        } else {
            self.accounts.push(copy.clone());
        }
        self.persist()?;
        Ok(copy)
    }

    pub fn update_account(&mut self, id: &str, patch: AccountPatch) -> Result<StoredAccount, String> {
        let idx = self
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
        let mut next = self.accounts[idx].clone();
        if let Some(v) = patch.label {
            next.label = v;
        }
        if let Some(v) = patch.note {
            next.note = v;
        }
        if let Some(v) = patch.source {
            next.source = v;
        }
        if let Some(v) = patch.auth_mode {
            next.auth_mode = v;
        }
        let has_cipher_patch = patch.secret_cipher.is_some();
        if let Some(v) = patch.secret_cipher {
            next.secret_cipher = Some(v);
        }
        if let Some(v) = patch.token_hint {
            next.token_hint = v;
        }
        if let Some(v) = patch.has_refresh_token {
            next.has_refresh_token = v;
        }
        if let Some(v) = patch.source_path {
            next.source_path = v;
        }
        if let Some(v) = patch.email {
            next.email = v;
        }
        if let Some(v) = patch.name {
            next.name = v;
        }
        if let Some(v) = patch.account_id {
            next.account_id = v;
        }
        if let Some(v) = patch.plan_type {
            next.plan_type = v;
        }
        if let Some(v) = patch.user_id {
            next.user_id = v;
        }
        if let Some(v) = patch.token_expires_at {
            next.token_expires_at = v;
        }
        if let Some(v) = patch.last_refreshed_at {
            next.last_refreshed_at = v;
        }
        if let Some(v) = patch.status {
            next.status = v;
        }
        if let Some(v) = patch.status_code {
            next.status_code = v;
        }
        if let Some(v) = patch.status_message {
            next.status_message = v;
        }
        if let Some(v) = patch.last_synced_at {
            next.last_synced_at = v;
        }
        if let Some(v) = patch.quota {
            next.quota = v;
        }
        if let Some(v) = patch.subscription {
            next.subscription = v;
        }
        if let Some(v) = patch.reset_credits {
            next.reset_credits = v;
        }
        if let Some(v) = patch.login_enabled {
            next.login_enabled = v;
        }
        if let Some(v) = patch.totp_enabled {
            next.totp_enabled = v;
        }
        if next.space_id.is_empty() {
            next.space_id = self.new_space_id();
        }
        next.updated_at = now_iso();
        if has_cipher_patch {
            let cipher = next.secret_cipher.clone().unwrap_or_default();
            self.write_credential(&next.space_id, &cipher)?;
        }
        self.write_space_meta(&next)?;
        self.accounts[idx] = next.clone();
        self.persist()?;
        Ok(next)
    }

    pub fn remove_account(&mut self, id: &str) -> Result<bool, String> {
        let existing = match self.accounts.iter().find(|a| a.id == id).cloned() {
            Some(a) => a,
            None => return Ok(false),
        };
        self.accounts.retain(|a| a.id != id);
        if self.active_account_id.as_deref() == Some(id) {
            self.active_account_id = None;
        }
        if let Some(rp) = &self.resume_point {
            if rp.to_account_id == id || rp.from_account_id.as_deref() == Some(id) {
                self.resume_point = None;
            }
        }
        self.persist()?;
        if !existing.space_id.is_empty() {
            let _ = fs::remove_dir_all(self.spaces_dir.join(&existing.space_id));
        }
        Ok(true)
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
        self.active_account_id = id;
        self.persist()
    }

    pub fn set_resume_point(&mut self, rp: Option<ResumePoint>) -> Result<(), String> {
        self.resume_point = rp;
        self.persist()
    }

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

    pub fn to_view(&self, account: &StoredAccount) -> AccountView {
        let threshold = self.settings.low_quota_threshold;
        let low = account.auth_mode == "oauth" && crate::util::is_low_quota(account.quota.as_ref(), threshold);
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
            space_id: if account.space_id.is_empty() { "SP-UNSET".into() } else { account.space_id.clone() },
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

pub struct VaultData {
    pub accounts: Vec<StoredAccount>,
    pub settings: Settings,
    pub active_account_id: Option<String>,
    pub resume_point: Option<ResumePoint>,
}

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

pub fn account_needs_relogin(account: &StoredAccount) -> bool {
    if account.auth_mode != "oauth" {
        return false;
    }
    account.status == "reauth" || (account.status == "error" && account.status_code.as_deref() == Some("auth"))
}

// Keep unused import warning away for str_field helper; useful in tests.
#[allow(dead_code)]
fn _unused(v: &Value) -> Option<&str> {
    str_field(v, "id")
}
