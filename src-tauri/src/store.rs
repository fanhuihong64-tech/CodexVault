use crate::credential::decrypt_secret_payload;
use crate::dpapi;
use crate::model::*;
use crate::util::{atomic_write, now_iso, random_suffix};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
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
                let backup = path.with_file_name(format!(".{}.{}.bak", name, crate::util::new_uuid()));
                if fs::hard_link(&path, &backup).is_err() {
                    // Some volumes do not support hard links.
                    atomic_write(&backup, &fs::read(&path)?)?;
                }
                Some(backup)
            }
            Ok(_) => return Err(io::Error::new(ErrorKind::InvalidInput, "账户空间文件无效。")),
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

fn valid_space_id(id: &str) -> bool {
    !id.is_empty() && id == id.trim() && !id.ends_with('.') && !id.contains(['/', '\\', ':', '\0'])
}

fn valid_source(s: &str) -> bool {
    matches!(s, "local" | "manual" | "file" | "login")
}

fn valid_status(s: &str) -> bool {
    matches!(s, "idle" | "ok" | "error" | "reauth")
}

fn valid_status_code(s: &str) -> bool {
    matches!(s, "auth" | "network" | "rate_limit" | "server" | "permission" | "unknown" | "unsupported")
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
        // Do not publish a partial load, or let a later background save replace
        // the original file with defaults. Only a successful reload unlocks it.
        match self.read_vault() {
            Ok(data) => {
                self.accounts = data.accounts;
                self.settings = data.settings;
                self.active_account_id = data.active_account_id;
                self.resume_point = data.resume_point;
                self.load_warning = None;
            }
            Err(e) => self.load_warning = Some(format!("{} 保险库已设为只读，请修复后重新加载。", e)),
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
            .and_then(|v| Self::normalize_vault(&v))
            .map_err(|_| {
                let backup = self.file_path.with_file_name(format!(
                    "vault.json.corrupt-{}-{}.bak", crate::util::now_ms(), random_suffix(8)
                ));
                match atomic_write(&backup, &bytes) {
                    Ok(()) => format!("本机数据文件损坏或格式不受支持，已备份为 {}。", backup.display()),
                    Err(_) => "本机数据文件损坏或格式不受支持，且备份失败。".into(),
                }
            })?;
        self.rehydrate_spaces(&mut data.accounts)
            .map_err(|e| format!("加载账户空间失败：{}", e))?;
        Ok(data)
    }

    fn new_space_id(&self, used: &HashSet<String>) -> Result<String, String> {
        for attempt in 0..32 {
            let len = if attempt < 20 { 4 } else { 8 };
            let candidate = format!("SP-{}", random_suffix(len).to_uppercase());
            if !used.contains(&candidate) && !self.spaces_dir.join(&candidate).try_exists().map_err(|e| e.to_string())? {
                return Ok(candidate);
            }
        }
        Err("无法分配独立账户空间。".into())
    }

    fn credential_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("credential.enc")
    }

    fn space_meta_path(&self, space_id: &str) -> PathBuf {
        self.spaces_dir.join(space_id).join("space.json")
    }

    fn rehydrate_spaces(&self, accounts: &mut [StoredAccount]) -> Result<(), String> {
        let mut used: HashSet<_> = accounts.iter().map(|a| a.space_id.to_ascii_uppercase()).collect();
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
            if let Some(legacy) = account.secret_cipher.as_deref().filter(|_| cipher.is_empty()) {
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

    fn normalize_vault(value: &Value) -> Result<VaultData, String> {
        let obj = value.as_object().ok_or("Unsupported vault format")?;
        if obj.get("version").and_then(|v| v.as_i64()) != Some(1) {
            return Err("Unsupported vault format".into());
        }
        let raw_accounts = obj.get("accounts").and_then(|v| v.as_array()).ok_or("Unsupported vault format")?;
        let now = now_iso();
        let mut accounts: Vec<StoredAccount> = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut seen_spaces = HashSet::new();
        for raw in raw_accounts {
            // Silently dropping a broken entry would delete it on the next settings save.
            let raw_obj = raw.as_object().ok_or("Invalid account")?;
            let id = raw_obj.get("id").and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty() && seen_ids.insert(*id))
                .ok_or("Invalid or duplicate account id")?.to_owned();
            let raw_cipher = raw_obj.get("secretCipher").and_then(Value::as_str).unwrap_or("").trim();
            let mut space_id = raw_obj.get("spaceId").and_then(Value::as_str).unwrap_or("").trim().to_owned();
            if !space_id.is_empty() && !valid_space_id(&space_id) {
                return Err("Invalid account space".into());
            }
            if space_id.is_empty() || !seen_spaces.insert(space_id.to_ascii_uppercase()) {
                if raw_cipher.is_empty() {
                    return Err("Missing or duplicate account space".into());
                }
                space_id.clear(); // Allocate a fresh space for this legacy inline credential.
            }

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
                secret_cipher: (!raw_cipher.is_empty()).then(|| raw_cipher.to_owned()),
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
            if !accounts.iter().any(|a| a.id == to_account_id) || !o.get("task")?.is_object() {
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

    // Loading tolerates individual invalid settings; a live patch must pass in full.
    fn apply_setting(settings: &mut Settings, key: &str, value: &Value) -> Result<(), String> {
        let boolean = |err: &str| value.as_bool().ok_or_else(|| err.to_owned());
        let number = || value.as_f64().filter(|n| n.is_finite());
        match key {
            "refreshIntervalMin" => {
                settings.refresh_interval_min = number()
                    .filter(|n| [0.0, 1.0, 5.0, 15.0, 30.0].contains(n))
                    .ok_or("自动刷新间隔无效。")? as u32;
            }
            "launchAtLogin" => settings.launch_at_login = boolean("开机启动设置无效。")?,
            "closeToTray" => settings.close_to_tray = boolean("托盘设置无效。")?,
            "lowQuotaNotify" => settings.low_quota_notify = boolean("额度提醒设置无效。")?,
            "autoSwitchOnLowQuota" => settings.auto_switch_on_low_quota = boolean("自动切换设置无效。")?,
            "autoRenewTokens" => settings.auto_renew_tokens = boolean("自动刷新令牌设置无效。")?,
            "autoCheckSubscription" => settings.auto_check_subscription = boolean("自动检查订阅设置无效。")?,
            "autoRepairCodexNetwork" => settings.auto_repair_codex_network = boolean("自动修复连接设置无效。")?,
            "autoRestartProxy" => settings.auto_restart_proxy = boolean("自动重启代理设置无效。")?,
            "codexGlobalProxyEnv" => settings.codex_global_proxy_env = boolean("全局代理环境设置无效。")?,
            "lowQuotaThreshold" => {
                settings.low_quota_threshold = number().ok_or("低额度阈值无效。")?.round().clamp(5.0, 50.0);
            }
            "autoSwitchThreshold" => {
                settings.auto_switch_threshold = number().ok_or("自动切换阈值无效。")?.round().clamp(5.0, 30.0);
            }
            "liveRefreshSecs" => {
                settings.live_refresh_secs = number()
                    .filter(|n| [0.0, 30.0, 60.0, 120.0, 300.0].contains(n))
                    .ok_or("实时监测间隔无效。")? as u32;
            }
            "theme" => match value.as_str() {
                Some(theme @ ("system" | "light" | "dark")) => settings.theme = theme.to_owned(),
                _ => return Err("外观设置无效。".into()),
            },
            _ => {}
        }
        Ok(())
    }

    pub fn coerce_settings(input: &Value) -> Settings {
        let mut settings = Settings::default();
        if let Some(obj) = input.as_object() {
            for (key, value) in obj {
                let _ = Self::apply_setting(&mut settings, key, value);
            }
        }
        settings
    }

    pub fn update_settings(&mut self, patch: &Value) -> Result<(), String> {
        let mut next = self.settings.clone();
        for (key, value) in patch.as_object().ok_or("设置内容无效。")? {
            Self::apply_setting(&mut next, key, value)?;
        }
        let mut vault = self.pending()?;
        vault.settings = &next;
        self.persist(&vault)?;
        self.settings = next;
        Ok(())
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
        let bytes = serde_json::to_vec_pretty(vault).map_err(|e| format!("序列化保险库失败：{}", e))?;
        atomic_write(&self.file_path, &bytes).map_err(|e| format!("写入保险库失败：{}", e))
    }

    fn space_meta(account: &StoredAccount) -> Result<Vec<u8>, String> {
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

    pub fn get_account(&self, id: &str) -> Option<StoredAccount> {
        self.accounts.iter().find(|a| a.id == id).cloned()
    }

    pub fn save_account(&mut self, account: StoredAccount) -> Result<StoredAccount, String> {
        if account.id.trim().is_empty() {
            return Err("账户 ID 无效。".into());
        }
        if account.secret_cipher.as_deref().unwrap_or_default().trim().is_empty() {
            return Err("缺少加密凭证，无法保存账户。".into());
        }
        let index = self.accounts.iter().position(|a| a.id == account.id);
        self.commit_account(account, index)
    }

    fn commit_account(&mut self, mut next: StoredAccount, index: Option<usize>) -> Result<StoredAccount, String> {
        let mut vault = self.pending()?;
        let old = index.map(|i| &self.accounts[i]);
        if let Some(old) = old {
            if !next.space_id.is_empty() && next.space_id != old.space_id {
                return Err("账户空间不匹配。".into());
            }
            next.space_id.clone_from(&old.space_id);
        }
        if next.space_id.is_empty() {
            let used = self.accounts.iter().map(|a| a.space_id.to_ascii_uppercase()).collect();
            next.space_id = self.new_space_id(&used)?;
        }
        if !valid_space_id(&next.space_id) || self.accounts.iter().any(|a| {
            a.id != next.id && a.space_id.eq_ignore_ascii_case(&next.space_id)
        }) {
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
        let write_cipher = !cipher.is_empty() && (old.and_then(|a| a.secret_cipher.as_deref()) != Some(cipher)
            || !credential.try_exists().map_err(|e| e.to_string())?);
        if index.is_none() {
            // Never reuse an orphaned directory or overwrite its credential.
            fs::create_dir_all(&self.spaces_dir).map_err(|e| e.to_string())?;
            fs::create_dir(&space).map_err(|e| format!("创建账户空间失败：{}", e))?;
        }
        let mut backups = Vec::new();
        let result = (|| {
            let path = self.space_meta_path(&next.space_id);
            backups.push(SpaceBackup::replace(path, &meta).map_err(|e| format!("写入账户信息失败：{}", e))?);
            if write_cipher {
                backups.push(SpaceBackup::replace(credential, cipher.as_bytes())
                    .map_err(|e| format!("写入加密凭证失败：{}", e))?);
            }
            self.persist(&vault)
        })();
        if let Err(e) = result {
            for backup in backups.into_iter().rev() {
                if let Err(err) = backup.restore() {
                    self.load_warning = Some(format!("恢复账户空间失败：{}。保险库已设为只读，请检查备份。", err));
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
        if let Some(v) = patch.secret_cipher {
            if v.trim().is_empty() {
                return Err("缺少加密凭证，无法保存账户。".into());
            }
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
        self.commit_account(next, Some(idx))
    }

    pub fn remove_account(&mut self, id: &str) -> Result<bool, String> {
        let Some(index) = self.accounts.iter().position(|a| a.id == id) else {
            return Ok(false);
        };
        let mut vault = self.pending()?;
        vault.accounts.remove(index);
        let clear_active = vault.active_account_id == Some(id);
        let clear_resume = vault.resume_point.is_some_and(|rp| {
            rp.to_account_id == id || rp.from_account_id.as_deref() == Some(id)
        });
        if clear_active {
            vault.active_account_id = None;
        }
        if clear_resume {
            vault.resume_point = None;
        }
        self.persist(&vault)?;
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

    pub fn commit_switch(&mut self, id: &str, point: ResumePoint) -> Result<(), String> {
        let target = self.accounts.iter().find(|a| a.id == id).ok_or("账户不存在或已被移除。")?;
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

#[derive(Default)]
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    struct TestDir(PathBuf);

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> (TestDir, VaultStore) {
        let path = std::env::temp_dir().join(format!("vault-store-test-{}", crate::util::new_uuid()));
        fs::create_dir(&path).unwrap();
        let mut store = VaultStore::new(&path);
        store.load();
        (TestDir(path), store)
    }

    fn account(id: &str) -> StoredAccount {
        StoredAccount {
            id: id.into(),
            space_id: format!("SP-{}", id),
            secret_cipher: Some(format!("fake-cipher-{}", id)),
            ..Default::default()
        }
    }

    fn point(id: &str) -> ResumePoint {
        ResumePoint {
            id: format!("resume-{}", id),
            to_account_id: id.into(),
            status: "pending".into(),
            ..Default::default()
        }
    }

    fn reload(dir: &TestDir) -> VaultStore {
        let mut store = VaultStore::new(&dir.0);
        store.load();
        assert!(store.load_warning.is_none(), "{:?}", store.load_warning);
        store
    }

    #[test]
    fn settings_round_trip_ui_values_and_reject_invalid_patches() {
        let (dir, mut store) = fixture();
        assert!(store.settings.auto_renew_tokens && store.settings.auto_check_subscription);
        for (interval, input, threshold) in [(0, 1.0, 5.0), (1, 5.0, 5.0), (5, 17.6, 18.0), (15, 50.0, 50.0), (30, 90.0, 50.0)] {
            store.update_settings(&json!({
                "refreshIntervalMin": interval, "lowQuotaThreshold": input,
                "autoRenewTokens": interval == 1, "autoCheckSubscription": interval == 5
            })).unwrap();
            let settings = reload(&dir).settings;
            assert_eq!(settings.refresh_interval_min, interval);
            assert_eq!(settings.low_quota_threshold, threshold);
            assert_eq!(settings.auto_renew_tokens, interval == 1);
            assert_eq!(settings.auto_check_subscription, interval == 5);
        }
        store.update_settings(&json!({"liveRefreshSecs": 30})).unwrap();
        assert_eq!(reload(&dir).settings.live_refresh_secs, 30);
        let before = fs::read(&store.file_path).unwrap();
        for bad in [
            json!({"autoRenewTokens": 0}), json!({"autoCheckSubscription": "false"}),
            json!({"autoRenewTokens": true, "refreshIntervalMin": 7}),
            json!({"refreshIntervalMin": 1.5}), json!({"lowQuotaThreshold": null}),
            json!({"liveRefreshSecs": 45}),
        ] {
            assert!(store.update_settings(&bad).is_err());
        }
        assert!(!store.settings.auto_renew_tokens);
        assert_eq!(fs::read(&store.file_path).unwrap(), before);
    }

    #[test]
    fn zero_quota_and_v1_status_codes_survive_reload_without_rewriting_credentials() {
        let (dir, mut store) = fixture();
        let mut next = store.save_account(account("A")).unwrap();
        assert!(!store.to_view(&next).low_quota);
        let path = store.credential_path(&next.space_id);
        let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000_000)).unwrap();
        let modified = file.metadata().unwrap().modified().unwrap();
        drop(file);
        next.quota = Some(QuotaSnapshot {
            primary: Some(QuotaWindow {
                kind: "primary".into(), label: "5h".into(), used_percent: 100.0,
                remaining_percent: 0.0, ..Default::default()
            }),
            credits: Some(CreditsInfo { balance: Some(0.0), ..Default::default() }),
            ..Default::default()
        });
        next.reset_credits = Some(ResetCreditsSnapshot::default());
        next.status = "error".into();
        for code in ["auth", "network", "rate_limit", "server", "permission", "unknown", "unsupported"] {
            next.status_code = Some(code.into());
            next = store.save_account(next).unwrap();
            let loaded = reload(&dir);
            let view = loaded.to_view(&loaded.accounts[0]);
            assert_eq!(view.status_code.as_deref(), Some(code));
            assert_eq!(view.needs_relogin, code == "auth");
            assert!(view.stale && view.low_quota);
            let quota = view.quota.unwrap();
            assert_eq!(crate::util::lowest_remaining(&quota), Some(0.0));
            assert_eq!(quota.credits.unwrap().balance, Some(0.0));
            assert_eq!(view.reset_credits.unwrap().available_count, 0);
        }
        store.update_account("A", AccountPatch::full_replace_from(&next)).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
        for path in [&store.file_path, &store.space_meta_path("SP-A")] {
            let text = fs::read_to_string(path).unwrap();
            assert!(!text.contains("secretCipher") && !text.contains("fake-cipher"));
        }
        next.secret_cipher = Some("rotated-fake".into());
        store.save_account(next).unwrap();
        assert_eq!(reload(&dir).accounts[0].secret_cipher.as_deref(), Some("rotated-fake"));
    }

    #[test]
    fn only_an_explicit_valid_switch_sets_the_active_account() {
        let (dir, mut store) = fixture();
        store.save_account(account("A")).unwrap();
        store.save_account(account("B")).unwrap();
        assert!(reload(&dir).active_account_id.is_none());
        let mut file: Value = serde_json::from_slice(&fs::read(&store.file_path).unwrap()).unwrap();
        file["activeAccountId"] = json!("missing");
        fs::write(&store.file_path, file.to_string()).unwrap();
        let mut store = reload(&dir);
        assert!(store.active_account_id.is_none());
        assert!(store.commit_switch("missing", point("missing")).is_err());
        assert!(store.commit_switch("B", point("A")).is_err());
        assert!(store.active_account_id.is_none() && store.resume_point.is_none());
        store.commit_switch("B", point("B")).unwrap();
        let mut store = reload(&dir);
        assert_eq!(store.active_account_id.as_deref(), Some("B"));
        assert_eq!(store.resume_point.as_ref().unwrap().to_account_id, "B");
        assert!(store.remove_account("B").unwrap());
        assert!(store.active_account_id.is_none() && store.resume_point.is_none());
        let store = reload(&dir);
        assert_eq!(store.accounts[0].id, "A");
        assert!(store.active_account_id.is_none() && store.resume_point.is_none());
        assert!(!store.spaces_dir.join("SP-B").exists());
    }

    #[test]
    fn failed_commit_preserves_memory_and_restores_space_files() {
        let (dir, mut store) = fixture();
        let original = store.save_account(account("A")).unwrap();
        store.save_account(account("B")).unwrap();
        store.commit_switch("A", point("A")).unwrap();
        let meta = store.space_meta_path("SP-A");
        let before = fs::read(&meta).unwrap();
        let vault = store.file_path.clone();
        let original_bytes = fs::read(&vault).unwrap();
        // A directory at the destination forces the final rename to fail on all platforms.
        store.file_path = dir.0.join("blocked");
        fs::create_dir(&store.file_path).unwrap();
        assert!(store.commit_switch("B", point("B")).is_err());
        assert!(store.set_active_account_id(None).is_err());
        assert!(store.set_resume_point(None).is_err());
        assert!(store.update_settings(&json!({"autoRenewTokens": false})).is_err());
        assert!(store.remove_account("A").is_err());
        let mut changed = original.clone();
        changed.label = "changed".into();
        changed.secret_cipher = Some("different-fake".into());
        assert!(store.save_account(changed.clone()).is_err());
        assert!(store.update_account("A", AccountPatch::full_replace_from(&changed)).is_err());
        assert!(store.save_account(account("C")).is_err());
        assert!(store.settings.auto_renew_tokens);
        assert_eq!(store.active_account_id.as_deref(), Some("A"));
        assert_eq!(store.resume_point.as_ref().unwrap().id, "resume-A");
        assert_eq!(store.accounts.len(), 2);
        assert_eq!(store.accounts[0].label, original.label);
        assert_eq!(store.accounts[0].secret_cipher, original.secret_cipher);
        assert_eq!(fs::read(&vault).unwrap(), original_bytes);
        assert_eq!(fs::read(&meta).unwrap(), before);
        assert_eq!(fs::read_to_string(store.credential_path("SP-A")).unwrap(), "fake-cipher-A");
        assert!(!store.spaces_dir.join("SP-C").exists());
        assert_eq!(fs::read_dir(meta.parent().unwrap()).unwrap().count(), 2);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 3);
    }

    #[cfg(windows)]
    #[test]
    fn windows_sharing_errors_preserve_live_files_and_block_saves_after_read_error() {
        use std::os::windows::fs::OpenOptionsExt;

        let (dir, mut store) = fixture();
        let mut next = store.save_account(account("A")).unwrap();
        let credential = store.credential_path(&next.space_id);
        let lock = |path: &Path| fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap();
        let locked = lock(&credential);
        next.status = "ok".into();
        next = store.save_account(next).unwrap();
        let before = fs::read(&store.file_path).unwrap();
        let meta = store.space_meta_path(&next.space_id);
        let original_meta = fs::read(&meta).unwrap();
        next.label = "not saved".into();
        next.secret_cipher = Some("different-fake".into());
        assert!(store.save_account(next).is_err());
        drop(locked);
        assert_eq!(fs::read_to_string(&credential).unwrap(), "fake-cipher-A");
        assert_eq!(fs::read(&meta).unwrap(), original_meta);
        assert_eq!(fs::read_dir(meta.parent().unwrap()).unwrap().count(), 2);

        let locked = lock(&store.file_path);
        assert!(store.update_settings(&json!({"theme":"dark"})).is_err());
        store.load();
        drop(locked);
        assert!(store.load_warning.is_some());
        assert!(store.update_settings(&json!({"theme":"light"})).is_err());
        assert_eq!(fs::read(&store.file_path).unwrap(), before);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
        assert_eq!(reload(&dir).accounts[0].status, "ok");
    }

    #[test]
    fn failed_load_blocks_all_writes_until_a_successful_reload() {
        let (dir, mut store) = fixture();
        let original = store.save_account(account("A")).unwrap();
        let valid = fs::read(&store.file_path).unwrap();
        for broken in ["{", r#"{"version":2,"accounts":[]}"#, r#"{"version":1,"accounts":[{}]}"#] {
            fs::write(&store.file_path, broken).unwrap();
            store.load();
            assert!(store.load_warning.is_some());
            assert_eq!(store.accounts[0].id, original.id);
            assert!(store.update_settings(&json!({"theme":"dark"})).is_err());
            assert!(store.save_account(account("B")).is_err());
            assert!(store.remove_account("A").is_err());
            assert!(store.commit_switch("A", point("A")).is_err());
            assert!(!store.spaces_dir.join("SP-B").exists());
            assert_eq!(fs::read_to_string(&store.file_path).unwrap(), broken);
        }
        fs::write(&store.file_path, valid).unwrap();
        store.load();
        store.update_settings(&json!({"theme":"dark"})).unwrap();
        assert_eq!(reload(&dir).settings.theme, "dark");
    }

    #[test]
    fn v1_inline_cipher_is_never_lost_on_migration_failure() {
        let (dir, mut store) = fixture();
        let legacy = json!({"version":1, "accounts":[{"id":"A", "secretCipher":"fake-inline"}]}).to_string();
        fs::write(&store.file_path, &legacy).unwrap();
        fs::write(&store.spaces_dir, "blocked").unwrap();
        store.load();
        assert!(store.load_warning.is_some());
        assert!(store.update_settings(&json!({"refreshIntervalMin":0})).is_err());
        assert_eq!(fs::read_to_string(&store.file_path).unwrap(), legacy);
        fs::remove_file(&store.spaces_dir).unwrap();
        store.load();
        store.update_settings(&json!({"refreshIntervalMin":0})).unwrap();
        assert!(!fs::read_to_string(&store.file_path).unwrap().contains("fake-inline"));
        assert_eq!(reload(&dir).accounts[0].secret_cipher.as_deref(), Some("fake-inline"));
    }
}
