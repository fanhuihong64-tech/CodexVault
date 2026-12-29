mod parse;
use super::{snapshot_from_store, AppState};
use crate::{
    credential,
    model::{AddCredentialInput, AddResult, ScanResult, StoredAccount},
    scanner::CandidatePayload,
    store::VaultStore,
    util,
};

pub(crate) fn upsert_from_parsed(
    store: &mut VaultStore,
    parsed: credential::ParsedCredential,
    source: &str,
    source_path: Option<&str>,
    label: Option<&str>,
    note: Option<&str>,
    existing_id: Option<&str>,
) -> Result<AddResult, String> {
    parse::verify(&parsed)?;
    let mut meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
    let now = util::now_iso();
    let existing = existing_id
        .and_then(|id| store.get_account(id))
        .or_else(|| {
            store
                .accounts
                .iter()
                .find(|a| crate::login::matches_identity(a, &meta))
                .cloned()
        });
    let mut payload = parsed.payload;
    if let Some(old) = &existing {
        if !crate::login::matches_identity(old, &meta) {
            return Err("登录身份不匹配，请重新选择账户。".into());
        }
        if let Ok(previous) = store.decrypt_secret(old) {
            payload.login = previous.login;
            if payload.access_token == previous.access_token {
                payload.refresh_token = payload.refresh_token.or(previous.refresh_token);
                payload.id_token = payload.id_token.or(previous.id_token);
                meta = credential::describe_payload(&payload, &parsed.auth_mode);
            }
        }
    }
    let cipher = store.encrypt_secret(&payload)?;
    let action = if existing.is_some() {
        "updated"
    } else {
        "created"
    };

    // The store allocates a fresh space only after checking existing directories.
    let mut account = existing.unwrap_or_else(|| StoredAccount {
        id: util::new_uuid(),
        created_at: now,
        ..Default::default()
    });
    account.source = source.to_string();
    account.auth_mode = parsed.auth_mode;
    account.token_hint = meta.token_hint;
    account.has_refresh_token = meta.has_refresh_token;
    account.email = meta.email;
    account.name = meta.name;
    account.account_id = meta.account_id;
    account.plan_type = meta.plan_type;
    account.user_id = meta.user_id;
    account.token_expires_at = meta.token_expires_at;
    if let Some(path) = source_path {
        account.source_path = Some(path.to_string());
    }
    if let Some(v) = label {
        account.label = v.to_string();
    }
    if let Some(v) = note {
        account.note = v.to_string();
    }
    account.last_refreshed_at = parsed.last_refresh;
    account.last_synced_at = None;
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

#[tauri::command]
pub async fn scan_local(state: tauri::State<'_, AppState>) -> Result<ScanResult, String> {
    let store = state.store.lock().unwrap();
    let mut scanner = state.scanner.lock().unwrap();
    Ok(scanner.scan(&store.accounts))
}

#[tauri::command]
pub async fn import_local(
    state: tauri::State<'_, AppState>,
    candidate_id: String,
) -> Result<AddResult, String> {
    let _operation = state.maintenance.operation()?;
    let payload: CandidatePayload = {
        let scanner = state.scanner.lock().unwrap();
        scanner
            .take_candidate(&candidate_id)
            .ok_or_else(|| "凭证候选已失效，请重新扫描。".to_string())?
    };
    let parsed = credential::parse_auth_json(&payload.raw)?;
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
pub async fn add_credential(
    state: tauri::State<'_, AppState>,
    input: AddCredentialInput,
) -> Result<AddResult, String> {
    let _operation = state.maintenance.operation()?;
    let mut store = state.store.lock().unwrap();
    match input {
        AddCredentialInput::AuthJson { raw, label, note } => {
            let parsed = parse::import_json(&raw)?;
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
                parse::bearer(&access_token)?,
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
