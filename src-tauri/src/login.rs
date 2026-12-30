use crate::credential::{self, CredentialMetadata};
use crate::model::{AddResult, SecretPayload, StoredAccount};
use crate::service::{upsert_from_parsed, AppState};
use crate::store::AccountPatch;
use crate::{codex_home, jwt, util};
use serde_json::Value;
use std::{fs, path::Path};

// 同一邮箱可以加入多个工作区，同一个工作区也可能存在不同成员。
pub(crate) fn matches_identity(account: &StoredAccount, meta: &CredentialMetadata) -> bool {
    if account.auth_mode != "oauth" || meta.auth_mode != "oauth" {
        return false;
    }
    let same_email = match (&account.email, &meta.email) {
        (Some(a), Some(b)) if !a.eq_ignore_ascii_case(b) => return false,
        (Some(a), Some(_)) => !a.trim().is_empty(),
        _ => false,
    };
    if let Some(user) = &account.user_id {
        if meta.user_id.as_ref() != Some(user) {
            return false;
        }
    }
    match (&account.account_id, &meta.account_id) {
        (Some(a), Some(b)) => !a.is_empty() && a == b && (account.email.is_none() || same_email || account.user_id.is_some()),
        (None, None) => same_email,
        _ => false,
    }
}

pub(crate) fn sync_rotation(previous: &SecretPayload, renewed: &SecretPayload) -> Result<(), String> {
    update_matching_login(&codex_home::resolve_shared_auth_path(), previous, renewed)
}

fn update_matching_login(path: &Path, previous: &SecretPayload, renewed: &SecretPayload) -> Result<(), String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("保险库已续期，但无法读取本机登录。".into()),
    };
    let local = credential::parse_auth_json(&raw)?.payload;
    // 不覆盖 Codex 自己已经轮换的会话，也不在退出后重建登录文件。
    if previous.access_token.is_none() || previous.refresh_token.is_none()
        || local.access_token != previous.access_token || local.refresh_token != previous.refresh_token
        || local.account_id != previous.account_id
    {
        return Ok(());
    }
    let mut base: Value = serde_json::from_str(&raw).map_err(|_| "本机登录格式无效。")?;
    let tokens = base.get_mut("tokens").and_then(Value::as_object_mut).ok_or("本机登录格式不支持自动更新，请重新同步。")?;
    for (key, value) in [("access_token", &renewed.access_token), ("refresh_token", &renewed.refresh_token), ("id_token", &renewed.id_token)] {
        if let Some(value) = value {
            tokens.insert(key.into(), Value::String(value.clone()));
        }
    }
    base["last_refresh"] = Value::String(util::now_iso());
    if fs::read_to_string(path).as_deref().ok() != Some(raw.as_str()) {
        return Err("续期期间本机登录已变化，未覆盖，请检查登录状态。".into());
    }
    codex_home::atomic_write_codex_file(path, &base.to_string())
        .map_err(|_| "保险库已续期，但无法更新本机登录。请检查文件权限。".into())
}

// 只在用户为指定账户启动重新授权后调用；不接收密码、验证码或前端传入的文件路径。
#[tauri::command]
pub async fn sync_login(state: tauri::State<'_, AppState>, account_id: String) -> Result<Option<AddResult>, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    let account = store.get_account(&account_id).ok_or("账户已被移除。")?;
    let path = codex_home::resolve_shared_auth_path();
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取 Codex 登录文件，请检查访问权限。".into()),
    };
    let parsed = credential::parse_auth_json(&raw)?;
    let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
    if !matches_identity(&account, &meta)
        || jwt::token_expiry_ms(parsed.payload.access_token.as_deref()).is_some_and(|e| e <= util::now_ms())
        || store.decrypt_secret(&account).is_ok_and(|s| s.access_token == parsed.payload.access_token)
    {
        return Ok(None);
    }
    let result = upsert_from_parsed(&mut store, parsed, "local", path.to_str(), None, None, Some(&account_id))?;
    Ok(Some(result))
}

fn rotation_target<'a>(
    accounts: &'a [StoredAccount],
    active: Option<&str>,
    meta: &CredentialMetadata,
) -> Option<&'a StoredAccount> {
    let mut matches = accounts.iter().filter(|a| matches_identity(a, meta));
    let account = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    // Repair an inactive account only when it needs a fresh login.
    (active == Some(account.id.as_str()) || crate::store::account_needs_relogin(account))
        .then_some(account)
}

/// Codex refreshes its own `auth.json` on a cadence that differs from the
/// vault's refresh schedule. Pull a rotation that Codex performed back into the
/// vault so a later account switch never replays a stale or already-rotated
/// refresh token. Returns `true` when the vault changed.
pub(crate) fn pull_local_rotation(state: &AppState) -> bool {
    let path = codex_home::resolve_shared_auth_path();
    let Ok(raw) = fs::read_to_string(&path) else { return false };
    let Ok(parsed) = credential::parse_auth_json(&raw) else { return false };
    let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
    let mut store = state.store.lock().unwrap();
    let Some(account) = rotation_target(&store.accounts, store.active_account_id.as_deref(), &meta).cloned() else {
        return false;
    };
    let Some(local_access) = parsed.payload.access_token.as_deref().filter(|s| !s.trim().is_empty()) else {
        return false;
    };
    let Ok(vault_secret) = store.decrypt_secret(&account) else { return false };
    if vault_secret.access_token.as_deref() == Some(local_access)
        && vault_secret.refresh_token == parsed.payload.refresh_token
    {
        return false;
    }
    // Only pull when Codex's file is newer than the vault's own last refresh.
    // A switch writes the vault's timestamp into auth.json, so an equal or older
    // local file never overwrites the vault.
    let local_at = parsed
        .last_refresh
        .as_deref()
        .and_then(|value| util::parse_iso_ms(Some(value)))
        .unwrap_or(0);
    let vault_at = util::parse_iso_ms(account.last_refreshed_at.as_deref()).unwrap_or(0);
    if local_at <= vault_at {
        return false;
    }
    if jwt::token_expiry_ms(Some(local_access)).is_some_and(|expiry| expiry <= util::now_ms()) {
        return false;
    }
    let mut payload = parsed.payload;
    payload.login = vault_secret.login;
    payload.api_key = vault_secret.api_key;
    let Ok(cipher) = store.encrypt_secret(&payload) else { return false };
    let patch = AccountPatch {
        secret_cipher: Some(cipher),
        token_hint: Some(meta.token_hint),
        has_refresh_token: Some(meta.has_refresh_token),
        token_expires_at: Some(meta.token_expires_at.clone()),
        last_refreshed_at: Some(parsed.last_refresh.clone()),
        email: meta.email.clone().map(Some),
        name: meta.name.clone().map(Some),
        user_id: meta.user_id.clone().map(Some),
        account_id: meta.account_id.clone().map(Some),
        status: Some("ok".into()),
        status_code: Some(None),
        status_message: Some(None),
        ..Default::default()
    };
    store.update_account(&account.id, patch).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn local_rotation_repairs_only_a_unique_inactive_reauth_target() {
        let mut accounts = vec![StoredAccount {
            id: "target".into(),
            email: Some("test@example.test".into()),
            status: "ok".into(),
            ..Default::default()
        }];
        let meta = CredentialMetadata {
            auth_mode: "oauth".into(),
            email: accounts[0].email.clone(),
            ..Default::default()
        };
        assert!(rotation_target(&accounts, Some("target"), &meta).is_some());
        assert!(rotation_target(&accounts, Some("other"), &meta).is_none());
        accounts[0].status = "reauth".into();
        assert!(rotation_target(&accounts, Some("other"), &meta).is_some());
        accounts.push(accounts[0].clone());
        assert!(rotation_target(&accounts, None, &meta).is_none());
    }

    #[test]
    fn identity_requires_same_workspace_and_member() {
        let account = StoredAccount { email: Some("a@example.test".into()), account_id: Some("org-a".into()), user_id: Some("member-a".into()), ..Default::default() };
        let mut meta = CredentialMetadata { auth_mode: "oauth".into(), email: Some("A@example.test".into()), user_id: account.user_id.clone(), account_id: account.account_id.clone(), ..Default::default() };
        assert!(matches_identity(&account, &meta));
        meta.account_id = Some("org-b".into());
        assert!(!matches_identity(&account, &meta));
        meta.account_id = account.account_id.clone();
        meta.user_id = Some("member-b".into());
        assert!(!matches_identity(&account, &meta));
    }

    #[test]
    fn rotation_preserves_opaque_fields_and_never_replaces_another_session() {
        let dir = std::env::temp_dir().join(util::new_uuid());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("test.json");
        let old = SecretPayload { access_token: Some("old".into()), refresh_token: Some("original".into()), ..Default::default() };
        let new = SecretPayload { access_token: Some("new".into()), refresh_token: Some("rotated".into()), ..Default::default() };
        update_matching_login(&path, &old, &new).unwrap();
        assert!(!path.exists());
        let fixture = json!({"mode": "example", "tokens":{"access_token":"old", "refresh_token":"original", "extra":true}});
        fs::write(&path, fixture.to_string()).unwrap();
        update_matching_login(&path, &old, &new).unwrap();
        let saved = util::read_json_file(&path).unwrap();
        assert_eq!(saved["tokens"]["refresh_token"], "rotated");
        assert_eq!(saved["tokens"]["extra"], true);
        assert_eq!(saved["mode"], "example");
        update_matching_login(&path, &old, &SecretPayload::default()).unwrap();
        assert_eq!(util::read_json_file(&path).unwrap(), saved);
        fs::remove_dir_all(dir).unwrap();
    }
}
