//! Compatibility reader for vault v1. Validate identities before touching any space files.
use super::{spaces::valid_space_id, VaultData, VaultStore};
use crate::{
    model::{ResumePoint, StoredAccount},
    util::now_iso,
};
use serde_json::Value;
use std::collections::HashSet;

fn valid_source(s: &str) -> bool {
    matches!(s, "local" | "manual" | "file" | "login")
}

fn valid_status(s: &str) -> bool {
    matches!(s, "idle" | "ok" | "error" | "reauth")
}

fn valid_status_code(s: &str) -> bool {
    matches!(
        s,
        "auth" | "network" | "rate_limit" | "server" | "permission" | "unknown" | "unsupported"
    )
}

fn opt_nonempty_str(raw: &Value, key: &str) -> Option<String> {
    raw.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn optional_object<T: serde::de::DeserializeOwned>(raw: &Value, key: &str) -> Option<T> {
    let object = raw.get(key).filter(|v| v.is_object())?;
    serde_json::from_value(object.clone()).ok()
}

pub(super) fn normalize_vault(value: &Value) -> Result<VaultData, String> {
    let obj = value.as_object().ok_or("Unsupported vault format")?;
    if obj.get("version").and_then(|v| v.as_i64()) != Some(1) {
        return Err("Unsupported vault format".into());
    }
    let raw_accounts = obj
        .get("accounts")
        .and_then(|v| v.as_array())
        .ok_or("Unsupported vault format")?;
    let now = now_iso();
    let mut accounts: Vec<StoredAccount> = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut seen_spaces = HashSet::new();
    for raw in raw_accounts {
        accounts.push(decode_account(raw, &now, &mut seen_ids, &mut seen_spaces)?);
    }
    let mut settings = VaultStore::coerce_settings(obj.get("settings").unwrap_or(&Value::Null));
    let active_account_id = obj
        .get("activeAccountId")
        .and_then(|v| v.as_str())
        .filter(|id| accounts.iter().any(|a| a.id == *id))
        .map(|s| s.to_string());
    // Pin the 2.7 opt-in to the account active at migration. Never opt in the rest.
    if settings.start_five_hour
        && obj
            .get("settings")
            .and_then(|v| v.get("windowAccounts"))
            .is_none()
    {
        settings
            .window_accounts
            .extend(active_account_id.iter().cloned());
    }
    settings.window_accounts.retain(|id| {
        accounts
            .iter()
            .any(|a| a.id == *id && a.auth_mode == "oauth")
    });
    settings.start_five_hour &= !settings.window_accounts.is_empty();
    let resume_point = obj
        .get("resumePoint")
        .and_then(|point| decode_resume(point, &accounts));
    Ok(VaultData {
        accounts,
        settings,
        active_account_id,
        resume_point,
    })
}

fn decode_account<'a>(
    raw: &'a Value,
    now: &str,
    seen_ids: &mut HashSet<&'a str>,
    seen_spaces: &mut HashSet<String>,
) -> Result<StoredAccount, String> {
    // Silently dropping a broken entry would delete it on the next settings save.
    let raw_obj = raw.as_object().ok_or("Invalid account")?;
    let id = raw_obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty() && seen_ids.insert(*id))
        .ok_or("Invalid or duplicate account id")?
        .to_owned();
    let raw_cipher = raw_obj
        .get("secretCipher")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let mut space_id = raw_obj
        .get("spaceId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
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
    let source = get_str("source")
        .filter(|s| valid_source(s))
        .unwrap_or("manual")
        .to_string();
    let auth_mode = if get_str("authMode") == Some("api_key") {
        "api_key"
    } else {
        "oauth"
    }
    .to_string();
    let status = get_str("status")
        .filter(|s| valid_status(s))
        .unwrap_or("idle")
        .to_string();
    let mut account = StoredAccount {
        id,
        space_id,
        label: get_str("label").unwrap_or("").to_string(),
        note: get_str("note").unwrap_or("").to_string(),
        source,
        auth_mode,
        created_at: get_str("createdAt").unwrap_or(now).to_string(),
        updated_at: get_str("updatedAt").unwrap_or(now).to_string(),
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

    account.quota = optional_object(raw, "quota");
    account.subscription = optional_object(raw, "subscription");
    account.reset_credits = optional_object(raw, "resetCredits");
    Ok(account)
}

fn decode_resume(rp: &Value, accounts: &[StoredAccount]) -> Option<ResumePoint> {
    let o = rp.as_object()?;
    let id = o.get("id")?.as_str()?;
    let to_account_id = o.get("toAccountId")?.as_str()?;
    let prompt = o.get("prompt")?.as_str()?;
    if !accounts.iter().any(|a| a.id == to_account_id) || !o.get("task")?.is_object() {
        return None;
    }
    Some(ResumePoint {
        hold_reason: opt_nonempty_str(rp, "holdReason"),
        context_seal: optional_object(rp, "contextSeal"),
        id: id.to_string(),
        created_at: o
            .get("createdAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        status: o
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("pending")
            .to_string(),
        interrupted_turn: opt_nonempty_str(rp, "interruptedTurn"),
        from_account_id: opt_nonempty_str(rp, "fromAccountId"),
        from_account_name: opt_nonempty_str(rp, "fromAccountName"),
        to_account_id: to_account_id.to_string(),
        to_account_name: o
            .get("toAccountName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        task: serde_json::from_value(o.get("task")?.clone()).ok()?,
        prompt: prompt.to_string(),
    })
}
