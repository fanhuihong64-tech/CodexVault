use crate::{codex_home, credential, login, model::StoredAccount, service::AppState, util};
use std::{fs, path::Path};

pub(super) fn matches_login(raw: &str, expected: &StoredAccount) -> bool {
    credential::parse_auth_json(raw).is_ok_and(|p| {
        login::matches_identity(
            expected,
            &credential::describe_payload(&p.payload, &p.auth_mode),
        )
    })
}

pub(super) fn read_login(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(raw) => Ok(Some(raw)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("无法读取原登录，已取消切换：{e}")),
    }
}

pub(super) fn capture_login(
    state: &AppState,
    raw: &str,
    target_id: &str,
) -> Result<&'static str, String> {
    let mut store = state.store.lock().unwrap();
    if let Ok(parsed) = credential::parse_auth_json(raw) {
        let mut payload = parsed.payload;
        let meta = credential::describe_payload(&payload, &parsed.auth_mode);
        if let Some(mut next) = store
            .accounts
            .iter()
            .find(|a| a.id != target_id && login::matches_identity(a, &meta))
            .cloned()
        {
            payload.login = store.decrypt_secret(&next)?.login;
            next.secret_cipher = Some(store.encrypt_secret(&payload)?);
            next.token_hint = meta.token_hint;
            next.has_refresh_token = meta.has_refresh_token;
            next.email = meta.email.or(next.email);
            next.name = meta.name.or(next.name);
            next.account_id = meta.account_id.or(next.account_id);
            next.plan_type = meta.plan_type.or(next.plan_type);
            next.user_id = meta.user_id.or(next.user_id);
            next.token_expires_at = meta.token_expires_at.or(next.token_expires_at);
            next.last_refreshed_at = parsed.last_refresh.or(next.last_refreshed_at);
            store.save_account(next)?;
            return Ok("vault");
        }
    }
    let cipher = store.encrypt_text(raw)?;
    drop(store);
    let path = state
        .data_dir
        .join("backups")
        .join(format!("auth-{}.enc", util::new_uuid()));
    util::atomic_write(&path, cipher.as_bytes())
        .map_err(|e| format!("原登录备份失败，已取消切换：{e}"))?;
    Ok("encrypted-file")
}

pub(super) fn rollback_auth(
    path: &Path,
    original: Option<&str>,
    written: &str,
    cause: &str,
) -> String {
    if fs::read_to_string(path).as_deref().ok() != Some(written) {
        return format!("{cause}。登录文件已发生变化，请检查本机登录。");
    }
    let result = match original {
        Some(raw) => codex_home::atomic_write_codex_file(path, raw),
        None => fs::remove_file(path),
    };
    match result {
        Ok(()) => format!("{cause}。已恢复切换前的登录状态。"),
        Err(e) => format!("{cause}。恢复失败，请检查加密备份：{e}"),
    }
}

#[cfg(test)]
mod rollback_tests {
    use super::*;
    #[test]
    fn failed_commit_restores_only_our_own_write() {
        let path = std::env::temp_dir().join(util::new_uuid());
        fs::write(&path, "new").unwrap();
        rollback_auth(&path, Some("original"), "new", "failed");
        assert_eq!(read_login(&path).unwrap().as_deref(), Some("original"));
        rollback_auth(&path, None, "new", "failed");
        assert_eq!(read_login(&path).unwrap().as_deref(), Some("original"));
        rollback_auth(&path, None, "original", "failed");
        assert_eq!(read_login(&path).unwrap(), None);
    }
}
