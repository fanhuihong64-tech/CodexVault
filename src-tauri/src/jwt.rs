use crate::util::{parse_time_to_iso, pick_string};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{Map, Value};

pub type Claims = Map<String, Value>;

pub fn decode_jwt_payload(token: Option<&str>) -> Option<Claims> {
    let token = token?.trim();
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() < 2 || parts[1].is_empty() {
        return None;
    }
    let cleaned = parts[1].trim_end_matches('=');
    let bytes = URL_SAFE_NO_PAD.decode(cleaned).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    value.as_object().cloned()
}

pub fn normalize_plan(value: Option<&str>) -> Option<String> {
    let raw = value?.trim().to_lowercase();
    if raw.is_empty() {
        return None;
    }
    let mapped = match raw.as_str() {
        "chatgptplusplan" => "plus",
        "chatgptproplan" => "pro",
        "chatgptfreeplan" => "free",
        "chatgptgoplan" => "go",
        "chatgptteamplan" => "team",
        "chatgptbusinessplan" => "business",
        "chatgptenterpriseplan" => "enterprise",
        other => {
            let stripped = other.strip_prefix("chatgpt").unwrap_or(other);
            let stripped = stripped.strip_suffix("plan").unwrap_or(stripped);
            if stripped.is_empty() {
                other
            } else {
                stripped
            }
        }
    };
    Some(mapped.to_string())
}

pub fn is_paid_plan(value: Option<&str>) -> bool {
    match normalize_plan(value) {
        Some(p) => p != "free" && p != "unknown",
        None => false,
    }
}

fn first_string(values: &[Option<&str>]) -> Option<String> {
    for v in values.iter().flatten() {
        let t = v.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    None
}

fn claim_str<'a>(claims: Option<&'a Claims>, key: &str) -> Option<&'a str> {
    claims?.get(key)?.as_str()
}

fn auth_claims(claims: Option<&Claims>) -> Option<&Claims> {
    let c = claims?;
    for key in ["https://api.openai.com/auth", "https://api.openai.com/profile", "auth"] {
        if let Some(v) = c.get(key) {
            if let Some(obj) = v.as_object() {
                return Some(obj);
            }
        }
    }
    None
}

fn default_organization_id(claims: Option<&Claims>) -> Option<String> {
    let c = claims?;
    let mut roots: Vec<&Claims> = vec![c];
    if let Some(a) = auth_claims(Some(c)) {
        roots.push(a);
    }
    for root in roots {
        if let Some(Value::Array(orgs)) = root.get("organizations") {
            let records: Vec<&Map<String, Value>> = orgs.iter().filter_map(|v| v.as_object()).collect();
            let preferred = records
                .iter()
                .find(|o| o.get("is_default").and_then(|v| v.as_bool()) == Some(true))
                .copied()
                .or_else(|| records.first().copied());
            if let Some(org) = preferred {
                if let Some(id) = first_string(&[claim_str(Some(org), "id"), claim_str(Some(org), "organization_id")]) {
                    return Some(id);
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, Default)]
pub struct TokenIdentity {
    pub email: Option<String>,
    pub name: Option<String>,
    pub account_id: Option<String>,
    pub plan_type: Option<String>,
    pub user_id: Option<String>,
    pub token_expires_at: Option<String>,
    pub subscription_start_at: Option<String>,
    pub subscription_active_until: Option<String>,
    pub subscription_checked_at: Option<String>,
}

pub fn extract_token_identity(access_token: Option<&str>, id_token: Option<&str>, account_id: Option<&str>) -> TokenIdentity {
    let id_claims = decode_jwt_payload(id_token);
    let access_claims = decode_jwt_payload(access_token);
    let id_auth = auth_claims(id_claims.as_ref());
    let access_auth = auth_claims(access_claims.as_ref());

    let account_id_value = first_string(&[
        account_id,
        claim_str(id_auth, "chatgpt_account_id"),
        claim_str(access_auth, "chatgpt_account_id"),
        claim_str(id_claims.as_ref(), "chatgpt_account_id"),
        claim_str(access_claims.as_ref(), "chatgpt_account_id"),
    ])
    .or_else(|| default_organization_id(id_claims.as_ref()))
    .or_else(|| default_organization_id(access_claims.as_ref()));

    let profile_email = id_claims
        .as_ref()
        .and_then(|c| c.get("https://api.openai.com/profile"))
        .and_then(|v| v.as_object())
        .and_then(|o| o.get("email"))
        .and_then(|v| v.as_str());

    let email = first_string(&[
        claim_str(id_claims.as_ref(), "email"),
        claim_str(access_claims.as_ref(), "email"),
        claim_str(id_auth, "email"),
        claim_str(access_auth, "email"),
        profile_email,
    ]);
    let name = first_string(&[
        claim_str(id_claims.as_ref(), "name"),
        claim_str(access_claims.as_ref(), "name"),
        claim_str(id_claims.as_ref(), "preferred_username"),
        claim_str(access_claims.as_ref(), "preferred_username"),
    ]);
    let plan_raw = first_string(&[
        claim_str(id_auth, "chatgpt_plan_type"),
        claim_str(access_auth, "chatgpt_plan_type"),
        claim_str(id_claims.as_ref(), "chatgpt_plan_type"),
        claim_str(access_claims.as_ref(), "chatgpt_plan_type"),
    ]);
    let plan_type = normalize_plan(plan_raw.as_deref());
    let user_id = first_string(&[
        claim_str(id_auth, "chatgpt_user_id"),
        claim_str(access_auth, "chatgpt_user_id"),
        claim_str(id_claims.as_ref(), "chatgpt_user_id"),
        claim_str(access_claims.as_ref(), "chatgpt_user_id"),
    ]);
    let token_expires_at = parse_time_to_iso(access_claims.as_ref().and_then(|c| c.get("exp")))
        .or_else(|| parse_time_to_iso(id_claims.as_ref().and_then(|c| c.get("exp"))));

    let pick_sub = |key: &str| -> Option<&Value> {
        id_claims
            .as_ref()
            .and_then(|c| c.get(key))
            .or_else(|| id_auth.and_then(|c| c.get(key)))
            .or_else(|| access_claims.as_ref().and_then(|c| c.get(key)))
            .or_else(|| access_auth.and_then(|c| c.get(key)))
    };

    TokenIdentity {
        email,
        name,
        account_id: account_id_value,
        plan_type,
        user_id,
        token_expires_at,
        subscription_start_at: parse_time_to_iso(pick_sub("chatgpt_subscription_active_start")),
        subscription_active_until: parse_time_to_iso(pick_sub("chatgpt_subscription_active_until")),
        subscription_checked_at: parse_time_to_iso(pick_sub("chatgpt_subscription_last_checked")),
    }
}

pub fn token_expiry_ms(access_token: Option<&str>) -> Option<i64> {
    let claims = decode_jwt_payload(access_token)?;
    let exp = claims.get("exp")?.as_f64()?;
    if exp.is_finite() {
        Some((exp * 1000.0) as i64)
    } else {
        None
    }
}

pub fn token_hint(token: Option<&str>) -> String {
    let value = token.unwrap_or("").trim();
    if value.is_empty() {
        return "••••".into();
    }
    let chars: Vec<char> = value.chars().collect();
    let start = chars.len().saturating_sub(4);
    chars[start..].iter().collect()
}

pub fn plan_display_name(plan: Option<&str>) -> String {
    let key = match normalize_plan(plan) {
        Some(k) => k,
        None => return "未知套餐".into(),
    };
    match key.as_str() {
        "free" => "Free".into(),
        "go" => "Go".into(),
        "plus" => "Plus".into(),
        "pro" => "Pro".into(),
        "team" => "Team".into(),
        "business" => "Business".into(),
        "enterprise" => "Enterprise".into(),
        "edu" | "education" => "Edu".into(),
        "enterprise_edu" => "Enterprise Edu".into(),
        "self_serve_business_usage_based" => "Business".into(),
        "team_usage_based" => "Team".into(),
        "unknown" => "未知套餐".into(),
        _ => key
            .split(|c| c == '_' || c == '-')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let mut chars = p.chars();
                match chars.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                    None => String::new(),
                }
            })
            .collect::<Vec<_>>()
            .join(" "),
    }
}

pub fn pick_claim_string(v: &Value) -> Option<String> {
    pick_string(Some(v))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde_json::json;

    fn make_jwt(payload: Value) -> String {
        format!("h.{}.s", URL_SAFE_NO_PAD.encode(payload.to_string()))
    }

    #[test]
    fn extracts_identity() {
        let access = make_jwt(json!({"email":"a@b.c","exp": 1900000000, "https://api.openai.com/auth": {"chatgpt_account_id":"acc-1","chatgpt_plan_type":"chatgptplusplan","chatgpt_user_id":"u1"}}));
        let id = make_jwt(json!({"email":"id@b.c","name":"Alice"}));
        let ident = extract_token_identity(Some(&access), Some(&id), None);
        assert_eq!(ident.account_id.as_deref(), Some("acc-1"));
        assert_eq!(ident.plan_type.as_deref(), Some("plus"));
        assert_eq!(ident.email.as_deref(), Some("id@b.c"));
        assert_eq!(ident.name.as_deref(), Some("Alice"));
        assert!(ident.token_expires_at.is_some());
    }
}
