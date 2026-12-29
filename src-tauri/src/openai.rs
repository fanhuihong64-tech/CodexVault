use crate::netutil::detect_system_proxy;
use serde_json::Value;
use std::time::{Duration, Instant};

pub const DEFAULT_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const DEFAULT_TIMEOUT_MS: u64 = 15_000;

#[derive(Debug, Clone)]
pub struct OpenAiError {
    pub code: String,
    pub status: Option<u16>,
    pub oauth_error: Option<String>,
    pub refresh_stage: bool,
    pub message: String,
}

impl OpenAiError {
    fn new(message: impl Into<String>, code: &str) -> Self {
        Self {
            code: code.to_string(),
            status: None,
            oauth_error: None,
            refresh_stage: false,
            message: message.into(),
        }
    }

    pub(crate) fn http(status: u16) -> Self {
        let code = match status {
            401 => "auth",
            403 => "permission",
            408 => "timeout",
            429 => "rate_limit",
            500..=599 => "server",
            _ => "http",
        };
        let mut err = Self::new(format!("OpenAI request failed (HTTP {status})"), code);
        err.status = Some(status);
        err
    }
}

impl std::fmt::Display for OpenAiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

#[derive(Clone, Default)]
pub struct AuthTokens {
    pub access_token: String,
    pub account_id: Option<String>,
}

#[derive(Clone, Default)]
pub struct TokenRefreshResult {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub expires_in: Option<u32>,
}

fn trim_base(v: &str) -> String {
    v.trim_end_matches('/').to_string()
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn user_agent() -> String {
    let os = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
    let arch = if cfg!(target_arch = "x86_64") { "x64" } else if cfg!(target_arch = "aarch64") { "arm64" } else { "ia32" };
    format!("CodexVault/{} ({}; {})", env!("CARGO_PKG_VERSION"), os, arch)
}

fn build_client() -> Result<reqwest::Client, OpenAiError> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_millis(DEFAULT_TIMEOUT_MS))
        // Never replay a rotating grant or forward its form body to a redirect target.
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy();
    if let Some(info) = detect_system_proxy() {
        if let Ok(proxy) = reqwest::Proxy::all(&info.url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build().map_err(map_reqwest_error)
}

async fn client() -> Result<reqwest::Client, OpenAiError> {
    // Pool a batch of requests, but don't pin the OS proxy for the application's lifetime.
    static POOL: tokio::sync::Mutex<Option<(Instant, reqwest::Client)>> = tokio::sync::Mutex::const_new(None);
    let mut pool = POOL.lock().await;
    if let Some((created, client)) = pool.as_ref() {
        if created.elapsed() < Duration::from_secs(30) {
            return Ok(client.clone());
        }
    }
    let client = tokio::task::spawn_blocking(build_client)
        .await
        .map_err(|_| OpenAiError::new("Network client unavailable", "network"))??;
    *pool = Some((Instant::now(), client.clone()));
    Ok(client)
}

fn map_reqwest_error(err: reqwest::Error) -> OpenAiError {
    // reqwest errors can contain URLs. Never pass them or upstream messages to the UI.
    if err.is_timeout() {
        OpenAiError::new("Network request timed out", "timeout")
    } else if err.is_decode() {
        OpenAiError::new("Invalid upstream response", "format")
    } else {
        OpenAiError::new("Network request failed", "network")
    }
}

async fn get_json(path: &str, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
    let base = trim_base(&env_or("CODEXVAULT_CHATGPT_BASE_URL", "https://chatgpt.com"));
    let mut req = client().await?
        .get(format!("{base}{path}"))
        .bearer_auth(&tokens.access_token)
        .header("Accept", "application/json")
        .header("User-Agent", user_agent())
        .header("originator", "codex_cli_rs")
        .header("Cache-Control", "no-cache");
    if let Some(id) = tokens.account_id.as_deref().filter(|s| !s.is_empty()) {
        req = req.header("ChatGPT-Account-Id", id);
    }
    let start = crate::util::now_ms();
    let sent = Instant::now();
    let resp = req.send().await.map_err(map_reqwest_error)?;
    // A proxy or gateway may return HTML or no body. The HTTP status still matters.
    if !resp.status().is_success() {
        return Err(OpenAiError::http(resp.status().as_u16()));
    }
    if path == "/backend-api/wham/usage"
        && resp.url().scheme() == "https"
        && resp.url().host_str() == Some("chatgpt.com")
        && resp.headers().get("age").is_none_or(|age| age == "0")
    {
        if let Some(date) = resp.headers().get("date").and_then(|v| v.to_str().ok()) {
            crate::quota_clock::observe(start, sent, date);
        }
    }
    resp.json().await.map_err(map_reqwest_error)
}

fn rejected_grant(body: &Value) -> Option<String> {
    // Only structured, known error codes count. Descriptions can contain private data.
    let error = body.get("error");
    [error, body.pointer("/error/code"), body.pointer("/error/type"), body.get("code")]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .find(|code| matches!(code.as_str(),
            "invalid_grant" | "invalid_refresh_token" | "invalid_token"
            | "refresh_token_expired" | "refresh_token_revoked" | "refresh_token_reused"
            | "refresh_token_invalidated" | "token_revoked" | "token_expired"
        ))
}

fn parse_refresh(status: u16, bytes: &[u8]) -> Result<TokenRefreshResult, OpenAiError> {
    let body = serde_json::from_slice::<Value>(bytes).unwrap_or(Value::Null);
    if !(200..300).contains(&status) || body.get("error").is_some_and(|v| !v.is_null()) {
        let mut err = OpenAiError::http(status);
        if matches!(status, 200..=299 | 400 | 401) {
            err.oauth_error = rejected_grant(&body);
            if err.oauth_error.is_some() {
                err.code = "auth".into();
            }
        }
        return Err(err);
    }
    let token = |name: &str| {
        body.get(name)?.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
    };
    Ok(TokenRefreshResult {
        access_token: token("access_token").ok_or_else(|| OpenAiError::new("Invalid OAuth response", "format"))?,
        refresh_token: token("refresh_token"),
        id_token: token("id_token"),
        expires_in: body.get("expires_in").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()),
    })
}

pub struct OpenAIClient;

impl OpenAIClient {
    pub async fn refresh_tokens(&self, refresh_token: &str) -> Result<TokenRefreshResult, OpenAiError> {
        let result = async {
            let auth_base = trim_base(&env_or("CODEXVAULT_AUTH_BASE_URL", "https://auth.openai.com"));
            let client_id = env_or("CODEXVAULT_OAUTH_CLIENT_ID", DEFAULT_CLIENT_ID);
            let resp = client().await?
                .post(format!("{auth_base}/oauth/token"))
                .header("Accept", "application/json")
                .header("User-Agent", user_agent())
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("client_id", client_id.as_str()),
                    ("refresh_token", refresh_token),
                ])
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status();
            if !status.is_success() && status.as_u16() != 400 {
                return Err(OpenAiError::http(status.as_u16()));
            }
            let bytes = resp.bytes().await.map_err(map_reqwest_error)?;
            parse_refresh(status.as_u16(), &bytes)
        }.await;
        result.map_err(|mut err| {
            err.refresh_stage = true;
            err
        })
    }

    pub async fn fetch_usage(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        get_json("/backend-api/wham/usage", tokens).await
    }

    pub async fn fetch_accounts_check(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        get_json("/backend-api/accounts/check/v4-2023-04-27", tokens).await
    }

    pub async fn fetch_reset_credits(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        get_json("/backend-api/wham/rate-limit-reset-credits", tokens).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_rejections_require_reauthorization() {
        for (status, expected) in [
            (400, "http"), (401, "auth"), (403, "permission"),
            (408, "timeout"), (429, "rate_limit"), (503, "server"),
        ] {
            let err = parse_refresh(status, b"<html>private</html>").err().unwrap();
            assert_eq!(err.code, expected);
            assert_eq!(err.status, Some(status));
            assert!(!err.message.contains("private"));
        }
        for body in [r#"{"error":"invalid_grant"}"#, r#"{"error":{"code":"refresh_token_reused"}}"#] {
            assert_eq!(parse_refresh(400, body.as_bytes()).err().unwrap().code, "auth");
            assert_eq!(parse_refresh(503, body.as_bytes()).err().unwrap().code, "server");
        }
        let body = br#"{"error":"private","error_description":"invalid_grant: private"}"#;
        let err = parse_refresh(400, body).err().unwrap();
        assert_eq!(err.code, "http");
        assert!(!format!("{err:?}").contains("private"));
    }

    #[test]
    fn oauth_response_requires_access_and_ignores_empty_optional_tokens() {
        assert_eq!(parse_refresh(200, br#"{"access_token":" "}"#).err().unwrap().code, "format");
        let tokens = parse_refresh(200, br#"{"access_token":"new","refresh_token":" ","expires_in":600}"#).unwrap();
        assert_eq!(tokens.access_token, "new");
        assert_eq!(tokens.expires_in, Some(600));
        assert!(tokens.refresh_token.is_none());
        assert!(tokens.id_token.is_none());
    }
}
