use crate::jwt::{extract_token_identity, normalize_plan, token_expiry_ms, token_hint};
use crate::model::{LoginSecret, SecretPayload};
use crate::util::{now_ms, pick_string};
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct ParsedCredential {
    pub payload: SecretPayload,
    pub auth_mode: String,
    pub last_refresh: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct CredentialMetadata {
    pub auth_mode: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub account_id: Option<String>,
    pub plan_type: Option<String>,
    pub user_id: Option<String>,
    pub token_hint: String,
    pub token_expires_at: Option<String>,
    pub has_refresh_token: bool,
    pub subscription_start_at: Option<String>,
    pub subscription_active_until: Option<String>,
    pub subscription_checked_at: Option<String>,
}

fn clean_token(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn clean_account_id(v: Option<&Value>) -> Option<String> {
    let raw = clean_token(v)?;
    if raw.chars().count() > 256 {
        None
    } else {
        Some(raw)
    }
}

fn child<'a>(root: &'a Value, key: &str) -> Option<&'a Value> {
    root.get(key).filter(|v| v.is_object())
}

fn pick<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    match a {
        Some(Value::Null) | None => b,
        Some(v) => Some(v),
    }
}

pub fn parse_auth_json(raw: &str) -> Result<ParsedCredential, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("凭证内容为空，请粘贴 auth.json 或选择文件。".into());
    }
    if text.len() > 1_000_000 {
        return Err("凭证文件过大（超过 1 MB），已拒绝读取。".into());
    }
    let root: Value = serde_json::from_str(text)
        .map_err(|_| "不是有效的 JSON，请检查是否完整复制了 auth.json。".to_string())?;
    if !root.is_object() {
        return Err("凭证格式无效：根节点应为 JSON 对象。".into());
    }
    let nested = child(&root, "tokens")
        .or_else(|| child(&root, "auth").and_then(|a| child(a, "tokens")))
        .unwrap_or(&Value::Null);

    let access_token = clean_token(pick(nested.get("access_token"), root.get("access_token")));
    let refresh_token = clean_token(pick(nested.get("refresh_token"), root.get("refresh_token")));
    let id_token = clean_token(pick(nested.get("id_token"), root.get("id_token")));
    let account_id = clean_account_id(pick(nested.get("account_id"), root.get("account_id")));
    let api_key = clean_token(
        root.get("OPENAI_API_KEY")
            .filter(|v| !v.is_null())
            .or_else(|| nested.get("api_key").filter(|v| !v.is_null()))
            .or_else(|| root.get("api_key").filter(|v| !v.is_null())),
    );
    let last_refresh_raw = match root.get("last_refresh") {
        Some(Value::Null) | None => nested.get("last_refresh"),
        Some(v) => Some(v),
    };
    let last_refresh = last_refresh_raw
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if access_token.is_none() && api_key.is_none() {
        return Err("未找到 OAuth 访问令牌（tokens.access_token）或 API Key（OPENAI_API_KEY）。请确认这是 Codex 的 auth.json。".into());
    }

    let mut payload = SecretPayload::default();
    if let Some(access) = access_token {
        payload.access_token = Some(access);
        payload.refresh_token = refresh_token;
        payload.id_token = id_token;
        payload.account_id = account_id;
        return Ok(ParsedCredential {
            payload,
            auth_mode: "oauth".into(),
            last_refresh,
        });
    }
    payload.api_key = api_key;
    Ok(ParsedCredential {
        payload,
        auth_mode: "api_key".into(),
        last_refresh,
    })
}

pub fn parse_manual_fields(
    access_token: &str,
    refresh_token: Option<&str>,
    id_token: Option<&str>,
    account_id: Option<&str>,
) -> Result<ParsedCredential, String> {
    let access = access_token.trim();
    if access.is_empty() {
        return Err("请填写访问令牌（Access Token）。".into());
    }
    if access.chars().count() > 100_000 {
        return Err("访问令牌过长，请检查是否粘贴了多余内容。".into());
    }
    let mut payload = SecretPayload {
        access_token: Some(access.to_string()),
        ..Default::default()
    };
    let refresh = refresh_token.map(|s| s.trim()).filter(|s| !s.is_empty());
    let id = id_token.map(|s| s.trim()).filter(|s| !s.is_empty());
    let acc = account_id
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.chars().count() <= 256);
    if let Some(r) = refresh {
        if r.chars().count() > 100_000 {
            return Err("刷新令牌过长，请检查输入。".into());
        }
        payload.refresh_token = Some(r.to_string());
    }
    if let Some(i) = id {
        payload.id_token = Some(i.to_string());
    }
    if let Some(a) = acc {
        payload.account_id = Some(a.to_string());
    }
    if refresh.is_none() && id.is_none() {
        if let Some(exp) = token_expiry_ms(Some(access)) {
            if exp < now_ms() {
                return Err("该访问令牌已经过期，且未提供刷新令牌。请提供有效的 Access Token 或同时填写 Refresh Token。".into());
            }
        }
    }
    Ok(ParsedCredential {
        payload,
        auth_mode: "oauth".into(),
        last_refresh: None,
    })
}

pub fn describe_credential(
    payload: &SecretPayload,
    auth_mode: &str,
    account_id_override: Option<&str>,
    access_token_override: Option<&str>,
    id_token_override: Option<&str>,
) -> CredentialMetadata {
    let access = access_token_override.or(payload.access_token.as_deref());
    let id = id_token_override.or(payload.id_token.as_deref());
    let acc = account_id_override.or(payload.account_id.as_deref());
    let identity = extract_token_identity(access, id, acc);
    CredentialMetadata {
        auth_mode: auth_mode.to_string(),
        email: identity.email,
        name: identity.name,
        account_id: identity.account_id,
        plan_type: identity.plan_type.and_then(|p| normalize_plan(Some(&p))),
        user_id: identity.user_id,
        token_hint: token_hint(access.or(payload.api_key.as_deref())),
        token_expires_at: identity.token_expires_at,
        has_refresh_token: payload.refresh_token.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false),
        subscription_start_at: identity.subscription_start_at,
        subscription_active_until: identity.subscription_active_until,
        subscription_checked_at: identity.subscription_checked_at,
    }
}

pub fn describe_payload(payload: &SecretPayload, auth_mode: &str) -> CredentialMetadata {
    describe_credential(payload, auth_mode, None, None, None)
}

pub fn decrypt_secret_payload(secret_cipher: Option<&str>, data_dir: &std::path::Path) -> Result<SecretPayload, String> {
    let cipher = secret_cipher.map(|s| s.trim()).filter(|s| !s.is_empty()).ok_or_else(|| {
        "未找到该账户的加密凭证，请重新添加或同步该账户。".to_string()
    })?;
    let plain = crate::dpapi::decrypt_text(data_dir, cipher)?;
    let payload: SecretPayload = serde_json::from_str(&plain).map_err(|_| "凭证密文格式异常，请重新添加该账户。".to_string())?;
    let has_any = payload.access_token.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
        || payload.api_key.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
        || payload.login.is_some();
    if !has_any {
        return Err("凭证密文格式异常，请重新添加该账户。".into());
    }
    Ok(payload)
}

pub fn display_name_of(label: Option<&str>, name: Option<&str>, email: Option<&str>) -> String {
    if let Some(l) = label {
        let t = l.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if let Some(n) = name {
        let t = n.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if let Some(e) = email {
        let t = e.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    "Codex 账户".into()
}

pub fn normalize_login_secret(raw: &Value) -> Option<LoginSecret> {
    let obj = raw.as_object()?;
    let email = pick_string(obj.get("email")).unwrap_or_default();
    let password = pick_string(obj.get("password")).unwrap_or_default();
    if (email.is_empty() || password.is_empty()) && pick_string(obj.get("totpSecret")).is_none() {
        return None;
    }
    let mut login = LoginSecret {
        email,
        password,
        ..Default::default()
    };
    if let Some(v) = obj.get("totpSecret").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        login.totp_secret = Some(v.to_string());
    }
    if let Some(n) = obj.get("totpDigits").and_then(|v| v.as_f64()) {
        if n.is_finite() && (6.0..=8.0).contains(&n) {
            login.totp_digits = Some(n.round() as u32);
        }
    }
    if let Some(n) = obj.get("totpPeriod").and_then(|v| v.as_f64()) {
        if n.is_finite() && (15.0..=120.0).contains(&n) {
            login.totp_period = Some(n.round() as u32);
        }
    }
    if let Some(a) = obj.get("totpAlgorithm").and_then(|v| v.as_str()) {
        let lower = a.to_lowercase();
        if ["sha1", "sha256", "sha512"].contains(&lower.as_str()) {
            login.totp_algorithm = Some(lower);
        }
    }
    if let Some(v) = obj.get("addedAt").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        login.added_at = Some(v.to_string());
    }
    Some(login)
}

/// Normalizes a decrypted secret object from a backup `.cvault` payload.
pub fn payload_from_value(v: &Value) -> Option<SecretPayload> {
    let obj = v.as_object()?;
    let mut p = SecretPayload::default();
    let max_len = 200_000usize;
    let field = |key: &str| -> Option<String> {
        let s = obj.get(key)?.as_str()?.trim();
        if s.is_empty() || s.chars().count() > max_len {
            None
        } else {
            Some(s.to_string())
        }
    };
    p.access_token = field("accessToken");
    p.refresh_token = field("refreshToken");
    p.id_token = field("idToken");
    p.account_id = field("accountId").filter(|s| s.chars().count() <= 256);
    p.api_key = field("apiKey");
    if let Some(login_v) = obj.get("login") {
        p.login = normalize_login_secret(login_v);
    }
    let usable = p.access_token.is_some() || p.api_key.is_some() || p.login.is_some();
    if usable {
        Some(p)
    } else {
        None
    }
}
