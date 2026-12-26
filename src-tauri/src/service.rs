use crate::capabilities;
use crate::codex_home;
use crate::credential;
use crate::diagnostics;
use crate::model::*;
use crate::netutil;
use crate::openai::{AuthTokens, OpenAIClient, OpenAiError};
use crate::process;
use crate::quota;
use crate::scanner::{CandidatePayload, LocalScanner};
use crate::store::{AccountPatch, VaultStore};
use crate::totp;
use crate::util;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::net::ToSocketAddrs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const APP_VERSION: &str = "2.0.0";
const DEFAULT_BACKEND_URL: &str = "https://codex-cloud-backend.chatgpt.com/";

pub struct AppState {
    pub store: Mutex<VaultStore>,
    pub scanner: Mutex<LocalScanner>,
    pub data_dir: PathBuf,
    pub capabilities: Mutex<CodexCapabilities>,
    pub network_history: Mutex<Vec<NetworkHistoryEntry>>,
}

impl AppState {
    pub fn new() -> Self {
        let data_dir = util::data_dir();
        let _ = fs::create_dir_all(data_dir.join("logs"));
        let mut store = VaultStore::new(&data_dir);
        store.load();
        let capabilities = capabilities::detect_codex_capabilities();
        let history = load_history(&data_dir);
        Self {
            store: Mutex::new(store),
            scanner: Mutex::new(LocalScanner::new()),
            data_dir,
            capabilities: Mutex::new(capabilities),
            network_history: Mutex::new(history),
        }
    }
}

fn load_history(data_dir: &Path) -> Vec<NetworkHistoryEntry> {
    let path = data_dir.join("logs").join("network-history.jsonl");
    let text = fs::read_to_string(path).unwrap_or_default();
    let mut out: Vec<NetworkHistoryEntry> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<NetworkHistoryEntry>(line).ok())
        .collect();
    if out.len() > 2000 {
        out = out.split_off(out.len() - 2000);
    }
    out
}

fn append_history(data_dir: &Path, entry: &NetworkHistoryEntry) {
    let dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("network-history.jsonl");
    let line = serde_json::to_string(entry).unwrap_or_default();
    use std::io::Write;
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{}", line);
    }
}

fn user_env_state_path(state: &AppState) -> PathBuf {
    state.data_dir.join("logs").join("user-proxy-env.json")
}

fn display_name(account: &StoredAccount) -> String {
    if !account.label.trim().is_empty() {
        return account.label.trim().to_string();
    }
    if let Some(name) = account.name.as_deref().filter(|s| !s.trim().is_empty()) {
        return name.trim().to_string();
    }
    if let Some(email) = account.email.as_deref().filter(|s| !s.trim().is_empty()) {
        return email.trim().to_string();
    }
    "未命名账户".into()
}

fn friendly_openai_error(err: &OpenAiError) -> String {
    match err.code.as_str() {
        "auth" => "凭证无效或已过期，请重新登录 Codex 后同步。".into(),
        "network" => "无法连接 OpenAI，请检查网络或系统代理后重试。".into(),
        "timeout" => "连接 OpenAI 超时，请检查网络或切换代理节点后重试。".into(),
        "rate_limit" => "OpenAI 接口暂时限流，请稍后重试。".into(),
        "server" => "OpenAI 服务暂时不可用，请稍后重试。".into(),
        _ => err.message.clone(),
    }
}

fn active_quota_status(account: &StoredAccount) -> String {
    if account.auth_mode != "oauth" {
        return "ok".into();
    }
    match &account.quota {
        None => "unknown".into(),
        Some(q) if q.limit_reached => "exhausted".into(),
        Some(q) => match util::lowest_remaining(q) {
            Some(rem) if rem <= 15.0 => "low".into(),
            _ => "ok".into(),
        },
    }
}

fn detect_runtime(store: &VaultStore) -> RuntimeDetection {
    let codex_home = codex_home::resolve_shared_codex_home();
    let auth_path = codex_home::resolve_shared_auth_path();
    let inspection = codex_home::inspect_history(&codex_home);
    let auth_file_present = auth_path.is_file();
    let mut local_auth_email = None;
    let mut local_auth_account_id = None;
    if auth_file_present {
        if let Ok(raw) = fs::read_to_string(&auth_path) {
            if let Ok(parsed) = credential::parse_auth_json(&raw) {
                let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
                local_auth_email = meta.email;
                local_auth_account_id = meta.account_id;
            }
        }
    }
    let active = store.active_account_id.as_ref().and_then(|id| store.get_account(id));
    let active_account_name = active.as_ref().map(display_name);
    let auth_matches_active = match &active {
        Some(acc) => {
            let local_id = local_auth_account_id.as_deref().map(|s| s.to_lowercase());
            let acc_id = acc.account_id.as_deref().map(|s| s.to_lowercase());
            if let (Some(a), Some(b)) = (local_id, acc_id) {
                a == b
            } else {
                let local_email = local_auth_email.as_deref().map(|s| s.to_lowercase());
                let acc_email = acc.email.as_deref().map(|s| s.to_lowercase());
                matches!((local_email, acc_email), (Some(a), Some(b)) if a == b)
            }
        }
        None => false,
    };
    let (token_usable, refresh_token_present) = match &active {
        Some(acc) => match store.decrypt_secret(acc) {
            Ok(secret) => {
                let expiry = crate::jwt::token_expiry_ms(secret.access_token.as_deref());
                let usable = secret.access_token.is_some()
                    && expiry.map(|e| e > util::now_ms()).unwrap_or(true);
                (usable, secret.refresh_token.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false))
            }
            Err(_) => (false, acc.has_refresh_token),
        },
        None => (false, false),
    };
    let processes = process::detect_codex_processes();
    let mut issues: Vec<String> = Vec::new();
    if store.accounts.is_empty() {
        issues.push("保险库中还没有账户".into());
    }
    if let Some(acc) = &active {
        if !auth_file_present {
            issues.push("本机还没有 Codex auth.json".into());
        } else if !auth_matches_active {
            issues.push("本机登录与当前账户不一致".into());
        }
        if crate::store::account_needs_relogin(acc) {
            issues.push("当前账户需要重新登录".into());
        }
    }
    RuntimeDetection {
        checked_at: util::now_iso(),
        codex_home: codex_home.to_string_lossy().to_string(),
        auth_file_present,
        local_auth_email,
        local_auth_account_id,
        active_account_id: store.active_account_id.clone(),
        active_account_name,
        auth_matches_active,
        token_usable,
        refresh_token_present,
        active_quota_status: active.as_ref().map(active_quota_status).unwrap_or_else(|| "unknown".into()),
        history_state: if inspection.summary.thread_database_present { "ready".into() } else { "partial".into() },
        session_files: inspection.summary.session_files,
        archived_files: inspection.summary.archived_files,
        codex_process_running: processes.running,
        process_names: processes.names,
        issues,
    }
}

fn snapshot_from_store(store: &VaultStore) -> VaultSnapshot {
    let inspection = codex_home::inspect_history(&codex_home::resolve_shared_codex_home());
    VaultSnapshot {
        accounts: store.accounts.iter().map(|a| store.to_view(a)).collect(),
        settings: store.settings.clone(),
        meta: VaultMeta {
            data_dir: store.data_dir.to_string_lossy().to_string(),
            platform: if cfg!(windows) { "win32".into() } else if cfg!(target_os = "macos") { "darwin".into() } else { "linux".into() },
            app_version: APP_VERSION.into(),
            encryption_available: crate::dpapi::encryption_available(&store.data_dir),
            codex_home: inspection.summary.codex_home.clone(),
            history: Some(inspection.summary),
            codex_paths: crate::scanner::codex_scan_paths(),
            load_warning: store.load_warning.clone(),
        },
        active_account_id: store.active_account_id.clone(),
        runtime: Some(detect_runtime(store)),
        resume_point: store.resume_point.clone(),
    }
}

pub fn get_snapshot_inner(state: &AppState) -> VaultSnapshot {
    let store = state.store.lock().unwrap();
    snapshot_from_store(&store)
}

fn sync_user_env_inner(state: &AppState) {
    let enabled = state.store.lock().unwrap().settings.codex_global_proxy_env;
    let path = user_env_state_path(state);
    if !enabled {
        let _ = netutil::clear_user_proxy_env(&path, false);
        return;
    }
    match netutil::detect_system_proxy() {
        Some(proxy) => {
            let _ = netutil::apply_user_proxy_env(&proxy.url, &path, &proxy.bypass);
        }
        None => {
            let _ = netutil::clear_user_proxy_env(&path, false);
        }
    }
}

fn child_env_for_proxy(proxy: Option<&netutil::SystemProxyInfo>) -> (BTreeMap<String, String>, bool) {
    match proxy {
        Some(info) => {
            let (env, applied, _) = capabilities::codex_child_env(Some(&info.url), &info.bypass);
            (env, applied)
        }
        None => (std::env::vars().collect(), false),
    }
}

fn parse_credential_for_raw(raw: &str) -> Result<credential::ParsedCredential, String> {
    credential::parse_auth_json(raw)
}

fn upsert_from_parsed(
    store: &mut VaultStore,
    parsed: credential::ParsedCredential,
    source: &str,
    source_path: Option<&str>,
    label: Option<&str>,
    note: Option<&str>,
    existing_id: Option<&str>,
) -> Result<AddResult, String> {
    let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
    let cipher = store.encrypt_secret(&parsed.payload)?;
    let now = util::now_iso();
    let existing = existing_id
        .and_then(|id| store.get_account(id))
        .or_else(|| {
            meta.account_id.as_deref().and_then(|id| {
                let lower = id.to_lowercase();
                store
                    .accounts
                    .iter()
                    .find(|a| a.auth_mode == "oauth" && a.account_id.as_deref().map(|v| v.to_lowercase() == lower).unwrap_or(false))
                    .cloned()
            })
        })
        .or_else(|| {
            meta.email.as_deref().and_then(|email| {
                let lower = email.to_lowercase();
                store
                    .accounts
                    .iter()
                    .find(|a| a.auth_mode == "oauth" && a.email.as_deref().map(|v| v.to_lowercase() == lower).unwrap_or(false))
                    .cloned()
            })
        });
    let action = if existing.is_some() { "updated" } else { "created" };
    let mut account = if let Some(old) = existing {
        old
    } else {
        let mut used: HashSet<String> = store.accounts.iter().map(|a| a.space_id.clone()).collect();
        let mut space_id = format!("SP-{}", util::random_suffix(4).to_uppercase());
        while used.contains(&space_id) {
            space_id = format!("SP-{}", util::random_suffix(4).to_uppercase());
        }
        used.clear();
        StoredAccount {
            id: util::new_uuid(),
            space_id,
            source: source.to_string(),
            auth_mode: parsed.auth_mode.clone(),
            created_at: now.clone(),
            updated_at: now.clone(),
            status: "idle".into(),
            token_hint: meta.token_hint.clone(),
            ..Default::default()
        }
    };
    account.source = source.to_string();
    account.auth_mode = parsed.auth_mode.clone();
    account.token_hint = meta.token_hint.clone();
    account.has_refresh_token = meta.has_refresh_token;
    account.email = meta.email.clone();
    account.name = meta.name.clone();
    account.account_id = meta.account_id.clone();
    account.plan_type = meta.plan_type.clone();
    account.user_id = meta.user_id.clone();
    account.token_expires_at = meta.token_expires_at.clone();
    if let Some(path) = source_path {
        account.source_path = Some(path.to_string());
    }
    if let Some(v) = label {
        account.label = v.to_string();
    }
    if let Some(v) = note {
        account.note = v.to_string();
    }
    account.last_refreshed_at = parsed.last_refresh.clone().or(account.last_refreshed_at);
    account.secret_cipher = Some(cipher);
    account.status = "idle".into();
    account.status_code = None;
    account.status_message = None;
    let saved = store.save_account(account)?;
    Ok(AddResult {
        account_id: saved.id,
        snapshot: snapshot_from_store(store),
        action: action.into(),
        refresh_error: None,
    })
}

async fn refresh_account_by_id(state: &AppState, account_id: &str) -> Result<(), String> {
    let account = {
        let store = state.store.lock().unwrap();
        store
            .get_account(account_id)
            .ok_or_else(|| "账户不存在或已被移除。".to_string())?
    };
    if account.auth_mode != "oauth" {
        return Ok(());
    }
    let mut secret = {
        let store = state.store.lock().unwrap();
        store.decrypt_secret(&account)?
    };
    let client = OpenAIClient;
    let mut refreshed = false;
    let mut refresh_error: Option<String> = None;

    let expiry = crate::jwt::token_expiry_ms(secret.access_token.as_deref());
    let needs_refresh = secret.access_token.is_none()
        || expiry.map(|e| e <= util::now_ms() + 60_000).unwrap_or(false);
    if needs_refresh {
        if let Some(refresh_token) = secret.refresh_token.as_deref().filter(|s| !s.trim().is_empty()) {
            match client.refresh_tokens(refresh_token).await {
                Ok(tokens) => {
                    secret.access_token = Some(tokens.access_token);
                    if let Some(rt) = tokens.refresh_token {
                        secret.refresh_token = Some(rt);
                    }
                    if let Some(idt) = tokens.id_token {
                        secret.id_token = Some(idt);
                    }
                    refreshed = true;
                }
                Err(err) => {
                    refresh_error = Some(friendly_openai_error(&err));
                }
            }
        }
    }

    let access = match secret.access_token.clone() {
        Some(a) if !a.trim().is_empty() => a,
        _ => {
            let message = refresh_error.unwrap_or_else(|| "凭证缺少访问令牌，请重新登录 Codex 后同步。".into());
            return store_refresh_failure(state, account_id, &message, "auth");
        }
    };
    let account_id_header = account.account_id.clone().or_else(|| secret.account_id.clone());
    let tokens = AuthTokens { access_token: access, account_id: account_id_header };

    let usage_raw = match client.fetch_usage(&tokens).await {
        Ok(v) => v,
        Err(err) => {
            let message = friendly_openai_error(&err);
            let code = match err.code.as_str() {
                "auth" => "auth",
                "network" | "timeout" => "network",
                _ => "unknown",
            };
            return store_refresh_failure(state, account_id, &message, code);
        }
    };
    let fetched_at = util::now_iso();
    let quota_snapshot = match quota::normalize_usage_response(&usage_raw, &fetched_at) {
        Ok(q) => q,
        Err(err) => return store_refresh_failure(state, account_id, &err, "unknown"),
    };
    let mut subscription = account.subscription.clone();
    let mut plan_type = account.plan_type.clone().or(quota_snapshot.plan_type.clone());
    if let Ok(check_raw) = client.fetch_accounts_check(&tokens).await {
        let parsed = quota::parse_account_check(&check_raw, tokens.account_id.as_deref(), &util::now_iso());
        if let Some(sub) = parsed.subscription {
            subscription = Some(sub);
        }
        if let Some(plan) = parsed.plan_type {
            plan_type = Some(plan);
        }
    }
    let meta = credential::describe_payload(&secret, "oauth");

    {
        let mut store = state.store.lock().unwrap();
        let mut next = account.clone();
        next.email = meta.email.clone().or(next.email);
        next.name = meta.name.clone().or(next.name);
        next.account_id = meta.account_id.clone().or(next.account_id);
        next.user_id = meta.user_id.clone().or(next.user_id);
        next.token_hint = meta.token_hint.clone();
        next.has_refresh_token = meta.has_refresh_token;
        next.token_expires_at = meta.token_expires_at.clone();
        next.plan_type = plan_type;
        next.quota = Some(quota_snapshot);
        next.subscription = subscription;
        next.status = "ok".into();
        next.status_code = None;
        next.status_message = None;
        next.last_synced_at = Some(fetched_at.clone());
        if refreshed {
            next.last_refreshed_at = Some(fetched_at.clone());
        }
        next.secret_cipher = Some(store.encrypt_secret(&secret)?);
        store.save_account(next)?;
    }
    Ok(())
}

fn store_refresh_failure(state: &AppState, account_id: &str, message: &str, code: &str) -> Result<(), String> {
    let mut store = state.store.lock().unwrap();
    let mut next = store.get_account(account_id).ok_or_else(|| "账户不存在或已被移除。".to_string())?;
    next.status = if code == "auth" { "reauth".into() } else { "error".into() };
    next.status_code = Some(code.to_string());
    next.status_message = Some(message.to_string());
    next.last_synced_at = Some(util::now_iso());
    let _ = store.save_account(next);
    Err(message.to_string())
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_snapshot(state: tauri::State<'_, AppState>) -> VaultSnapshot {
    sync_user_env_inner(&state);
    get_snapshot_inner(&state)
}

#[tauri::command]
pub fn scan_local(state: tauri::State<'_, AppState>) -> ScanResult {
    let store = state.store.lock().unwrap();
    let mut scanner = state.scanner.lock().unwrap();
    scanner.scan(&store.accounts)
}

#[tauri::command]
pub fn import_local(state: tauri::State<'_, AppState>, candidate_id: String) -> Result<AddResult, String> {
    let payload: CandidatePayload = {
        let scanner = state.scanner.lock().unwrap();
        scanner
            .take_candidate(&candidate_id)
            .ok_or_else(|| "凭证候选已失效，请重新扫描。".to_string())?
    };
    let parsed = parse_credential_for_raw(&payload.raw)?;
    let mut store = state.store.lock().unwrap();
    upsert_from_parsed(
        &mut store,
        parsed,
        "local",
        Some(&payload.path),
        None,
        None,
        None,
    )
}

#[tauri::command]
pub fn add_credential(state: tauri::State<'_, AppState>, input: AddCredentialInput) -> Result<AddResult, String> {
    let mut store = state.store.lock().unwrap();
    match input {
        AddCredentialInput::AuthJson { raw, label, note } => {
            let parsed = parse_credential_for_raw(&raw)?;
            upsert_from_parsed(
                &mut store,
                parsed,
                "manual",
                None,
                label.as_deref(),
                note.as_deref(),
                None,
            )
        }
        AddCredentialInput::Fields {
            label,
            note,
            access_token,
            refresh_token,
            id_token,
            account_id,
        } => {
            let parsed = credential::parse_manual_fields(
                &access_token,
                refresh_token.as_deref(),
                id_token.as_deref(),
                account_id.as_deref(),
            )?;
            upsert_from_parsed(
                &mut store,
                parsed,
                "manual",
                None,
                label.as_deref(),
                note.as_deref(),
                None,
            )
        }
    }
}

#[tauri::command]
pub fn update_account(state: tauri::State<'_, AppState>, id: String, patch: Value) -> Result<VaultSnapshot, String> {
    let mut store = state.store.lock().unwrap();
    let clean = AccountPatch {
        label: patch.get("label").and_then(|v| v.as_str()).map(|s| s.to_string()),
        note: patch.get("note").and_then(|v| v.as_str()).map(|s| s.to_string()),
        ..Default::default()
    };
    store.update_account(&id, clean)?;
    Ok(snapshot_from_store(&store))
}

#[tauri::command]
pub fn remove_account(state: tauri::State<'_, AppState>, id: String) -> Result<VaultSnapshot, String> {
    let mut store = state.store.lock().unwrap();
    if !store.remove_account(&id)? {
        return Err("账户不存在或已被移除。".into());
    }
    Ok(snapshot_from_store(&store))
}

#[tauri::command]
pub async fn refresh_accounts(state: tauri::State<'_, AppState>, account_id: Option<String>) -> Result<RefreshResult, String> {
    let ids: Vec<String> = {
        let store = state.store.lock().unwrap();
        match account_id {
            Some(id) => vec![id],
            None => store.accounts.iter().map(|a| a.id.clone()).collect(),
        }
    };
    let mut ok_count = 0u32;
    let mut failed_count = 0u32;
    for id in ids {
        match refresh_account_by_id(&state, &id).await {
            Ok(()) => ok_count += 1,
            Err(_) => failed_count += 1,
        }
    }
    let snapshot = get_snapshot_inner(&state);
    Ok(RefreshResult {
        snapshot,
        ok_count,
        failed_count,
        auto_switch: None,
    })
}

fn task_checkpoint_for_store() -> TaskCheckpoint {
    let codex_home = codex_home::resolve_shared_codex_home();
    let inspection = codex_home::inspect_history(&codex_home);
    codex_home::read_task_checkpoint(
        &codex_home,
        inspection.summary.session_files,
        inspection.summary.archived_files,
    )
}

#[tauri::command]
pub async fn switch_account(state: tauri::State<'_, AppState>, account_id: String) -> Result<SwitchResult, String> {
    let _ = refresh_account_by_id(&state, &account_id).await;
    let now = util::now_iso();
    let (from_id, from_name, target, secret, history_before, task, was_running, closed, preferred_path, proxy) = {
        let store = state.store.lock().unwrap();
        let target = store
            .get_account(&account_id)
            .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
        if target.auth_mode != "oauth" {
            return Err("API Key 凭证仅支持保存，不能切换为 Codex 登录账户。".into());
        }
        if target.status == "reauth" || (target.status == "error" && target.status_code.as_deref() == Some("auth")) {
            return Err(target.status_message.clone().unwrap_or_else(|| "目标账户凭证已失效，请重新登录。".into()));
        }
        let secret = store.decrypt_secret(&target)?;
        if secret.access_token.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true) {
            return Err("目标账户缺少访问令牌，请重新登录。".into());
        }
        let from_id = store.active_account_id.clone();
        let from_name = from_id.as_ref().and_then(|id| store.get_account(id)).map(|a| display_name(&a));
        let codex_home = codex_home::resolve_shared_codex_home();
        let history_before = codex_home::inspect_history(&codex_home);
        let task = task_checkpoint_for_store();
        let detection = process::detect_codex_processes();
        let was_running = detection.running;
        let mut closed = 0u32;
        let mut preferred_path = None;
        if was_running {
            let result = process::close_codex_processes(&detection.processes);
            closed = result.closed;
            if result.failed > 0 {
                return Err(format!("Codex 仍有 {} 个进程未能关闭，请手动退出后重试。", result.failed));
            }
            preferred_path = result.paths.first().cloned();
        }
        let proxy = netutil::detect_system_proxy();
        (from_id, from_name, target, secret, history_before, task, was_running, closed, preferred_path, proxy)
    };

    let auth_path = codex_home::resolve_shared_auth_path();
    let base_raw = fs::read_to_string(&auth_path).ok();
    let base_json: Option<Value> = base_raw.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok());
    let last_refresh = target.last_refreshed_at.clone().unwrap_or_else(|| now.clone());
    let content = codex_home::serialize_codex_auth(&secret, target.account_id.as_deref(), &last_refresh, base_json.as_ref());
    codex_home::atomic_write_codex_file(&auth_path, &content).map_err(|e| format!("写入 Codex auth.json 失败：{}", e))?;

    let to_name = display_name(&target);
    let task_title = if task.title.trim().is_empty() { "继续上次 Codex 会话".to_string() } else { task.title.clone() };
    let prompt = codex_home::build_resume_prompt(&task_title, task.cwd.as_deref(), from_name.as_deref(), &to_name);
    let resume = ResumePoint {
        id: util::new_uuid(),
        created_at: now.clone(),
        status: "pending".into(),
        from_account_id: from_id.clone(),
        from_account_name: from_name.clone(),
        to_account_id: target.id.clone(),
        to_account_name: to_name.clone(),
        task: task.clone(),
        prompt: prompt.clone(),
    };

    let mut launch_error: Option<String> = None;
    let mut relaunched = false;
    let mut launched_path: Option<String> = None;
    if was_running {
        let (child_env, applied) = child_env_for_proxy(proxy.as_ref());
        let launch = process::launch_codex_app(
            preferred_path.as_deref(),
            if applied { Some(&child_env) } else { None },
        );
        if launch.launched {
            relaunched = true;
            launched_path = launch.path;
        } else {
            launch_error = launch.error;
        }
    }

    let (snapshot, runtime, history_after) = {
        let mut store = state.store.lock().unwrap();
        store.set_active_account_id(Some(target.id.clone()))?;
        store.set_resume_point(Some(resume.clone()))?;
        let snapshot = snapshot_from_store(&store);
        let runtime = snapshot.runtime.clone().unwrap_or_default();
        let history_after = codex_home::inspect_history(&codex_home::resolve_shared_codex_home());
        (snapshot, runtime, history_after)
    };
    let history_unchanged = codex_home::history_equals(&history_before, &history_after);
    let mut warnings = Vec::new();
    if let Some(err) = launch_error {
        warnings.push(format!("Codex 未能自动重新打开：{}", err));
    }
    let stages = vec![
        SwitchStage { key: "prepare".into(), label: "准备目标账户".into(), status: "done".into(), detail: Some("凭证有效".into()) },
        SwitchStage { key: "capture".into(), label: "保护当前登录".into(), status: "done".into(), detail: Some("保留当前本机 auth.json 字段".into()) },
        SwitchStage { key: "checkpoint".into(), label: "记录任务断点".into(), status: "done".into(), detail: Some(task_title.clone()) },
        SwitchStage {
            key: "close".into(),
            label: "关闭 Codex".into(),
            status: if was_running { "done".into() } else { "skipped".into() },
            detail: Some(if was_running { format!("已关闭 {} 个进程", closed) } else { "Codex 未运行".into() }),
        },
        SwitchStage { key: "write".into(), label: "写入 auth.json".into(), status: "done".into(), detail: Some(auth_path.to_string_lossy().to_string()) },
        SwitchStage { key: "verify".into(), label: "校验登录".into(), status: "done".into(), detail: Some(if runtime.auth_matches_active { "本机登录已匹配".into() } else { "已写入，等待 Codex 读取".into() }) },
        SwitchStage {
            key: "relaunch".into(),
            label: "重开 Codex".into(),
            status: if relaunched { "done".into() } else if was_running { "failed".into() } else { "skipped".into() },
            detail: launched_path.clone().or_else(|| Some(if was_running { "未重新打开".into() } else { "无需重开".into() })),
        },
        SwitchStage { key: "resume".into(), label: "生成续接指令".into(), status: "done".into(), detail: Some("已保存任务断点".into()) },
    ];
    let checks = vec![
        SwitchCheck { id: "credential".into(), label: "目标凭证有效".into(), status: "pass".into(), detail: "已刷新或仍处于有效期内".into() },
        SwitchCheck {
            id: "history".into(),
            label: "历史完整性".into(),
            status: if history_unchanged { "pass".into() } else { "warn".into() },
            detail: if history_unchanged { "会话与索引未发生变动".into() } else { "检测到历史文件发生变化".into() },
        },
        SwitchCheck {
            id: "auth".into(),
            label: "本机登录".into(),
            status: if runtime.auth_matches_active { "pass".into() } else { "warn".into() },
            detail: if runtime.auth_matches_active { "auth.json 与目标账户一致".into() } else { "等待 Codex 重新读取".into() },
        },
        SwitchCheck {
            id: "network".into(),
            label: "代理环境".into(),
            status: if proxy.is_some() { "pass".into() } else { "warn".into() },
            detail: proxy.as_ref().map(|p| format!("已同步 {}", p.url)).unwrap_or_else(|| "当前未检测到系统代理".into()),
        },
    ];
    Ok(SwitchResult {
        snapshot,
        account_id: target.id.clone(),
        switched_at: now,
        refresh_error: None,
        backup: "preserved".into(),
        history: SwitchHistoryResult {
            summary: history_after.summary.clone(),
            preserved_count: history_after.summary.session_files + history_after.summary.archived_files,
            history_unchanged,
        },
        stages,
        checks,
        runtime,
        resume_point: Some(resume),
        reason: "manual".into(),
        target_quota: active_quota_status(&target),
        process_control: SwitchProcessControl {
            was_running,
            closed,
            close_failed: 0,
            relaunched,
            launched_path,
            launch_error: warnings.first().cloned(),
        },
        warnings,
    })
}

#[tauri::command]
pub fn resume_action(state: tauri::State<'_, AppState>, id: String, action: String) -> Result<ResumeActionResult, String> {
    let mut store = state.store.lock().unwrap();
    let mut prompt = None;
    let mut rp = store.resume_point.clone();
    if let Some(point) = rp.as_mut() {
        if point.id != id {
            return Err("续接记录已失效。".into());
        }
        if action == "dismiss" {
            point.status = "dismissed".into();
        } else {
            prompt = Some(point.prompt.clone());
            point.status = "resumed".into();
        }
        store.set_resume_point(Some(point.clone()))?;
    }
    Ok(ResumeActionResult {
        snapshot: snapshot_from_store(&store),
        prompt,
    })
}

#[tauri::command]
pub fn update_settings(state: tauri::State<'_, AppState>, patch: Value) -> Result<VaultSnapshot, String> {
    let mut store = state.store.lock().unwrap();
    store.update_settings(&patch)?;
    let snapshot = snapshot_from_store(&store);
    drop(store);
    sync_user_env_inner(&state);
    Ok(snapshot)
}

#[tauri::command]
pub fn totp_code(state: tauri::State<'_, AppState>, account_id: String) -> Result<TotpCodeResult, String> {
    let store = state.store.lock().unwrap();
    let account = store.get_account(&account_id).ok_or_else(|| "账户不存在或已被移除。".to_string())?;
    let secret = store.decrypt_secret(&account)?;
    let login = secret.login.ok_or_else(|| "该账户未保存登录/TOTP 信息。".to_string())?;
    let raw = login.totp_secret.ok_or_else(|| "该账户未配置 TOTP。".to_string())?;
    totp::generate_totp(
        &raw,
        login.totp_digits,
        login.totp_period.map(|v| v as u64),
        login.totp_algorithm.as_deref(),
        util::now_ms(),
    )
}

#[tauri::command]
pub fn open_codex(state: tauri::State<'_, AppState>) -> Result<CodexAppControlResult, String> {
    let detection = process::detect_codex_processes();
    let snapshot = get_snapshot_inner(&state);
    if detection.running {
        return Ok(CodexAppControlResult {
            action: "open".into(),
            changed: false,
            already_running: Some(true),
            launched: Some(true),
            message: "Codex 已在运行".into(),
            snapshot,
            ..Default::default()
        });
    }
    let proxy = netutil::detect_system_proxy();
    let (env, applied) = child_env_for_proxy(proxy.as_ref());
    let launch = process::launch_codex_app(None, if applied { Some(&env) } else { None });
    if !launch.launched {
        return Err(launch.error.unwrap_or_else(|| "未能打开 Codex。".into()));
    }
    Ok(CodexAppControlResult {
        action: "open".into(),
        changed: true,
        was_running: Some(false),
        launched: Some(true),
        path: launch.path,
        message: if applied { "已通过系统代理打开 Codex".into() } else { "已打开 Codex".into() },
        snapshot: get_snapshot_inner(&state),
        ..Default::default()
    })
}

#[tauri::command]
pub fn close_codex(state: tauri::State<'_, AppState>) -> Result<CodexAppControlResult, String> {
    let detection = process::detect_codex_processes();
    let snapshot = get_snapshot_inner(&state);
    if !detection.running {
        return Ok(CodexAppControlResult {
            action: "close".into(),
            changed: false,
            was_running: Some(false),
            message: "Codex 未在运行".into(),
            snapshot,
            ..Default::default()
        });
    }
    let result = process::close_codex_processes(&detection.processes);
    let after = process::detect_codex_processes();
    Ok(CodexAppControlResult {
        action: "close".into(),
        changed: result.closed > 0,
        was_running: Some(true),
        closed: Some(result.closed),
        failed: Some(if after.running { result.failed.max(1) } else { 0 }),
        message: if after.running { "Codex 未能完全关闭".into() } else { "已关闭 Codex".into() },
        snapshot: get_snapshot_inner(&state),
        ..Default::default()
    })
}

#[tauri::command]
pub fn repair_codex_network(state: tauri::State<'_, AppState>) -> Result<CodexNetworkRepairResult, String> {
    let proxy = netutil::detect_system_proxy()
        .ok_or_else(|| "未检测到可用的系统 HTTP 代理。请先启动 VPN/代理后重试。".to_string())?;
    let (env, applied) = child_env_for_proxy(Some(&proxy));
    let detection = process::detect_codex_processes();
    let was_running = detection.running;
    let mut preferred = None;
    if was_running {
        let closed = process::close_codex_processes(&detection.processes);
        if process::detect_codex_processes().running {
            return Err("Codex 正在运行且无法关闭，请手动退出 Codex 后重试。".into());
        }
        preferred = closed.paths.first().cloned();
    }
    let launch = process::launch_codex_app(
        preferred.as_deref(),
        if applied { Some(&env) } else { None },
    );
    if !launch.launched {
        return Err(launch.error.unwrap_or_else(|| "未能启动 Codex。".into()));
    }
    let enabled = state.store.lock().unwrap().settings.codex_global_proxy_env;
    if enabled {
        let _ = netutil::apply_user_proxy_env(&proxy.url, &user_env_state_path(&state), &proxy.bypass);
    }
    let action = if was_running { "重启" } else { "打开" };
    let ok_host = netutil::proxy_host_label(&proxy.url);
    let message = if launch.env_applied.unwrap_or(false) || applied {
        format!("已应用系统代理 {} 并{} Codex（durable WebSocket 已注入环境变量）", ok_host, action)
    } else {
        format!("已{} Codex，但未能注入代理环境变量；durable WebSocket 仍会直连", action)
    };
    Ok(CodexNetworkRepairResult {
        proxy_url: Some(proxy.url),
        proxy_source: Some(proxy.source),
        was_running,
        launched: true,
        env_applied: launch.env_applied.unwrap_or(false) || applied,
        message,
        snapshot: get_snapshot_inner(&state),
    })
}

#[tauri::command]
pub fn codex_capabilities(state: tauri::State<'_, AppState>) -> CodexCapabilities {
    state.capabilities.lock().unwrap().clone()
}

#[tauri::command]
pub fn refresh_capabilities(state: tauri::State<'_, AppState>) -> CodexCapabilities {
    let caps = capabilities::detect_codex_capabilities();
    *state.capabilities.lock().unwrap() = caps.clone();
    caps
}

#[tauri::command]
pub fn diagnostics_summary(state: tauri::State<'_, AppState>) -> DiagnosticsSummary {
    let caps = state.capabilities.lock().unwrap().clone();
    let mut summary = diagnostics::scan(&state.data_dir, &caps);
    if !process::detect_codex_processes().running {
        if let Some(reconnect) = summary.codex_reconnects.as_mut() {
            reconnect.active = false;
        }
    }
    summary
}

#[tauri::command]
pub fn diagnostics_clear(state: tauri::State<'_, AppState>) -> Result<DiagnosticsSummary, String> {
    diagnostics::clear_diagnostics(&state.data_dir)?;
    Ok(diagnostics_summary(state))
}

#[tauri::command]
pub async fn network_probe(state: tauri::State<'_, AppState>) -> Result<NetworkHealthSnapshot, String> {
    sync_user_env_inner(&state);
    let caps = state.capabilities.lock().unwrap().clone();
    let target = std::env::var("CODEXVAULT_CODEX_BACKEND_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_BACKEND_URL.to_string());
    let proxy = netutil::detect_system_proxy();
    let listening = proxy
        .as_ref()
        .map(|p| netutil::check_tcp_reachable(Some(&p.url), 1500))
        .unwrap_or(false);
    let host = url::Url::parse(&target).ok().and_then(|u| u.host_str().map(|s| s.to_string())).unwrap_or_else(|| target.clone());
    let (dns_ok, dns_addresses, dns_error) = match tokio::task::spawn_blocking({
        let host = host.clone();
        move || {
            let mut addrs = Vec::new();
            match (host.as_str(), 443u16).to_socket_addrs() {
                Ok(iter) => {
                    for addr in iter {
                        addrs.push(addr.ip().to_string());
                    }
                    if addrs.is_empty() { (false, addrs, Some("未解析到地址".into())) } else { (true, addrs, None) }
                }
                Err(err) => (false, addrs, Some(err.to_string())),
            }
        }
    })
    .await
    {
        Ok(v) => v,
        Err(err) => (false, Vec::new(), Some(err.to_string())),
    };
    let via = if let Some(p) = proxy.as_ref() {
        http_probe(&target, Some(&p.url), 4000).await
    } else {
        ProbeCheck { probed: Some(false), ..Default::default() }
    };
    let direct_probed = proxy.is_none() || via.ok != Some(true);
    let direct = if direct_probed {
        http_probe(&target, None, 4000).await
    } else {
        ProbeCheck { probed: Some(false), ..Default::default() }
    };
    let codex_running = process::detect_codex_processes().running;
    let diag = diagnostics::scan(&state.data_dir, &caps);
    let reconnect = diag.codex_reconnects.unwrap_or_default();
    let reconnect_active = codex_running && reconnect.active;
    let proxy_configured = proxy.is_some();
    let via_ok = proxy.is_some() && via.ok == Some(true);
    let direct_ok = direct.ok == Some(true);
    let host_label = proxy.as_ref().map(|p| netutil::proxy_host_label(&p.url)).unwrap_or_default();
    let (cause, severity, title, detail, advice) = if !proxy_configured {
        if direct_ok {
            ("direct-ok", "ok", "直连可用", format!("系统未配置 HTTP(S) 代理，Codex 后端 {} 可直连访问。", target), "无需处理。")
        } else {
            (
                "no-proxy",
                "danger",
                "未配置代理且直连不可用",
                format!("系统没有可用的 HTTP(S) 代理，直连 {} 失败{}。", target, direct.error.as_deref().map(|e| format!("（{}）", e)).unwrap_or_default()),
                "请先启动 VPN/代理（如 FlClash），或检查本机网络。",
            )
        }
    } else if !listening {
        (
            "proxy-down",
            "danger",
            "系统代理未启动",
            format!("系统代理 {} 当前没有进程监听。", host_label),
            "请在代理客户端中开启系统代理，或重新打开代理。",
        )
    } else if !dns_ok {
        (
            "dns",
            "warn",
            "DNS 解析异常",
            format!("无法解析 {}{}。", target, dns_error.as_deref().map(|e| format!("（{}）", e)).unwrap_or_default()),
            "可执行「清理网络残留」刷新 DNS 缓存后重试。",
        )
    } else if !via_ok {
        (
            "proxy-upstream",
            "danger",
            "代理可达但连不上 Codex 后端",
            format!("经代理 {} 访问 {} 失败{}。", host_label, target, via.error.as_deref().map(|e| format!("（{}）", e)).unwrap_or_default()),
            "代理节点或分流规则可能异常，可切换节点后重试。",
        )
    } else if codex_running && reconnect.active {
        (
            "codex-reconnect",
            "warn",
            "代理链路正常，但 Codex 仍在重连",
            format!("经代理访问 {} 正常，但 Codex 日志仍有未恢复的重连记录{}。", target, reconnect.last_message.as_deref().map(|m| format!("（{}）", m)).unwrap_or_default()),
            "Codex 可能未带代理环境启动，执行「应用代理并重启 Codex」；1.6.3+ 会注入 NODE_USE_ENV_PROXY。",
        )
    } else {
        ("healthy", "ok", "网络正常", format!("代理 {} 与 Codex 后端链路均可用{}。", host_label, if codex_running { "，Codex 连接稳定" } else { "" }), "无需处理。")
    };
    let checked_at = util::now_iso();
    let probe = NetworkProbeResult {
        checked_at: checked_at.clone(),
        cause: cause.into(),
        severity: severity.into(),
        title: title.into(),
        detail,
        advice: advice.into(),
        target: target.clone(),
        proxy: ProbeProxy {
            configured: proxy_configured,
            url: proxy.as_ref().map(|p| p.url.clone()),
            source: proxy.as_ref().map(|p| p.source.clone()),
            listening,
            owner: None,
        },
        dns: ProbeDns {
            ok: dns_ok,
            addresses: if dns_addresses.is_empty() { None } else { Some(dns_addresses) },
            error: dns_error,
        },
        via_proxy: via,
        direct,
        codex: ProbeCodex {
            running: codex_running,
            reconnect_count: reconnect.count,
            reconnect_active,
            last_reconnect_at: reconnect.last_at.clone(),
            last_reconnect_message: reconnect.last_message.clone(),
            last_connected_at: reconnect.last_connected_at.clone(),
        },
    };
    let entry = NetworkHistoryEntry {
        at: checked_at,
        cause: cause.into(),
        severity: severity.into(),
        proxy_listening: listening,
        via_proxy_ok: via_ok,
        via_proxy_latency_ms: probe.via_proxy.latency_ms,
        direct_ok,
        codex_running,
        reconnect_count: reconnect.count,
        reconnect_active,
    };
    append_history(&state.data_dir, &entry);
    let mut history = state.network_history.lock().unwrap();
    history.push(entry);
    if history.len() > 2000 {
        let keep = history.len() - 2000;
        *history = history.split_off(keep);
    }
    let summary = summarize_history(&history);
    let user_env = network_user_env(&state);
    let (auto_restart_proxy, codex_global_proxy_env) = {
        let store = state.store.lock().unwrap();
        (store.settings.auto_restart_proxy, store.settings.codex_global_proxy_env)
    };
    let injection = if caps.env_proxy_required {
        "legacy".to_string()
    } else if caps.native_system_proxy {
        "native".to_string()
    } else {
        "off".to_string()
    };
    let injection_detail = if caps.env_proxy_required {
        "核心可原生读取系统代理，但 Electron durable WebSocket 仍需注入 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY；启动、切换与修复都会自动注入。"
    } else if caps.native_system_proxy {
        "新版 Codex 自行读取系统代理，无需注入代理环境变量。"
    } else {
        "当前未检测到可用的系统代理能力。"
    };
    Ok(NetworkHealthSnapshot {
        probe,
        history: summary,
        user_env,
        proxy_control_enabled: true,
        auto_restart_proxy,
        codex_global_proxy_env,
        codex: Some(CodexCapabilityPolicy {
            capabilities: caps,
            injection,
            injection_detail: Some(injection_detail.into()),
        }),
        realtime: diag.codex_realtime,
    })
}

fn network_user_env(_state: &AppState) -> NetworkUserEnvState {
    if !cfg!(windows) {
        return NetworkUserEnvState::default();
    }
    let values = netutil::read_user_proxy_env();
    let selected: BTreeMap<String, String> = ["HTTPS_PROXY", "HTTP_PROXY", "NODE_USE_ENV_PROXY", "NO_PROXY"]
        .iter()
        .filter_map(|k| values.get(*k).map(|v| (k.to_string(), v.clone())))
        .collect();
    NetworkUserEnvState {
        supported: true,
        applied: selected.get("NODE_USE_ENV_PROXY").map(|s| s == "1").unwrap_or(false)
            && selected.get("HTTPS_PROXY").map(|s| !s.is_empty()).unwrap_or(false),
        values: selected,
    }
}

async fn http_probe(url: &str, proxy: Option<&str>, timeout_ms: u64) -> ProbeCheck {
    let started = Instant::now();
    let mut builder = reqwest::Client::builder().timeout(Duration::from_millis(timeout_ms));
    if let Some(proxy_url) = proxy {
        builder = builder.no_proxy();
        match reqwest::Proxy::all(proxy_url) {
            Ok(p) => builder = builder.proxy(p),
            Err(err) => {
                return ProbeCheck {
                    ok: Some(false),
                    error: Some(err.to_string()),
                    probed: Some(true),
                    ..Default::default()
                }
            }
        }
    } else {
        builder = builder.no_proxy();
    }
    let client = match builder.build() {
        Ok(c) => c,
        Err(err) => {
            return ProbeCheck {
                ok: Some(false),
                error: Some(err.to_string()),
                probed: Some(true),
                ..Default::default()
            }
        }
    };
    match client.get(url).send().await {
        Ok(resp) => ProbeCheck {
            ok: Some(true),
            status: Some(resp.status().as_u16()),
            latency_ms: Some(started.elapsed().as_millis() as u64),
            error: None,
            probed: Some(true),
        },
        Err(err) => ProbeCheck {
            ok: Some(false),
            status: None,
            latency_ms: Some(started.elapsed().as_millis() as u64),
            error: Some(if err.is_timeout() { "连接超时".into() } else { err.to_string() }),
            probed: Some(true),
        },
    }
}

fn summarize_history(entries: &[NetworkHistoryEntry]) -> NetworkHistorySummary {
    let now_secs = chrono::Utc::now().timestamp();
    let window_minutes = 60u32;
    let recent: Vec<&NetworkHistoryEntry> = entries
        .iter()
        .filter(|e| {
            chrono::DateTime::parse_from_rfc3339(&e.at)
                .map(|d| now_secs - d.timestamp() <= (window_minutes as i64) * 60)
                .unwrap_or(false)
        })
        .collect();
    let total = recent.len() as u32;
    let ok = recent.iter().filter(|e| e.severity == "ok").count() as u32;
    let mut by_cause = Map::new();
    for entry in &recent {
        let count = by_cause.get(&entry.cause).and_then(|v| v.as_u64()).unwrap_or(0);
        by_cause.insert(entry.cause.clone(), json!(count + 1));
    }
    let bucket_count = 10usize;
    let bucket_secs = (window_minutes as i64 * 60) / bucket_count as i64;
    let now_dt = chrono::Utc::now();
    let mut buckets: Vec<NetworkHistoryBucket> = (0..bucket_count)
        .map(|i| {
            let start = now_dt - chrono::Duration::seconds((bucket_count - 1 - i) as i64 * bucket_secs);
            NetworkHistoryBucket {
                start: start.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                ..Default::default()
            }
        })
        .collect();
    for entry in &recent {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&entry.at) {
            let age = now_secs - dt.timestamp();
            if age >= 0 && age < (window_minutes as i64) * 60 {
                let idx = bucket_count - 1 - ((age / bucket_secs) as usize).min(bucket_count - 1);
                match entry.severity.as_str() {
                    "ok" => buckets[idx].ok += 1,
                    "warn" => buckets[idx].warn += 1,
                    _ => buckets[idx].danger += 1,
                }
            }
        }
    }
    NetworkHistorySummary {
        window_minutes,
        total,
        ok_rate: if total > 0 { (ok as f64) / (total as f64) } else { 0.0 },
        by_cause,
        buckets,
        latest: entries.last().cloned(),
    }
}

#[tauri::command]
pub fn clear_network_history(state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.network_history.lock().unwrap().clear();
    let path = state.data_dir.join("logs").join("network-history.jsonl");
    fs::write(path, "").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_data_dir(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let dir = state.data_dir.clone();
    #[cfg(windows)]
    {
        Command::new("explorer.exe").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn report_client_error(state: tauri::State<'_, AppState>, message: String, stack: Option<String>) -> Result<(), String> {
    diagnostics::append_app_error(&state.data_dir, "renderer", &message, stack.as_deref());
    Ok(())
}

#[allow(dead_code)]
fn _unused_imports(_: &Path) {}
