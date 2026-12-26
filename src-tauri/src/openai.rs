use crate::netutil::detect_system_proxy;
use serde_json::Value;
use std::time::Duration;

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
    fn with_status(mut self, status: u16) -> Self {
        self.status = Some(status);
        self
    }
}

impl std::fmt::Display for OpenAiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

#[derive(Debug, Clone, Default)]
pub struct AuthTokens {
    pub access_token: String,
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct TokenRefreshResult {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
}

fn trim_base(v: &str) -> String {
    v.trim_end_matches('/').to_string()
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| default.to_string())
}

fn user_agent() -> String {
    let os = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
    let arch = if cfg!(target_arch = "x86_64") { "x64" } else if cfg!(target_arch = "aarch64") { "arm64" } else { "ia32" };
    format!("codex_cli_rs/0.110.0 (CodexVault/2.0.0; {}; {})", os, arch)
}

fn build_client() -> Result<reqwest::Client, OpenAiError> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_millis(DEFAULT_TIMEOUT_MS))
        .no_proxy();
    if let Some(info) = detect_system_proxy() {
        if let Ok(proxy) = reqwest::Proxy::all(&info.url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build().map_err(|e| OpenAiError::new(format!("Network request failed: {}", e), "network"))
}

fn map_reqwest_error(err: reqwest::Error) -> OpenAiError {
    if err.is_timeout() {
        return OpenAiError::new(format!("Request timed out after {}ms", DEFAULT_TIMEOUT_MS), "timeout");
    }
    let mut e = OpenAiError::new(format!("Network request failed: {}", err), "network");
    if let Some(status) = err.status() {
        e.status = Some(status.as_u16());
    }
    e
}

fn auth_headers(tokens: &AuthTokens) -> Vec<(String, String)> {
    let mut headers = vec![
        ("Authorization".into(), format!("Bearer {}", tokens.access_token)),
        ("Accept".into(), "application/json".into()),
        ("User-Agent".into(), user_agent()),
        ("originator".into(), "codex_cli_rs".into()),
        ("Cache-Control".into(), "no-cache".into()),
    ];
    if let Some(acc) = &tokens.account_id {
        if !acc.is_empty() {
            headers.push(("ChatGPT-Account-Id".into(), acc.clone()));
        }
    }
    headers
}

fn parse_json(status: u16, text: &str) -> Result<Value, OpenAiError> {
    if text.trim().is_empty() {
        return Ok(Value::Object(Default::default()));
    }
    serde_json::from_str(text).map_err(|_| OpenAiError::new("Upstream response is not valid JSON", "format").with_status(status))
}

fn snippet_from(body: &Value) -> String {
    let snippet = if let Some(obj) = body.as_object() {
        let mut value: Option<String> = None;
        if let Some(v) = obj.get("error_description").filter(|v| !v.is_null()) {
            value = Some(match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            });
        }
        if value.is_none() {
            if let Some(err) = obj.get("error").filter(|v| !v.is_null()) {
                value = Some(match err {
                    Value::Object(e) => e
                        .get("message")
                        .or_else(|| e.get("code"))
                        .map(|v| match v {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        })
                        .unwrap_or_else(|| err.to_string()),
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            }
        }
        if value.is_none() {
            if let Some(v) = obj.get("detail").filter(|v| !v.is_null()) {
                value = Some(match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            }
        }
        if value.is_none() {
            if let Some(v) = obj.get("message").filter(|v| !v.is_null()) {
                value = Some(match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            }
        }
        value.unwrap_or_default()
    } else {
        String::new()
    };
    snippet.chars().take(160).collect()
}

fn throw_for_status(status: u16, body: &Value, label: &str) -> OpenAiError {
    let snippet = snippet_from(body);
    if status == 401 || status == 403 {
        return OpenAiError::new(format!("{} rejected the credential (HTTP {})", label, status), "auth").with_status(status);
    }
    if status == 429 {
        return OpenAiError::new(format!("{} rate limited (HTTP 429)", label), "rate_limit").with_status(status);
    }
    if status >= 500 {
        return OpenAiError::new(format!("{} is temporarily unavailable (HTTP {})", label, status), "server").with_status(status);
    }
    OpenAiError::new(
        format!("{} returned HTTP {}{}", label, status, if snippet.is_empty() { String::new() } else { format!(": {}", snippet) }),
        "http",
    )
    .with_status(status)
}

async fn get_json(url: &str, headers: Vec<(String, String)>, label: &str) -> Result<Value, OpenAiError> {
    let client = build_client()?;
    let mut req = client.get(url);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let resp = req.send().await.map_err(map_reqwest_error)?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(map_reqwest_error)?;
    let json = parse_json(status, &text)?;
    if !(200..300).contains(&status) {
        return Err(throw_for_status(status, &json, label));
    }
    Ok(json)
}

pub struct OpenAIClient;

impl OpenAIClient {
    pub fn refresh_tokens(&self, refresh_token: &str) -> impl std::future::Future<Output = Result<TokenRefreshResult, OpenAiError>> + Send {
        let refresh_token = refresh_token.to_string();
        async move {
            let auth_base = trim_base(&env_or("CODEXVAULT_AUTH_BASE_URL", "https://auth.openai.com"));
            let client_id = env_or("CODEXVAULT_OAUTH_CLIENT_ID", DEFAULT_CLIENT_ID);
            let client = build_client()?;
            let resp = client
                .post(format!("{}/oauth/token", auth_base))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .header("User-Agent", user_agent())
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("client_id", client_id.as_str()),
                    ("refresh_token", refresh_token.as_str()),
                ])
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status().as_u16();
            let text = resp.text().await.map_err(map_reqwest_error)?;
            let json = parse_json(status, &text)?;
            if !(200..300).contains(&status) {
                let oauth_error = json.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
                if matches!(status, 400 | 401 | 403) {
                    let mut err = OpenAiError::new(
                        format!(
                            "Token refresh rejected (HTTP {}{})",
                            status,
                            oauth_error.as_ref().map(|e| format!(": {}", e)).unwrap_or_default()
                        ),
                        "auth",
                    )
                    .with_status(status);
                    err.oauth_error = oauth_error;
                    err.refresh_stage = true;
                    return Err(err);
                }
                return Err(throw_for_status(status, &json, "OAuth token endpoint"));
            }
            let access = json.get("access_token").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
            let access = match access {
                Some(a) => a.to_string(),
                None => {
                    let mut err = OpenAiError::new("Token refresh response did not include access_token", "format");
                    err.refresh_stage = true;
                    return Err(err);
                }
            };
            let mut out = TokenRefreshResult {
                access_token: access,
                ..Default::default()
            };
            if let Some(r) = json.get("refresh_token").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                out.refresh_token = Some(r.to_string());
            }
            if let Some(i) = json.get("id_token").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                out.id_token = Some(i.to_string());
            }
            Ok(out)
        }
    }

    pub async fn fetch_usage(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        let base = trim_base(&env_or("CODEXVAULT_CHATGPT_BASE_URL", "https://chatgpt.com"));
        get_json(
            &format!("{}/backend-api/wham/usage", base),
            auth_headers(tokens),
            "Codex usage endpoint",
        )
        .await
    }

    pub async fn fetch_accounts_check(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        let base = trim_base(&env_or("CODEXVAULT_CHATGPT_BASE_URL", "https://chatgpt.com"));
        get_json(
            &format!("{}/backend-api/accounts/check/v4-2023-04-27", base),
            auth_headers(tokens),
            "ChatGPT accounts endpoint",
        )
        .await
    }

    pub async fn fetch_reset_credits(&self, tokens: &AuthTokens) -> Result<Value, OpenAiError> {
        let base = trim_base(&env_or("CODEXVAULT_CHATGPT_BASE_URL", "https://chatgpt.com"));
        get_json(
            &format!("{}/backend-api/wham/rate-limit-reset-credits", base),
            auth_headers(tokens),
            "Codex reset-credit endpoint",
        )
        .await
    }
}
