//! Only interactive imports accept wrappers. Keep live Codex auth parsing strict.
use crate::{
    credential::{self, ParsedCredential},
    jwt,
};
use serde_json::{Map, Value};

const MANY: &str = "发现多份或相互冲突的凭证，请一次导入一个账户。";
const INVALID: &str = "凭证格式无效，请检查 JSON 是否完整。";

pub(super) fn bearer(value: &str) -> Result<&str, String> {
    let token = value.trim();
    let token = if token
        .get(..7)
        .is_some_and(|s| s.eq_ignore_ascii_case("Bearer "))
    {
        token[7..].trim()
    } else {
        token
    };
    if token.is_empty() || token.len() > 100_000 || token.chars().any(char::is_whitespace) {
        return Err("令牌为空、过长或包含多余内容。".into());
    }
    Ok(token)
}

pub(super) fn verify(p: &ParsedCredential) -> Result<(), String> {
    let secret = &p.payload;
    let access = jwt::extract_token_identity(secret.access_token.as_deref(), None, None);
    let id = jwt::extract_token_identity(None, secret.id_token.as_deref(), None);
    let differs =
        |a: &Option<String>, b: &Option<String>| matches!((a,b),(Some(a),Some(b)) if a!=b);
    // An organization ID inferred for display is not a workspace claim.
    let workspace = |token: Option<&str>| {
        let claims = jwt::decode_jwt_payload(token)?;
        claims
            .get("https://api.openai.com/auth")
            .and_then(|v| v.get("chatgpt_account_id"))
            .or_else(|| claims.get("chatgpt_account_id"))?
            .as_str()
            .map(str::to_owned)
    };
    let a = workspace(secret.access_token.as_deref());
    let b = workspace(secret.id_token.as_deref());
    if differs(&a, &b)
        || differs(&a, &secret.account_id)
        || differs(&b, &secret.account_id)
        || differs(&access.user_id, &id.user_id)
    {
        return Err("令牌与账户或工作区不匹配。".into());
    }
    Ok(())
}

pub(super) fn import_json(input: &str) -> Result<ParsedCredential, String> {
    if input.len() > 1_000_000 {
        return Err("文件超过 1 MB。".into());
    }
    let raw = input.trim().trim_start_matches('\u{feff}').trim();
    let raw = if raw.starts_with("```") {
        let (first, body) = raw.split_once('\n').ok_or(INVALID)?;
        if !matches!(first.trim().to_lowercase().as_str(), "```" | "```json") {
            return Err(INVALID.into());
        }
        body.trim_end().strip_suffix("```").ok_or(INVALID)?
    } else {
        raw
    };
    let mut node: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let mut fields = Map::new();
    for _ in 0..8 {
        match node {
            Value::Array(mut rows) if rows.len() == 1 => node = rows.pop().unwrap(),
            Value::Array(_) => return Err(MANY.into()),
            Value::String(s) => node = serde_json::from_str(&s).map_err(|_| INVALID)?,
            Value::Object(obj) => {
                let mut inner = None;
                for (k, v) in obj {
                    if v.is_null() {
                        continue;
                    }
                    let key = match k.as_str() {
                        "auth" | "auth_json" | "authJson" | "credentials" | "tokens" | "data"
                        | "accounts" => {
                            if inner.replace(v).is_some() {
                                return Err(MANY.into());
                            }
                            continue;
                        }
                        "access_token" | "accessToken" => "access_token",
                        "id_token" | "idToken" => "id_token",
                        "account_id" | "accountId" | "chatgpt_account_id" => "account_id",
                        "refresh_token" | "refreshToken" => "refresh_token",
                        "apiKey" | "api_key" | "OPENAI_API_KEY" => "api_key",
                        "last_refresh" | "lastRefresh" => "last_refresh",
                        _ => continue,
                    };
                    let value = v.as_str().ok_or(INVALID)?.trim();
                    if value.is_empty() {
                        continue;
                    }
                    let value = match key {
                        "last_refresh" => value,
                        "account_id" if value.len() > 256 => return Err(INVALID.into()),
                        _ => bearer(value)?,
                    };
                    if fields
                        .insert(key.into(), Value::String(value.into()))
                        .is_some_and(|old| old != value)
                    {
                        return Err(MANY.into());
                    }
                }
                if let Some(child) = inner {
                    node = child;
                    continue;
                }
                if fields.contains_key("api_key") && fields.contains_key("access_token") {
                    return Err(MANY.into());
                }
                let parsed = credential::parse_auth_json(&Value::Object(fields).to_string())?;
                verify(&parsed)?;
                return Ok(parsed);
            }
            _ => return Err(INVALID.into()),
        }
    }
    Err("凭证嵌套层数过多。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflicting_workspace_id_is_refused() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let jwt = format!(
            "e30.{}.sig",
            URL_SAFE_NO_PAD.encode(r#"{"chatgpt_account_id":"one"}"#)
        );
        let input = serde_json::json!({"accessToken":jwt,"accountId":"two"});
        assert!(import_json(&input.to_string()).is_err());
    }
    #[test]
    fn wrapped_credentials() {
        let src = serde_json::json!([{"data":{"accountId":"a","authJson":r#"{"tokens":{"accessToken":"Bearer test","refreshToken":"r"}}"#}}]);
        let p = import_json(&format!("\u{feff}```json\n{src}\n```")).unwrap();
        assert_eq!(p.payload.access_token.as_deref(), Some("test"));
        assert_eq!(p.payload.refresh_token.as_deref(), Some("r"));
        assert_eq!(p.payload.account_id.as_deref(), Some("a"));
        assert_eq!(
            import_json(r#"{"apiKey":"test-key"}"#).unwrap().auth_mode,
            "api_key"
        );
    }
    #[test]
    fn rejects_ambiguous_credentials_without_echo() {
        for input in [
            r#"[{"accessToken":"sensitive"},{}]"#,
            r#"{"accessToken":"sensitive","tokens":{"access_token":"other"}}"#,
            r#"{"api_key":"sensitive","access_token":"other"}"#,
            "sensitive",
        ] {
            assert!(!import_json(input).unwrap_err().contains("sensitive"));
        }
    }
}
