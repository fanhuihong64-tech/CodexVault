//! A single OAuth account. The caller serializes operations for the same account.
use crate::model::{SecretPayload, StoredAccount, SubscriptionSnapshot};
use crate::openai::{AuthTokens, OpenAIClient, OpenAiError, TokenRefreshResult};
use crate::store::{account_needs_relogin, AccountPatch, VaultStore};
use crate::{credential, jwt, quota, util};
use serde_json::Value;
use std::sync::{Mutex, MutexGuard};

const RENEW_AHEAD_MS: i64 = 5 * 60 * 1000;
const SUBSCRIPTION_TTL_MS: i64 = 60 * 60 * 1000;
const RESET_CREDITS_TTL_MS: i64 = 6 * 60 * 60 * 1000;
const REMOVED: &str = "账户不存在或已被移除。";
const REAUTHORIZE: &str = "登录授权已失效，请重新授权后同步。";
const RENEW_DISABLED: &str = "自动续期已关闭，请手动刷新此账户。";
const STORE_UNAVAILABLE: &str = "保险库暂时不可用。";
const INVALID_USAGE: &str = "额度数据无法识别，已保留上次同步结果。";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Mode {
    Manual,
    Background,
    Preflight,
    RenewOnly,
}

impl Mode {
    fn may_renew(self, auto_renew: bool) -> bool {
        matches!(self, Self::Manual | Self::Preflight) || auto_renew
    }
}

pub(crate) async fn refresh_locked(
    state: &crate::service::AppState,
    id: &str,
    mode: Mode,
) -> Result<(), String> {
    let _query = state.maintenance.query(id).await;
    let (account, secret) = {
        let store = state.store.lock().map_err(|_| STORE_UNAVAILABLE)?;
        let account = store.get_account(id).ok_or(REMOVED)?;
        if account.auth_mode != "oauth" {
            return match mode {
                Mode::Preflight | Mode::RenewOnly => Ok(()),
                _ => Err("该账户不支持同步 OAuth 额度。".into()),
            };
        }
        if mode == Mode::RenewOnly && !store.settings.auto_renew_tokens {
            return Ok(());
        }
        if account_needs_relogin(&account) {
            return Err(REAUTHORIZE.into());
        }
        let secret = store.decrypt_secret(&account);
        (account, secret)
    };
    let mut job = Job {
        store: &state.store,
        account,
        encrypt: VaultStore::encrypt_secret,
    };
    match secret {
        Ok(secret) => job.run(&OpenAIClient, mode, secret).await,
        Err(_) => job.fail("unknown", "无法读取账户的加密凭证，请检查本机安全存储。"),
    }
}

// The test adapter never constructs a network client or reads the system proxy.
trait Api {
    async fn renew(&self, grant: &str) -> Result<TokenRefreshResult, OpenAiError>;
    async fn usage(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError>;
    async fn subscription(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError>;
    async fn reset_credits(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError>;
}

impl Api for OpenAIClient {
    async fn renew(&self, grant: &str) -> Result<TokenRefreshResult, OpenAiError> {
        self.refresh_tokens(grant).await
    }

    async fn usage(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        self.fetch_usage(tokens).await
    }

    async fn subscription(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        self.fetch_accounts_check(tokens).await
    }

    async fn reset_credits(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        self.fetch_reset_credits(tokens).await
    }
}

fn subscription_due(snapshot: Option<&SubscriptionSnapshot>, now: i64) -> bool {
    let Some(sub) = snapshot else { return true };
    let Some(checked) = util::parse_iso_ms(Some(&sub.checked_at)) else { return true };
    // Check once when crossing a billing boundary, not on every poll of an expired plan.
    !(0..SUBSCRIPTION_TTL_MS).contains(&(now - checked))
        || util::parse_iso_ms(sub.expires_at.as_deref()).is_some_and(|end| checked < end && end <= now)
}

fn recently_renewed(account: &StoredAccount, now: i64) -> bool {
    util::parse_iso_ms(account.last_refreshed_at.as_deref())
        .is_some_and(|last| (0..RENEW_AHEAD_MS).contains(&(now - last)))
}

fn usable_grant(secret: &SecretPayload, now: i64) -> Option<&str> {
    let grant = secret.refresh_token.as_deref()?.trim();
    if grant.is_empty() || jwt::token_expiry_ms(Some(grant)).is_some_and(|exp| exp <= now) {
        return None;
    }
    Some(grant)
}

struct Job<'a> {
    store: &'a Mutex<VaultStore>,
    account: StoredAccount,
    encrypt: fn(&VaultStore, &SecretPayload) -> Result<String, String>,
}

impl<'a> Job<'a> {
    // Credential ciphertext is the revision, not updated_at: editing a label must not
    // invalidate a refresh. Compare and patch under the same short-lived store lock.
    fn current<'s>(&self, store: &'s VaultStore) -> Result<&'s StoredAccount, String> {
        let current = store.accounts.iter().find(|a| a.id == self.account.id).ok_or(REMOVED)?;
        if current.auth_mode != "oauth"
            || current.space_id != self.account.space_id
            || current.account_id != self.account.account_id
            || current.secret_cipher != self.account.secret_cipher
        {
            return Err("账户凭证已更换，本次刷新结果已丢弃。".into());
        }
        Ok(current)
    }

    fn checked_store(&self) -> Result<MutexGuard<'a, VaultStore>, String> {
        let store = self.store.lock().map_err(|_| STORE_UNAVAILABLE)?;
        self.current(&store)?;
        Ok(store)
    }

    fn commit(&mut self, patch: AccountPatch) -> Result<(), String> {
        let mut store = self.checked_store()?;
        self.account = store.update_account(&self.account.id, patch)
            .map_err(|_| "无法保存账户更新，请检查保险库和可用磁盘空间。")?;
        Ok(())
    }

    fn fail(&mut self, code: &str, message: &str) -> Result<(), String> {
        self.commit(AccountPatch {
            status: Some(if code == "auth" { "reauth" } else { "error" }.into()),
            status_code: Some(Some(code.into())),
            status_message: Some(Some(message.into())),
            ..Default::default()
        })?;
        Err(message.into())
    }

    fn api_failure(&mut self, error: OpenAiError) -> Result<(), String> {
        // No upstream body, reqwest URL, credential or filesystem error reaches the UI.
        match error.code.as_str() {
            "auth" => self.fail("auth", REAUTHORIZE),
            "permission" => self.fail("permission", "当前账户无权访问该接口（HTTP 403）。"),
            "timeout" => self.fail("network", "连接 OpenAI 超时，请稍后重试。"),
            "network" => self.fail("network", "无法连接 OpenAI，请检查网络或系统代理。"),
            "rate_limit" => self.fail("rate_limit", "请求过于频繁（HTTP 429），请稍后重试。"),
            "server" => self.fail("server", "OpenAI 服务暂时不可用，请稍后重试。"),
            _ => self.fail("unknown", "OpenAI 接口返回异常，请稍后重试。"),
        }
    }

    async fn rotate(&mut self, api: &impl Api, secret: &mut SecretPayload) -> Result<(), String> {
        let previous = &*secret;
        let Some(grant) = usable_grant(previous, util::now_ms()) else {
            return self.fail("auth", REAUTHORIZE);
        };
        let result = match api.renew(grant).await {
            Ok(result) => result,
            Err(err) => return self.api_failure(err),
        };
        let mut renewed = previous.clone();
        renewed.access_token = Some(result.access_token);
        if result.refresh_token.is_some() {
            renewed.refresh_token = result.refresh_token;
        }
        if result.id_token.is_some() {
            renewed.id_token = result.id_token;
        }
        let meta = credential::describe_payload(&renewed, "oauth");
        // An ID token's expiry does not describe the lifetime of an opaque access token.
        let now = util::now_ms();
        let expires = jwt::token_expiry_ms(renewed.access_token.as_deref())
            .or_else(|| result.expires_in.map(|secs| now + i64::from(secs) * 1000));
        let cipher = {
            let store = self.checked_store()?;
            (self.encrypt)(&store, &renewed)
        };
        let Ok(cipher) = cipher else {
            return self.fail("unknown", "无法加密保存已续期的凭证，请检查本机安全存储。");
        };
        // Persist immediately: a grant can be single-use. Do not await usage or billing first.
        self.commit(AccountPatch {
            secret_cipher: Some(cipher),
            token_hint: Some(meta.token_hint),
            has_refresh_token: Some(meta.has_refresh_token),
            token_expires_at: Some(expires.map(util::date_from_ms)),
            last_refreshed_at: Some(Some(util::date_from_ms(now))),
            email: meta.email.map(Some),
            name: meta.name.map(Some),
            user_id: meta.user_id.map(Some),
            account_id: meta.account_id.map(Some),
            ..Default::default()
        })?;
        // Active-account integration point: previous and &renewed are available here,
        // the vault commit succeeded, and no store guard is held. Keep a matching
        // local Codex login in lockstep so a rotated grant is never replayed by Codex.
        let _ = crate::login::sync_rotation(previous, &renewed);
        *secret = renewed;
        Ok(())
    }

    fn tokens(&self, secret: &SecretPayload) -> AuthTokens {
        AuthTokens {
            access_token: secret.access_token.clone().unwrap_or_default(),
            account_id: self.account.account_id.clone().or_else(|| secret.account_id.clone()),
        }
    }

    async fn run(&mut self, api: &impl Api, mode: Mode, mut secret: SecretPayload) -> Result<(), String> {
        let may_renew = mode.may_renew(self.checked_store()?.settings.auto_renew_tokens);
        if mode == Mode::RenewOnly && !may_renew {
            return Ok(());
        }
        let now = util::now_ms();
        let access = secret.access_token.as_deref().filter(|s| !s.trim().is_empty());
        let expiry = jwt::token_expiry_ms(access)
            .or_else(|| util::parse_iso_ms(self.account.token_expires_at.as_deref()));
        let expired = access.is_none() || expiry.is_some_and(|exp| exp <= now);
        let near = expiry.is_some_and(|exp| exp <= now + RENEW_AHEAD_MS);
        let has_grant = usable_grant(&secret, now).is_some();
        // Don't rotate a short-lived, just-issued access token on every maintenance tick.
        let renew_first = may_renew && has_grant
            && (expired || (near && !recently_renewed(&self.account, now)));
        if renew_first {
            self.rotate(api, &mut secret).await?;
        } else if expired {
            return if has_grant {
                self.fail("unknown", RENEW_DISABLED)
            } else {
                self.fail("auth", REAUTHORIZE)
            };
        }
        if mode == Mode::RenewOnly {
            return Ok(());
        }

        let mut tokens = self.tokens(&secret);
        let mut usage = api.usage(&tokens).await;
        // Only a real usage HTTP 401 permits a retry, and the proactive attempt
        // consumes the same one-rotation budget. Re-check settings and revision first.
        if matches!(&usage, Err(err) if err.status == Some(401)) && !renew_first && has_grant {
            if !mode.may_renew(self.checked_store()?.settings.auto_renew_tokens) {
                return self.fail("unknown", RENEW_DISABLED);
            }
            self.rotate(api, &mut secret).await?;
            tokens = self.tokens(&secret);
            usage = api.usage(&tokens).await;
        }
        let raw = match usage {
            Ok(raw) => raw,
            Err(err) => return self.api_failure(err),
        };
        let fetched_at = util::now_iso();
        let Ok(snapshot) = quota::normalize_usage_response(&raw, &fetched_at) else {
            return self.fail("unknown", INVALID_USAGE);
        };
        // The shared parser also accepts a plan alone. That is not a quota reading.
        let has_balance = snapshot.credits.as_ref().is_some_and(|c| c.unlimited || c.balance.is_some());
        if raw.get("error").is_some_and(|v| !v.is_null())
            || (!snapshot.limit_reached && !has_balance && util::all_windows(&snapshot).is_empty())
        {
            return self.fail("unknown", INVALID_USAGE);
        }
        let history_primary = snapshot.primary.as_ref().map(|w| w.remaining_percent);
        let history_secondary = snapshot.secondary.as_ref().map(|w| w.remaining_percent);
        let history_at = fetched_at.clone();
        let data_dir = self.checked_store()?.data_dir.clone();
        let mut patch = AccountPatch {
            plan_type: snapshot.plan_type.clone().map(Some),
            quota: Some(Some(snapshot)),
            last_synced_at: Some(Some(fetched_at)),
            status: Some("ok".into()),
            status_message: Some(None),
            status_code: Some(None),
            ..Default::default()
        };
        if mode != Mode::Preflight && self.should_check_subscription()? {
            if let Ok(raw) = api.subscription(&tokens).await {
                let parsed = quota::parse_account_check(&raw, tokens.account_id.as_deref(), &util::now_iso());
                if let Some(sub) = parsed.subscription {
                    patch.subscription = Some(Some(sub));
                    patch.plan_type = parsed.plan_type.map(Some).or(patch.plan_type);
                }
            }
        }
        // Reset credits are an optional extra: a failed or malformed response
        // keeps the previously cached snapshot instead of failing the refresh.
        if mode != Mode::Preflight && self.should_fetch_reset_credits()? {
            if let Ok(raw) = api.reset_credits(&tokens).await {
                if let Ok(parsed) = quota::normalize_reset_credits(&raw, &util::now_iso()) {
                    patch.reset_credits = Some(Some(parsed));
                }
            }
        }
        self.commit(patch)?;
        crate::quota_history::record(
            &data_dir,
            &self.account.id,
            &history_at,
            history_primary,
            history_secondary,
        );
        Ok(())
    }

    fn should_check_subscription(&self) -> Result<bool, String> {
        let store = self.store.lock().map_err(|_| STORE_UNAVAILABLE)?;
        let current = self.current(&store)?;
        Ok(store.settings.auto_check_subscription
            && subscription_due(current.subscription.as_ref(), util::now_ms()))
    }

    fn should_fetch_reset_credits(&self) -> Result<bool, String> {
        let store = self.store.lock().map_err(|_| STORE_UNAVAILABLE)?;
        let current = self.current(&store)?;
        let Some(snapshot) = current.reset_credits.as_ref() else { return Ok(true) };
        let Some(checked) = util::parse_iso_ms(Some(&snapshot.fetched_at)) else { return Ok(true) };
        Ok(!(0..RESET_CREDITS_TTL_MS).contains(&(util::now_ms() - checked)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{cell::RefCell, collections::VecDeque, fs, path::PathBuf};

    const LAST_SYNC: &str = "2020-01-01T00:00:00.000Z";

    enum Reply {
        Renew,
        Denied(OpenAiError),
        Usage(Result<Value, OpenAiError>),
        Billing(Result<Value, OpenAiError>),
    }

    fn usage(used: u8) -> Value {
        json!({"rate_limit": {"primary_window": {"used_percent": used}}})
    }

    fn secret() -> SecretPayload {
        SecretPayload {
            access_token: Some("opaque".into()),
            refresh_token: Some("grant".into()),
            id_token: Some("original-id".into()),
            ..Default::default()
        }
    }

    // Real store patches in a new isolated directory. No AppState::new, OS keystore,
    // proxy discovery, Codex files, network connections or subprocesses.
    struct Fixture {
        path: PathBuf,
        store: Mutex<VaultStore>,
        replies: RefCell<VecDeque<Reply>>,
        on_call: fn(&mut VaultStore),
    }

    impl Fixture {
        fn new(replies: Vec<Reply>) -> Self {
            let path = std::env::temp_dir().join(format!("vault-refresh-{}", util::new_uuid()));
            fs::create_dir(&path).unwrap();
            let mut store = VaultStore::new(&path);
            store.accounts.push(StoredAccount {
                id: "test".into(),
                space_id: "SP-TEST".into(),
                secret_cipher: Some("old-cipher".into()),
                status: "ok".into(),
                last_synced_at: Some(LAST_SYNC.into()),
                quota: Some(quota::normalize_usage_response(&usage(42), LAST_SYNC).unwrap()),
                ..Default::default()
            });
            Self {
                path,
                store: Mutex::new(store),
                replies: RefCell::new(replies.into()),
                on_call: |_| {},
            }
        }

        fn job(&self) -> Job<'_> {
            Job {
                store: &self.store,
                account: self.account(),
                encrypt: |_, secret| {
                    assert_eq!(secret.access_token.as_deref(), Some("issued"));
                    assert_eq!(secret.refresh_token.as_deref(), Some("rotated"));
                    assert_eq!(secret.id_token.as_deref(), Some("original-id"));
                    Ok("new-cipher".into())
                },
            }
        }

        fn account(&self) -> StoredAccount {
            self.store.try_lock().unwrap().get_account("test").unwrap()
        }

        fn near_expiry(&self) {
            self.store.lock().unwrap().accounts[0].token_expires_at =
                Some(util::date_from_ms(util::now_ms() + RENEW_AHEAD_MS - 1000));
        }

        fn next(&self) -> Reply {
            let mut store = self.store.try_lock().expect("store guard held across request");
            (self.on_call)(&mut store);
            self.replies.borrow_mut().pop_front().expect("unexpected request")
        }

        async fn run(&self, mode: Mode) -> Result<(), String> {
            let result = self.job().run(self, mode, secret()).await;
            assert!(self.replies.borrow().is_empty());
            result
        }

        fn assert_cached(&self) {
            let a = self.account();
            assert_eq!(a.last_synced_at.as_deref(), Some(LAST_SYNC));
            let cached = a.quota.unwrap();
            assert_eq!(cached.fetched_at, LAST_SYNC);
            assert_eq!(cached.primary.unwrap().used_percent, 42.0);
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    impl Api for Fixture {
        async fn renew(&self, grant: &str) -> Result<TokenRefreshResult, OpenAiError> {
            assert_eq!(grant, "grant");
            match self.next() {
                Reply::Renew => Ok(TokenRefreshResult {
                    access_token: "issued".into(),
                    refresh_token: Some("rotated".into()),
                    expires_in: Some(120),
                    ..Default::default()
                }),
                Reply::Denied(err) => Err(err),
                _ => panic!("unexpected renewal"),
            }
        }

        async fn usage(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
            if self.account().last_refreshed_at.is_some() {
                assert_eq!(tokens.access_token, "issued");
                let path = self.path.join("spaces/SP-TEST/credential.enc");
                assert_eq!(fs::read_to_string(path).unwrap(), "new-cipher");
            }
            let Reply::Usage(result) = self.next() else { panic!("unexpected usage request") };
            result
        }

        async fn subscription(&self, _: &AuthTokens) -> Result<Value, OpenAiError> {
            let Reply::Billing(result) = self.next() else { panic!("unexpected billing request") };
            result
        }

        async fn reset_credits(&self, _: &AuthTokens) -> Result<Value, OpenAiError> {
            // Optional extra; tests do not model it, so keep the cached value.
            Err(OpenAiError::http(404))
        }
    }

    #[tokio::test]
    async fn usage_401_retries_once_and_keeps_rotation_on_failure() {
        for (status, code) in [(401, "auth"), (403, "permission"), (429, "rate_limit"), (503, "server")] {
            let f = Fixture::new(vec![
                Reply::Usage(Err(OpenAiError::http(401))),
                Reply::Renew,
                Reply::Usage(Err(OpenAiError::http(status))),
            ]);
            assert!(f.run(Mode::Manual).await.is_err());
            let a = f.account();
            assert_eq!(a.status, if status == 401 { "reauth" } else { "error" });
            assert_eq!(a.status_code.as_deref(), Some(code));
            assert_eq!(a.secret_cipher.as_deref(), Some("new-cipher"));
            assert!(a.last_refreshed_at.is_some());
            f.assert_cached();
        }
    }

    #[tokio::test]
    async fn recovery_requires_a_grant_and_only_success_advances_sync_time() {
        let f = Fixture::new(vec![Reply::Usage(Err(OpenAiError::http(401)))]);
        let no_grant = SecretPayload { refresh_token: Some(" ".into()), ..secret() };
        assert!(f.job().run(&f, Mode::Manual, no_grant).await.is_err());
        assert_eq!(f.account().status, "reauth");
        f.assert_cached();

        let f = Fixture::new(vec![
            Reply::Usage(Err(OpenAiError::http(401))),
            Reply::Renew,
            Reply::Usage(Ok(usage(0))),
        ]);
        f.run(Mode::Preflight).await.unwrap();
        let a = f.account();
        assert_eq!(a.status, "ok");
        assert_ne!(a.last_synced_at.as_deref(), Some(LAST_SYNC));
        assert_eq!(a.quota.unwrap().primary.unwrap().used_percent, 0.0);
    }

    #[test]
    fn a_billing_boundary_invalidates_a_fresh_snapshot_only_once() {
        let now = util::parse_iso_ms(Some(LAST_SYNC)).unwrap();
        let mut snapshot = SubscriptionSnapshot {
            checked_at: util::date_from_ms(now - 1000),
            expires_at: Some(LAST_SYNC.into()),
            ..Default::default()
        };
        assert!(subscription_due(Some(&snapshot), now));
        snapshot.checked_at = LAST_SYNC.into();
        assert!(!subscription_due(Some(&snapshot), now + 1000));
        assert!(subscription_due(Some(&snapshot), now + SUBSCRIPTION_TTL_MS));
    }

    #[tokio::test]
    async fn preemptive_renewal_consumes_retry_and_preflight_skips_billing() {
        for mode in [Mode::Manual, Mode::Preflight] {
            let f = Fixture::new(vec![Reply::Renew, Reply::Usage(Err(OpenAiError::http(401)))]);
            f.near_expiry();
            f.store.lock().unwrap().settings.auto_renew_tokens = false;
            assert!(f.run(mode).await.is_err());
            assert_eq!(f.account().status, "reauth");
        }
        let f = Fixture::new(vec![Reply::Usage(Ok(usage(25)))]);
        f.run(Mode::Preflight).await.unwrap();
        let a = f.account();
        assert_eq!(a.status, "ok");
        assert_eq!(a.last_synced_at, Some(a.quota.unwrap().fetched_at));
    }

    #[tokio::test]
    async fn renew_only_requires_near_expiry_and_does_not_loop_or_fetch_quota() {
        let f = Fixture::new(vec![]);
        f.run(Mode::RenewOnly).await.unwrap(); // opaque with no known expiry
        f.near_expiry();
        f.store.lock().unwrap().settings.auto_renew_tokens = false;
        f.run(Mode::RenewOnly).await.unwrap();
        f.store.lock().unwrap().settings.auto_renew_tokens = true;
        f.replies.borrow_mut().push_back(Reply::Renew);
        f.run(Mode::RenewOnly).await.unwrap();
        assert!(f.account().token_expires_at.is_some());
        let issued = SecretPayload {
            access_token: Some("issued".into()),
            refresh_token: Some("rotated".into()),
            ..secret()
        };
        f.job().run(&f, Mode::RenewOnly, issued).await.unwrap();
        f.assert_cached();
    }

    #[tokio::test]
    async fn disabled_background_renewal_does_not_consume_grant_or_require_relogin() {
        let f = Fixture::new(vec![Reply::Usage(Err(OpenAiError::http(401)))]);
        f.near_expiry();
        f.store.lock().unwrap().settings.auto_renew_tokens = false;
        assert_eq!(f.run(Mode::Background).await.unwrap_err(), RENEW_DISABLED);
        assert!(!account_needs_relogin(&f.account()));
        f.assert_cached();
    }

    #[tokio::test]
    async fn renewal_error_is_not_masked_by_using_old_access() {
        for (status, code) in [
            (400, "unknown"), (401, "auth"), (403, "permission"),
            (408, "network"), (429, "rate_limit"), (502, "server"),
        ] {
            let mut err = OpenAiError::http(status);
            err.message = "private".into();
            let f = Fixture::new(vec![Reply::Denied(err)]);
            f.near_expiry();
            assert!(!f.run(Mode::Manual).await.unwrap_err().contains("private"));
            let a = f.account();
            assert_eq!(a.status_code.as_deref(), Some(code));
            assert_eq!(account_needs_relogin(&a), code == "auth");
            assert!(a.last_refreshed_at.is_none());
            f.assert_cached();
        }
    }

    #[tokio::test]
    async fn encryption_failure_stops_before_usage_and_is_redacted() {
        let f = Fixture::new(vec![Reply::Renew]);
        f.near_expiry();
        let mut job = f.job();
        job.encrypt = |_, _| Err("private".into());
        let err = job.run(&f, Mode::Manual, secret()).await.unwrap_err();
        assert!(!err.contains("private"));
        assert_eq!(f.account().status_code.as_deref(), Some("unknown"));
        assert_eq!(f.account().secret_cipher.as_deref(), Some("old-cipher"));
        f.assert_cached();
    }

    #[tokio::test]
    async fn malformed_quota_is_not_a_sync_and_does_not_echo_body() {
        for body in [
            json!({"plan_type":"free"}),
            json!({"rate_limit":{}}),
            json!({"credits":{"has_credits":true}}),
            json!({"error":"private"}),
        ] {
            let f = Fixture::new(vec![Reply::Usage(Ok(body))]);
            assert_eq!(f.run(Mode::Manual).await.unwrap_err(), INVALID_USAGE);
            assert_eq!(f.account().status_code.as_deref(), Some("unknown"));
            f.assert_cached();
        }
    }

    #[tokio::test]
    async fn subscription_is_optional_and_cached() {
        let f = Fixture::new(vec![Reply::Usage(Ok(usage(20)))]);
        f.store.lock().unwrap().settings.auto_check_subscription = false;
        f.run(Mode::Manual).await.unwrap();
        f.store.lock().unwrap().settings.auto_check_subscription = true;
        f.replies.borrow_mut().extend([
            Reply::Usage(Ok(usage(21))),
            Reply::Billing(Ok(json!({"plan_type":"plus"}))),
        ]);
        f.run(Mode::Background).await.unwrap();
        assert_eq!(f.account().plan_type.as_deref(), Some("plus"));
        f.replies.borrow_mut().push_back(Reply::Usage(Ok(usage(22))));
        f.run(Mode::Manual).await.unwrap();
        f.store.lock().unwrap().accounts[0].subscription.as_mut().unwrap().checked_at = LAST_SYNC.into();
        f.replies.borrow_mut().extend([
            Reply::Usage(Ok(usage(23))),
            Reply::Billing(Err(OpenAiError::http(401))),
        ]);
        f.run(Mode::Manual).await.unwrap();
        let a = f.account();
        assert_eq!(a.status, "ok");
        assert_eq!(a.subscription.unwrap().checked_at, LAST_SYNC);
        assert_eq!(a.quota.unwrap().primary.unwrap().used_percent, 23.0);
    }

    #[tokio::test]
    async fn late_results_preserve_edits_and_never_overwrite_replacement_or_deletion() {
        let mut f = Fixture::new(vec![Reply::Usage(Ok(usage(1)))]);
        f.on_call = |store| store.accounts[0].note = "edited".into();
        f.run(Mode::Preflight).await.unwrap();
        assert_eq!(f.account().note, "edited");

        let mut f = Fixture::new(vec![Reply::Renew]);
        f.near_expiry();
        f.on_call = |store| store.accounts[0].secret_cipher = Some("replacement".into());
        assert!(f.run(Mode::Manual).await.is_err());
        assert_eq!(f.account().secret_cipher.as_deref(), Some("replacement"));
        f.assert_cached();

        let mut f = Fixture::new(vec![Reply::Usage(Err(OpenAiError::http(401)))]);
        f.on_call = |store| store.accounts.clear();
        assert_eq!(f.run(Mode::Manual).await.unwrap_err(), REMOVED);
        assert!(f.store.lock().unwrap().accounts.is_empty());
    }
}
