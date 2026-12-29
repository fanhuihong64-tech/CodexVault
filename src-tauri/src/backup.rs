//! Encrypted backups (v1-compatible envelope) and local pre-switch snapshots.
//!
//! The portable `.cvault` file is `codexvault-backup` v1: scrypt(passphrase) →
//! AES-256-GCM with AAD, so files exported by v1.6.x restore here and vice versa.
//! The passphrase is remembered locally only after a successful operation and
//! is itself protected with the vault's DPAPI-backed key.

use crate::model::*;
use crate::service::{self, AppState};
use crate::store::VaultStore;
use crate::util;
use aes_gcm::aead::{Aead, KeyInit, Payload as AeadPayload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const BACKUP_FORMAT: &str = "codexvault-backup";
const BACKUP_VERSION: u32 = 1;
const KDF_LOG_N: u8 = 14; // N = 16384, matching v1
const KDF_R: u32 = 8;
const KDF_P: u32 = 1;
const KEY_LEN: usize = 32;
const AAD: &[u8] = b"codexvault-backup:v1:aad";
const MAX_ACCOUNTS: usize = 500;
const MAX_BACKUP_BYTES: usize = 20 * 1024 * 1024;
const MAX_SNAPSHOTS: usize = 10;
const MAX_EXPORTS: usize = 20;

#[derive(Serialize, Deserialize)]
struct Envelope {
    format: String,
    version: u32,
    #[serde(rename = "exportedAt")]
    exported_at: String,
    kdf: KdfEnvelope,
    cipher: CipherEnvelope,
    data: String,
}

#[derive(Serialize, Deserialize)]
struct KdfEnvelope {
    name: String,
    salt: String,
    #[serde(rename = "N")]
    n: u32,
    r: u32,
    p: u32,
    #[serde(rename = "keyLen")]
    key_len: usize,
}

#[derive(Serialize, Deserialize)]
struct CipherEnvelope {
    name: String,
    iv: String,
    tag: String,
}

fn assert_passphrase(passphrase: &str) -> Result<(), String> {
    if passphrase.trim().is_empty() {
        return Err("请输入备份密码。".into());
    }
    if passphrase.chars().count() < 8 {
        return Err("备份密码至少 8 位。".into());
    }
    if passphrase.len() > 256 {
        return Err("备份密码过长。".into());
    }
    Ok(())
}

fn log2_exact(n: u32) -> Option<u8> {
    if (1024..=1_048_576).contains(&n) && n.is_power_of_two() {
        Some(n.trailing_zeros() as u8)
    } else {
        None
    }
}

fn derive_key(passphrase: &str, salt: &[u8], log_n: u8, r: u32, p: u32, key_len: usize) -> Result<Vec<u8>, String> {
    let params = scrypt::Params::new(log_n, r, p, key_len).map_err(|_| "备份文件参数无效。".to_string())?;
    let mut key = vec![0u8; key_len];
    scrypt::scrypt(passphrase.as_bytes(), salt, &params, &mut key).map_err(|_| "备份文件参数无效。".to_string())?;
    Ok(key)
}

pub fn encrypt_backup(payload: &BackupPayload, passphrase: &str) -> Result<String, String> {
    assert_passphrase(passphrase)?;
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut iv);
    let key = derive_key(passphrase, &salt, KDF_LOG_N, KDF_R, KDF_P, KEY_LEN)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "备份加密失败。".to_string())?;
    let plain = serde_json::to_vec(payload).map_err(|err| format!("备份序列化失败：{err}"))?;
    let mut sealed = cipher
        .encrypt(Nonce::from_slice(&iv), AeadPayload { msg: &plain, aad: AAD })
        .map_err(|_| "备份加密失败。".to_string())?;
    if sealed.len() < 16 {
        return Err("备份加密失败。".into());
    }
    let tag = sealed.split_off(sealed.len() - 16);
    let envelope = Envelope {
        format: BACKUP_FORMAT.into(),
        version: BACKUP_VERSION,
        exported_at: payload.exported_at.clone(),
        kdf: KdfEnvelope {
            name: "scrypt".into(),
            salt: B64.encode(salt),
            n: 1 << KDF_LOG_N,
            r: KDF_R,
            p: KDF_P,
            key_len: KEY_LEN,
        },
        cipher: CipherEnvelope {
            name: "aes-256-gcm".into(),
            iv: B64.encode(iv),
            tag: B64.encode(tag),
        },
        data: B64.encode(sealed),
    };
    serde_json::to_string_pretty(&envelope).map_err(|err| err.to_string())
}

pub fn decrypt_backup(text: &str, passphrase: &str) -> Result<BackupPayload, String> {
    assert_passphrase(passphrase)?;
    if text.trim().is_empty() {
        return Err("备份文件为空。".into());
    }
    if text.len() > MAX_BACKUP_BYTES {
        return Err("备份文件过大。".into());
    }
    let envelope: Envelope = serde_json::from_str(text).map_err(|_| "备份文件格式无效。".to_string())?;
    if envelope.format != BACKUP_FORMAT {
        return Err("不是 CodexVault 备份文件。".into());
    }
    if envelope.version != BACKUP_VERSION {
        return Err("备份文件版本不受支持。".into());
    }
    if envelope.kdf.name != "scrypt" || envelope.cipher.name != "aes-256-gcm" {
        return Err("备份文件格式无效。".into());
    }
    let salt = B64.decode(envelope.kdf.salt.trim()).map_err(|_| "备份文件格式无效。".to_string())?;
    let iv = B64.decode(envelope.cipher.iv.trim()).map_err(|_| "备份文件格式无效。".to_string())?;
    let tag = B64.decode(envelope.cipher.tag.trim()).map_err(|_| "备份文件格式无效。".to_string())?;
    let data = B64.decode(envelope.data.trim()).map_err(|_| "备份文件格式无效。".to_string())?;
    if iv.len() != 12 || tag.len() != 16 || salt.len() < 8 || data.is_empty() {
        return Err("备份文件格式无效。".into());
    }
    let log_n = log2_exact(envelope.kdf.n).ok_or_else(|| "备份文件参数无效。".to_string())?;
    if !(1..=32).contains(&envelope.kdf.r)
        || !(1..=16).contains(&envelope.kdf.p)
        || ![16, 24, 32].contains(&envelope.kdf.key_len)
    {
        return Err("备份文件参数无效。".into());
    }
    let key = derive_key(passphrase, &salt, log_n, envelope.kdf.r, envelope.kdf.p, envelope.kdf.key_len)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "备份文件参数无效。".to_string())?;
    let mut sealed = data;
    sealed.extend_from_slice(&tag);
    let plain = cipher
        .decrypt(Nonce::from_slice(&iv), AeadPayload { msg: &sealed, aad: AAD })
        .map_err(|_| "备份密码错误或文件已损坏。".to_string())?;
    let payload: BackupPayload = serde_json::from_slice(&plain).map_err(|_| "备份文件内容无效。".to_string())?;
    if payload.version != BACKUP_VERSION || payload.accounts.len() > MAX_ACCOUNTS {
        return Err("备份文件内容无效。".into());
    }
    sanitize_payload(payload)
}

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn sanitize_payload(mut payload: BackupPayload) -> Result<BackupPayload, String> {
    let mut accounts = Vec::with_capacity(payload.accounts.len());
    for mut entry in payload.accounts.drain(..) {
        let secret = &mut entry.secret;
        let has_token = secret.access_token.as_deref().is_some_and(|s| !s.trim().is_empty());
        let has_api_key = secret.api_key.as_deref().is_some_and(|s| !s.trim().is_empty());
        let has_login = secret.login.is_some();
        if !has_token && !has_api_key && !has_login {
            return Err("备份文件中的账户缺少凭证。".into());
        }
        let account = &mut entry.account;
        if account.id.trim().is_empty() {
            account.id = util::new_uuid();
        }
        if account.auth_mode != "oauth" && account.auth_mode != "api_key" {
            account.auth_mode = "oauth".into();
        }
        if !["local", "manual", "file", "login"].contains(&account.source.as_str()) {
            account.source = "file".into();
        }
        if !["idle", "ok", "error", "reauth"].contains(&account.status.as_str()) {
            account.status = "idle".into();
        }
        account.label = truncate_chars(&account.label, 60);
        account.note = truncate_chars(&account.note, 500);
        account.secret_cipher = None;
        accounts.push(entry);
    }
    payload.accounts = accounts;
    Ok(payload)
}

fn export_payload(store: &VaultStore) -> Result<BackupPayload, String> {
    scoped_payload(store, None)
}

fn scoped_payload(store: &VaultStore, only: Option<&str>) -> Result<BackupPayload, String> {
    let mut accounts = Vec::new();
    for account in store.accounts.iter().filter(|a| only.is_none_or(|id| id == a.id)) {
        let mut secret = store
            .decrypt_secret(account)
            .map_err(|_| format!("无法解密账户「{}」的凭证，无法导出。", service::display_name(account)))?;
        let mut account = account.clone();
        account.secret_cipher = None;
        if only.is_some() {
            if secret.access_token.is_none() && secret.api_key.is_none() {
                return Err("该账户没有可导出的 Codex 凭证。".into());
            }
            secret.login = None;
            account = StoredAccount {
                id: util::new_uuid(), auth_mode: account.auth_mode, source: "file".into(),
                token_hint: account.token_hint, token_expires_at: account.token_expires_at,
                account_id: account.account_id, user_id: account.user_id,
                email: account.email, name: account.name, ..Default::default()
            };
        }
        accounts.push(BackupAccount { account, secret });
    }
    if only.is_some() && accounts.len() != 1 {
        return Err("找不到唯一的目标账户。".into());
    }
    Ok(BackupPayload {
        version: BACKUP_VERSION,
        exported_at: util::now_iso(),
        app_version: Some(service::APP_VERSION.into()),
        settings: if only.is_some() { None } else { Some(serde_json::to_value(&store.settings).map_err(|err| err.to_string())?) },
        accounts,
    })
}

// ---------------------------------------------------------------------------
// Passphrase memory (DPAPI)
// ---------------------------------------------------------------------------

fn passphrase_path(data_dir: &Path) -> PathBuf {
    data_dir.join("backup-passphrase.enc")
}

pub fn stored_passphrase(data_dir: &Path) -> Option<String> {
    let cipher = fs::read_to_string(passphrase_path(data_dir)).ok()?;
    let plain = crate::dpapi::decrypt_text(data_dir, cipher.trim()).ok()?;
    let value: Value = serde_json::from_str(&plain).ok()?;
    let passphrase = value.get("passphrase")?.as_str()?.to_string();
    assert_passphrase(&passphrase).ok()?;
    Some(passphrase)
}

pub fn save_passphrase(data_dir: &Path, passphrase: &str) -> Result<(), String> {
    assert_passphrase(passphrase)?;
    let plain = serde_json::json!({
        "version": 1,
        "passphrase": passphrase,
        "updatedAt": util::now_iso(),
    })
    .to_string();
    let cipher = crate::dpapi::encrypt_text(data_dir, &plain)?;
    let path = passphrase_path(data_dir);
    let tmp = path.with_extension("enc.tmp");
    fs::write(&tmp, cipher.as_bytes()).map_err(|err| err.to_string())?;
    if let Err(err) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

pub fn clear_passphrase(data_dir: &Path) -> Result<(), String> {
    match fs::remove_file(passphrase_path(data_dir)) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

fn resolve_passphrase(state: &AppState, passphrase: Option<&str>) -> Result<String, String> {
    if let Some(value) = passphrase.map(str::trim).filter(|value| !value.is_empty()) {
        assert_passphrase(value)?;
        return Ok(value.to_string());
    }
    stored_passphrase(&state.data_dir).ok_or_else(|| "请输入备份密码（至少 8 位）。".to_string())
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

fn find_existing(store: &VaultStore, entry: &BackupAccount) -> Option<StoredAccount> {
    let account = &entry.account;
    if account.auth_mode == "oauth" {
        let mut identity = crate::credential::describe_payload(&entry.secret, "oauth");
        identity.email = identity.email.or_else(|| account.email.clone());
        identity.user_id = identity.user_id.or_else(|| account.user_id.clone());
        identity.account_id = identity.account_id.or_else(|| account.account_id.clone());
        return store.accounts.iter().find(|a| crate::login::matches_identity(a, &identity)).cloned();
    }
    store.accounts.iter().find(|a| a.auth_mode == "api_key" && entry.secret.api_key.is_some()
        && store.decrypt_secret(a).is_ok_and(|s| s.api_key == entry.secret.api_key)).cloned()
}

fn build_restored(
    store: &VaultStore,
    entry: BackupAccount,
    existing: Option<&StoredAccount>,
) -> Result<(StoredAccount, RestoreAccountSummary), String> {
    let now = util::now_iso();
    let mut secret = entry.secret;
    let mut account = entry.account;
    account.secret_cipher = None;
    if let Some(old) = existing {
        let old_secret = store.decrypt_secret(old).unwrap_or_default();
        if secret.login.is_none() {
            secret.login = old_secret.login;
        }
        if secret.api_key.is_none() {
            secret.api_key = old_secret.api_key;
        }
        if secret.refresh_token.is_none() {
            secret.refresh_token = old_secret.refresh_token;
        }
        account.id = old.id.clone();
        account.space_id = old.space_id.clone();
        if old.label.trim().is_empty() {
            // keep the backup label
        } else {
            account.label = old.label.clone();
        }
        if !old.note.trim().is_empty() {
            account.note = old.note.clone();
        }
        if !old.created_at.trim().is_empty() {
            account.created_at = old.created_at.clone();
        }
    } else {
        if account.id.trim().is_empty() || store.get_account(&account.id).is_some() {
            account.id = util::new_uuid();
        }
        // Let the store allocate a fresh, collision-free isolation space.
        account.space_id = String::new();
        if account.created_at.trim().is_empty() {
            account.created_at = now.clone();
        }
    }
    account.updated_at = now;
    account.has_refresh_token = secret.refresh_token.as_deref().is_some_and(|value| !value.trim().is_empty())
        || account.has_refresh_token;
    account.login_enabled = secret.login.as_ref().is_some_and(|l| !l.password.is_empty()).then_some(true);
    account.totp_enabled = secret
        .login
        .as_ref()
        .and_then(|login| login.totp_secret.as_deref())
        .filter(|value| !value.trim().is_empty())
        .map(|_| true);
    account.secret_cipher = Some(store.encrypt_secret(&secret)?);
    let label = if account.label.trim().is_empty() {
        account
            .name
            .clone()
            .or_else(|| account.email.clone())
            .unwrap_or_else(|| account.id.clone())
    } else {
        account.label.clone()
    };
    let summary = RestoreAccountSummary {
        id: account.id.clone(),
        label,
        email: account.email.clone(),
        auth_mode: account.auth_mode.clone(),
        has_login: Some(secret.login.is_some()),
        has_totp: Some(account.totp_enabled == Some(true)),
        has_refresh_token: Some(account.has_refresh_token),
    };
    Ok((account, summary))
}

fn restore_payload(app: &AppHandle, payload: BackupPayload) -> Result<BackupImportResult, String> {
    if payload.accounts.is_empty() {
        return Err("备份文件中没有账户。".into());
    }
    let state = app.state::<AppState>();
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    let mut imported_count = 0u32;
    let mut updated_count = 0u32;
    let mut added_accounts = Vec::new();
    let mut updated_accounts = Vec::new();
    for entry in payload.accounts {
        let existing = find_existing(&store, &entry);
        let (record, summary) = build_restored(&store, entry, existing.as_ref())?;
        let is_update = existing.is_some();
        store.save_account(record)?;
        if is_update {
            updated_count += 1;
            updated_accounts.push(summary);
        } else {
            imported_count += 1;
            added_accounts.push(summary);
        }
    }
    // A restored backup must never grant permission to execute commands.
    if let Some(mut settings) = payload.settings {
        if let Some(obj)=settings.as_object_mut(){obj.insert("unattended".into(),serde_json::Value::Null);obj.insert("startFiveHour".into(), false.into());obj.insert("windowAccounts".into(),serde_json::json!([]));}
        let _ = store.update_settings(&settings);
    }
    let snapshot = service::snapshot_from_store(&store);
    drop(store);
    let _ = app.emit(crate::maintenance::EVENT_SNAPSHOT, &snapshot);
    Ok(BackupImportResult {
        snapshot,
        imported_count,
        updated_count,
        added_accounts,
        updated_accounts,
    })
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

fn backups_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("backups")
}

fn prune(dir: &Path, prefix: &str, suffix: &str, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            (name.starts_with(prefix) && name.ends_with(suffix)).then_some(name)
        })
        .collect();
    names.sort();
    if names.len() <= keep {
        return;
    }
    for name in &names[..names.len() - keep] {
        let _ = fs::remove_file(dir.join(name));
    }
}

fn export_inner(app: &AppHandle, passphrase: Option<String>) -> Result<BackupExportResult, String> {
    let state = app.state::<AppState>();
    let passphrase = resolve_passphrase(&state, passphrase.as_deref())?;
    let payload = {
        let store = state.store.lock().unwrap();
        export_payload(&store)?
    };
    let count = payload.accounts.len() as u32;
    let text = encrypt_backup(&payload, &passphrase)?;
    let dir = backups_dir(&state);
    fs::create_dir_all(&dir).map_err(|err| format!("创建备份目录失败：{err}"))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let file_name = format!("codexvault-backup-{stamp}.cvault");
    let path = dir.join(&file_name);
    util::atomic_write(&path, text.as_bytes()).map_err(|err| format!("写入备份文件失败：{err}"))?;
    prune(&dir, "codexvault-backup-", ".cvault", MAX_EXPORTS);
    let _ = save_passphrase(&state.data_dir, &passphrase);
    Ok(BackupExportResult {
        file_name,
        count,
        path: Some(path.to_string_lossy().to_string()),
    })
}

fn import_inner(app: &AppHandle, passphrase: Option<String>, text: String) -> Result<BackupImportResult, String> {
    let state = app.state::<AppState>();
    let passphrase = resolve_passphrase(&state, passphrase.as_deref())?;
    let payload = decrypt_backup(&text, &passphrase)?;
    let remember = payload.settings.is_some();
    let result = restore_payload(app, payload)?;
    if remember { let _ = save_passphrase(&state.data_dir, &passphrase); }
    Ok(result)
}

/// Writes a DPAPI-encrypted local snapshot before an account switch replaces
/// `auth.json`. Best-effort: callers ignore failures.
pub fn write_local_snapshot(state: &AppState) -> Result<PathBuf, String> {
    let payload = {
        let store = state.store.lock().unwrap();
        export_payload(&store)?
    };
    let text = serde_json::to_string(&payload).map_err(|err| err.to_string())?;
    let cipher = crate::dpapi::encrypt_text(&state.data_dir, &text)?;
    let dir = backups_dir(state);
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("pre-switch-{stamp}.snapshot"));
    util::atomic_write(&path, cipher.as_bytes()).map_err(|err| err.to_string())?;
    prune(&dir, "pre-switch-", ".snapshot", MAX_SNAPSHOTS);
    Ok(path)
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn backup_export(app: tauri::AppHandle, passphrase: Option<String>) -> Result<BackupExportResult, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || export_inner(&handle, passphrase))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn export_account(app: AppHandle, account_id: String, passphrase: String) -> Result<bool, String> {
    let passphrase = passphrase.trim().to_owned();
    assert_passphrase(&passphrase)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().add_filter("加密凭证", &["cvault"])
        .set_file_name(format!("codexvault-account-{}.cvault", chrono::Local::now().format("%Y%m%d-%H%M%S")))
        .save_file(move |path| { let _ = tx.send(path); });
    let Some(file) = rx.await.map_err(|_| "保存窗口已关闭。")? else { return Ok(false) };
    let path = file.into_path().map_err(|_| "请选择本机文件。")?;
    if !path.extension().is_some_and(|s| s.eq_ignore_ascii_case("cvault")) {
        return Err("请保留 .cvault 文件扩展名。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let payload = scoped_payload(&state.store.lock().unwrap(), Some(&account_id))?;
        let encrypted = encrypt_backup(&payload, &passphrase)?;
        util::atomic_write(&path, encrypted.as_bytes()).map_err(|_| "无法写入凭证文件。".to_string())?;
        Ok(true)
    }).await.map_err(|_| "导出失败。")?
}

#[tauri::command]
pub async fn backup_pick_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("CodexVault 加密备份", &["cvault", "json"])
        .pick_file(move |path| {
            let _ = tx.send(path);
        });
    let picked = rx.await.map_err(|_| "文件选择已取消。".to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let path_buf = path.into_path().map_err(|err| format!("无法读取所选文件：{err}"))?;
    let meta = fs::metadata(&path_buf).map_err(|err| format!("无法读取所选文件：{err}"))?;
    if meta.len() > MAX_BACKUP_BYTES as u64 {
        return Err("备份文件过大。".into());
    }
    let text = fs::read_to_string(&path_buf).map_err(|err| format!("无法读取备份文件：{err}"))?;
    Ok(Some(text))
}

#[tauri::command]
pub async fn backup_import(
    app: tauri::AppHandle,
    passphrase: Option<String>,
    text: String,
) -> Result<BackupImportResult, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || import_inner(&handle, passphrase, text))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn backup_passphrase_status(state: tauri::State<'_, AppState>) -> BackupPassphraseStatus {
    BackupPassphraseStatus {
        has_passphrase: stored_passphrase(&state.data_dir).is_some(),
    }
}

#[tauri::command]
pub fn backup_clear_passphrase(state: tauri::State<'_, AppState>) -> Result<(), String> {
    clear_passphrase(&state.data_dir)
}

#[tauri::command]
pub fn backup_snapshots(state: tauri::State<'_, AppState>) -> Vec<BackupSnapshotInfo> {
    let dir = backups_dir(&state);
    let Ok(entries) = fs::read_dir(&dir) else { return Vec::new() };
    let mut list: Vec<BackupSnapshotInfo> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("pre-switch-") || !name.ends_with(".snapshot") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            let created = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|elapsed| util::date_from_ms(elapsed.as_millis() as i64))
                .unwrap_or_default();
            Some(BackupSnapshotInfo {
                path: entry.path().to_string_lossy().to_string(),
                name,
                created_at: created,
                size_bytes: meta.len(),
            })
        })
        .collect();
    list.sort_by(|left, right| right.name.cmp(&left.name));
    list.truncate(MAX_SNAPSHOTS);
    list
}

#[tauri::command]
pub async fn backup_restore_snapshot(app: tauri::AppHandle, name: String) -> Result<BackupImportResult, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if name.contains(['/', '\\']) || !name.starts_with("pre-switch-") || !name.ends_with(".snapshot") {
            return Err("快照名称无效。".into());
        }
        let state = handle.state::<AppState>();
        let path = backups_dir(&state).join(&name);
        let cipher = fs::read_to_string(&path).map_err(|err| format!("无法读取快照：{err}"))?;
        let plain = crate::dpapi::decrypt_text(&state.data_dir, cipher.trim())?;
        let payload: BackupPayload = serde_json::from_str(&plain).map_err(|_| "快照内容无效。".to_string())?;
        if payload.version != BACKUP_VERSION || payload.accounts.len() > MAX_ACCOUNTS {
            return Err("快照内容无效。".into());
        }
        restore_payload(&handle, sanitize_payload(payload)?)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{SecretPayload, StoredAccount};

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vault-backup-{}", util::new_uuid()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_payload() -> BackupPayload {
        let mut account = StoredAccount {
            id: "vault-1".into(),
            space_id: "SP-TEST".into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            account_id: Some("codex-1".into()),
            email: Some("demo@example.test".into()),
            name: Some("Demo".into()),
            label: "My Demo".into(),
            ..Default::default()
        };
        account.secret_cipher = None;
        BackupPayload {
            version: BACKUP_VERSION,
            exported_at: "2026-12-27T00:00:00.000Z".into(),
            app_version: Some("2.0.0".into()),
            settings: Some(serde_json::json!({"theme": "dark", "refreshIntervalMin": 5})),
            accounts: vec![BackupAccount {
                account,
                secret: SecretPayload {
                    access_token: Some("access".into()),
                    refresh_token: Some("refresh".into()),
                    account_id: Some("codex-1".into()),
                    ..Default::default()
                },
            }],
        }
    }

    #[test]
    fn encrypted_backup_round_trips_and_rejects_wrong_passphrase() {
        let payload = sample_payload();
        let text = encrypt_backup(&payload, "correct horse").unwrap();
        let decoded = decrypt_backup(&text, "correct horse").unwrap();
        assert_eq!(decoded.version, BACKUP_VERSION);
        assert_eq!(decoded.accounts.len(), 1);
        assert_eq!(decoded.accounts[0].account.label, "My Demo");
        assert_eq!(decoded.accounts[0].secret.refresh_token.as_deref(), Some("refresh"));
        assert!(decoded.settings.is_some());
        assert!(decrypt_backup(&text, "wrong horse").is_err());
        assert!(encrypt_backup(&payload, "short").is_err());
        assert!(decrypt_backup("{}", "correct horse").is_err());
    }

    #[test]
    fn single_export_is_private_and_portable() {
        let dir = temp_dir();
        crate::dpapi::ensure_local_state_key(&dir).unwrap();
        let mut store = VaultStore::new(&dir);
        store.accounts.push(StoredAccount { id: "other".into(), ..Default::default() });
        let secret = SecretPayload { access_token: Some("one-access".into()),
            login: Some(LoginSecret { password: "exclude".into(), ..Default::default() }), ..Default::default() };
        store.accounts.push(StoredAccount { id: "only".into(), note: "private".into(),
            secret_cipher: Some(store.encrypt_secret(&secret).unwrap()), ..Default::default() });
        assert!(scoped_payload(&store,Some("absent")).is_err());
        let one = scoped_payload(&store, Some("only")).unwrap();
        let text = encrypt_backup(&one, "a long phrase").unwrap();
        let restored = decrypt_backup(&text, "a long phrase").unwrap();
        assert_eq!(restored.accounts.len(), 1);
        assert!(restored.settings.is_none());
        let entry = &restored.accounts[0];
        assert_eq!(entry.secret.access_token, secret.access_token);
        assert!(entry.secret.login.is_none() && entry.account.note.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn restore_merges_into_existing_account_and_creates_new_space() {
        let dir = temp_dir();
        crate::dpapi::ensure_local_state_key(&dir).unwrap();
        let mut store = VaultStore::new(&dir);
        let existing_secret = SecretPayload {
            access_token: Some("old-access".into()),
            refresh_token: Some("old-refresh".into()),
            login: Some(LoginSecret {
                email: "demo@example.test".into(),
                password: "pw".into(),
                totp_secret: Some("JBSWY3DPEHPK3PXP".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        let existing = StoredAccount {
            id: "vault-1".into(),
            space_id: "SP-OLD1".into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            account_id: Some("codex-1".into()),
            email: Some("demo@example.test".into()),
            label: "Local Label".into(),
            note: "local note".into(),
            secret_cipher: Some(store.encrypt_secret(&existing_secret).unwrap()),
            ..Default::default()
        };
        store.accounts.push(existing);

        let mut another = sample_payload().accounts.remove(0);
        another.account.email = Some("another@example.test".into());
        assert!(find_existing(&store, &another).is_none());
        another.account.email = Some("demo@example.test".into());
        another.secret.account_id = Some("other-workspace".into());
        assert!(find_existing(&store, &another).is_none());

        let mut payload = sample_payload();
        payload.accounts[0].account.id = "backup-id".into();
        payload.accounts[0].secret.login = None; // must keep the local login material
        payload.accounts.push(BackupAccount {
            account: StoredAccount {
                id: "new-id".into(),
                auth_mode: "oauth".into(),
                account_id: Some("codex-2".into()),
                email: Some("new@example.test".into()),
                name: Some("New".into()),
                ..Default::default()
            },
            secret: SecretPayload {
                access_token: Some("new-access".into()),
                ..Default::default()
            },
        });

        for entry in payload.accounts {
            let found = find_existing(&store, &entry);
            let (record, _) = build_restored(&store, entry, found.as_ref()).unwrap();
            store.save_account(record).unwrap();
        }
        let updated = store.get_account("vault-1").unwrap();
        assert_eq!(updated.space_id, "SP-OLD1");
        assert_eq!(updated.label, "Local Label");
        assert_eq!(updated.note, "local note");
        let secret = store.decrypt_secret(&updated).unwrap();
        assert_eq!(secret.access_token.as_deref(), Some("access"));
        assert_eq!(secret.refresh_token.as_deref(), Some("refresh"));
        assert!(secret.login.is_some(), "existing login secret must survive restore");
        let added = store.accounts.iter().find(|a| a.account_id.as_deref() == Some("codex-2")).unwrap();
        assert!(!added.space_id.is_empty());
        assert_ne!(added.space_id, "SP-OLD1");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn passphrase_memory_uses_dpapi_and_clears() {
        let dir = temp_dir();
        crate::dpapi::ensure_local_state_key(&dir).unwrap();
        assert!(stored_passphrase(&dir).is_none());
        save_passphrase(&dir, "correct horse").unwrap();
        assert_eq!(stored_passphrase(&dir).as_deref(), Some("correct horse"));
        clear_passphrase(&dir).unwrap();
        assert!(stored_passphrase(&dir).is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
