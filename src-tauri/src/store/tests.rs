use super::*;
use crate::model::CreditsInfo;
use crate::model::QuotaSnapshot;
use crate::model::QuotaWindow;
use crate::model::ResetCreditsSnapshot;
use crate::model::ResumePoint;
use crate::model::StoredAccount;
use serde_json::json;
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fixture() -> (TestDir, VaultStore) {
    let path = std::env::temp_dir().join(format!("vault-store-test-{}", crate::util::new_uuid()));
    fs::create_dir(&path).unwrap();
    let mut store = VaultStore::new(&path);
    store.load();
    (TestDir(path), store)
}

fn account(id: &str) -> StoredAccount {
    StoredAccount {
        id: id.into(),
        space_id: format!("SP-{}", id),
        secret_cipher: Some(format!("fake-cipher-{}", id)),
        ..Default::default()
    }
}

fn point(id: &str) -> ResumePoint {
    ResumePoint {
        id: format!("resume-{}", id),
        to_account_id: id.into(),
        status: "pending".into(),
        ..Default::default()
    }
}

fn reload(dir: &TestDir) -> VaultStore {
    let mut store = VaultStore::new(&dir.0);
    store.load();
    assert!(store.load_warning.is_none(), "{:?}", store.load_warning);
    store
}

#[test]
fn settings_round_trip_ui_values_and_reject_invalid_patches() {
    let (dir, mut store) = fixture();
    assert!(store.settings.auto_renew_tokens && store.settings.auto_check_subscription);
    for (interval, input, threshold) in [
        (0, 1.0, 5.0),
        (1, 5.0, 5.0),
        (5, 17.6, 18.0),
        (15, 50.0, 50.0),
        (30, 90.0, 50.0),
    ] {
        store
            .update_settings(&json!({
                "refreshIntervalMin": interval, "lowQuotaThreshold": input,
                "autoRenewTokens": interval == 1, "autoCheckSubscription": interval == 5
            }))
            .unwrap();
        let settings = reload(&dir).settings;
        assert_eq!(settings.refresh_interval_min, interval);
        assert_eq!(settings.low_quota_threshold, threshold);
        assert_eq!(settings.auto_renew_tokens, interval == 1);
        assert_eq!(settings.auto_check_subscription, interval == 5);
    }
    store
        .update_settings(&json!({"liveRefreshSecs": 30}))
        .unwrap();
    assert_eq!(reload(&dir).settings.live_refresh_secs, 30);
    let before = fs::read(&store.file_path).unwrap();
    for bad in [
        json!({"autoRenewTokens": 0}),
        json!({"autoCheckSubscription": "false"}),
        json!({"autoRenewTokens": true, "refreshIntervalMin": 7}),
        json!({"refreshIntervalMin": 1.5}),
        json!({"lowQuotaThreshold": null}),
        json!({"liveRefreshSecs": 45}),
    ] {
        assert!(store.update_settings(&bad).is_err());
    }
    assert!(!store.settings.auto_renew_tokens);
    assert_eq!(fs::read(&store.file_path).unwrap(), before);
}

#[test]
fn zero_quota_and_v1_status_codes_survive_reload_without_rewriting_credentials() {
    let (dir, mut store) = fixture();
    let mut next = store.save_account(account("A")).unwrap();
    assert!(!store.to_view(&next).low_quota);
    let path = store.credential_path(&next.space_id);
    let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
    file.set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000_000))
        .unwrap();
    let modified = file.metadata().unwrap().modified().unwrap();
    drop(file);
    next.quota = Some(QuotaSnapshot {
        primary: Some(QuotaWindow {
            kind: "primary".into(),
            label: "5h".into(),
            used_percent: 100.0,
            remaining_percent: 0.0,
            ..Default::default()
        }),
        credits: Some(CreditsInfo {
            balance: Some(0.0),
            ..Default::default()
        }),
        ..Default::default()
    });
    next.reset_credits = Some(ResetCreditsSnapshot::default());
    next.status = "error".into();
    for code in [
        "auth",
        "network",
        "rate_limit",
        "server",
        "permission",
        "unknown",
        "unsupported",
    ] {
        next.status_code = Some(code.into());
        next = store.save_account(next).unwrap();
        let loaded = reload(&dir);
        let view = loaded.to_view(&loaded.accounts[0]);
        assert_eq!(view.status_code.as_deref(), Some(code));
        assert_eq!(view.needs_relogin, code == "auth");
        assert!(view.stale && view.low_quota);
        let quota = view.quota.unwrap();
        assert_eq!(crate::util::lowest_remaining(&quota), Some(0.0));
        assert_eq!(quota.credits.unwrap().balance, Some(0.0));
        assert_eq!(view.reset_credits.unwrap().available_count, 0);
    }
    store
        .update_account("A", AccountPatch::full_replace_from(&next))
        .unwrap();
    assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
    for path in [&store.file_path, &store.space_meta_path("SP-A")] {
        let text = fs::read_to_string(path).unwrap();
        assert!(!text.contains("secretCipher") && !text.contains("fake-cipher"));
    }
    next.secret_cipher = Some("rotated-fake".into());
    store.save_account(next).unwrap();
    assert_eq!(
        reload(&dir).accounts[0].secret_cipher.as_deref(),
        Some("rotated-fake")
    );
}

#[test]
fn only_an_explicit_valid_switch_sets_the_active_account() {
    let (dir, mut store) = fixture();
    store.save_account(account("A")).unwrap();
    store.save_account(account("B")).unwrap();
    assert!(reload(&dir).active_account_id.is_none());
    let mut file: Value = serde_json::from_slice(&fs::read(&store.file_path).unwrap()).unwrap();
    file["activeAccountId"] = json!("missing");
    fs::write(&store.file_path, file.to_string()).unwrap();
    let mut store = reload(&dir);
    assert!(store.active_account_id.is_none());
    assert!(store.commit_switch("missing", point("missing")).is_err());
    assert!(store.commit_switch("B", point("A")).is_err());
    assert!(store.active_account_id.is_none() && store.resume_point.is_none());
    store.commit_switch("B", point("B")).unwrap();
    let mut store = reload(&dir);
    assert_eq!(store.active_account_id.as_deref(), Some("B"));
    assert_eq!(store.resume_point.as_ref().unwrap().to_account_id, "B");
    assert!(store.remove_account("B").unwrap());
    assert!(store.active_account_id.is_none() && store.resume_point.is_none());
    let store = reload(&dir);
    assert_eq!(store.accounts[0].id, "A");
    assert!(store.active_account_id.is_none() && store.resume_point.is_none());
    assert!(!store.spaces_dir.join("SP-B").exists());
}

#[test]
fn failed_commit_preserves_memory_and_restores_space_files() {
    let (dir, mut store) = fixture();
    let original = store.save_account(account("A")).unwrap();
    store.save_account(account("B")).unwrap();
    store.commit_switch("A", point("A")).unwrap();
    let meta = store.space_meta_path("SP-A");
    let before = fs::read(&meta).unwrap();
    let vault = store.file_path.clone();
    let original_bytes = fs::read(&vault).unwrap();
    // A directory at the destination forces the final rename to fail on all platforms.
    store.file_path = dir.0.join("blocked");
    fs::create_dir(&store.file_path).unwrap();
    assert!(store.commit_switch("B", point("B")).is_err());
    assert!(store.set_active_account_id(None).is_err());
    assert!(store.set_resume_point(None).is_err());
    assert!(store
        .update_settings(&json!({"autoRenewTokens": false}))
        .is_err());
    assert!(store.remove_account("A").is_err());
    let mut changed = original.clone();
    changed.label = "changed".into();
    changed.secret_cipher = Some("different-fake".into());
    assert!(store.save_account(changed.clone()).is_err());
    assert!(store
        .update_account("A", AccountPatch::full_replace_from(&changed))
        .is_err());
    assert!(store.save_account(account("C")).is_err());
    assert!(store.settings.auto_renew_tokens);
    assert_eq!(store.active_account_id.as_deref(), Some("A"));
    assert_eq!(store.resume_point.as_ref().unwrap().id, "resume-A");
    assert_eq!(store.accounts.len(), 2);
    assert_eq!(store.accounts[0].label, original.label);
    assert_eq!(store.accounts[0].secret_cipher, original.secret_cipher);
    assert_eq!(fs::read(&vault).unwrap(), original_bytes);
    assert_eq!(fs::read(&meta).unwrap(), before);
    assert_eq!(
        fs::read_to_string(store.credential_path("SP-A")).unwrap(),
        "fake-cipher-A"
    );
    assert!(!store.spaces_dir.join("SP-C").exists());
    assert_eq!(fs::read_dir(meta.parent().unwrap()).unwrap().count(), 2);
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 3);
}

#[cfg(windows)]
#[test]
fn windows_sharing_errors_preserve_live_files_and_block_saves_after_read_error() {
    use std::os::windows::fs::OpenOptionsExt;

    let (dir, mut store) = fixture();
    let mut next = store.save_account(account("A")).unwrap();
    let credential = store.credential_path(&next.space_id);
    let lock = |path: &Path| {
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .unwrap()
    };
    let locked = lock(&credential);
    next.status = "ok".into();
    next = store.save_account(next).unwrap();
    let before = fs::read(&store.file_path).unwrap();
    let meta = store.space_meta_path(&next.space_id);
    let original_meta = fs::read(&meta).unwrap();
    next.label = "not saved".into();
    next.secret_cipher = Some("different-fake".into());
    assert!(store.save_account(next).is_err());
    drop(locked);
    assert_eq!(fs::read_to_string(&credential).unwrap(), "fake-cipher-A");
    assert_eq!(fs::read(&meta).unwrap(), original_meta);
    assert_eq!(fs::read_dir(meta.parent().unwrap()).unwrap().count(), 2);

    let locked = lock(&store.file_path);
    assert!(store.update_settings(&json!({"theme":"dark"})).is_err());
    store.load();
    drop(locked);
    assert!(store.load_warning.is_some());
    assert!(store.update_settings(&json!({"theme":"light"})).is_err());
    assert_eq!(fs::read(&store.file_path).unwrap(), before);
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
    assert_eq!(reload(&dir).accounts[0].status, "ok");
}

#[test]
fn failed_load_blocks_all_writes_until_a_successful_reload() {
    let (dir, mut store) = fixture();
    let original = store.save_account(account("A")).unwrap();
    let valid = fs::read(&store.file_path).unwrap();
    for broken in [
        "{",
        r#"{"version":2,"accounts":[]}"#,
        r#"{"version":1,"accounts":[{}]}"#,
    ] {
        fs::write(&store.file_path, broken).unwrap();
        store.load();
        assert!(store.load_warning.is_some());
        assert_eq!(store.accounts[0].id, original.id);
        assert!(store.update_settings(&json!({"theme":"dark"})).is_err());
        assert!(store.save_account(account("B")).is_err());
        assert!(store.remove_account("A").is_err());
        assert!(store.commit_switch("A", point("A")).is_err());
        assert!(!store.spaces_dir.join("SP-B").exists());
        assert_eq!(fs::read_to_string(&store.file_path).unwrap(), broken);
    }
    fs::write(&store.file_path, valid).unwrap();
    store.load();
    store.update_settings(&json!({"theme":"dark"})).unwrap();
    assert_eq!(reload(&dir).settings.theme, "dark");
}

#[test]
fn v1_inline_cipher_is_never_lost_on_migration_failure() {
    let (dir, mut store) = fixture();
    let legacy =
        json!({"version":1, "accounts":[{"id":"A", "secretCipher":"fake-inline"}]}).to_string();
    fs::write(&store.file_path, &legacy).unwrap();
    fs::write(&store.spaces_dir, "blocked").unwrap();
    store.load();
    assert!(store.load_warning.is_some());
    assert!(store
        .update_settings(&json!({"refreshIntervalMin":0}))
        .is_err());
    assert_eq!(fs::read_to_string(&store.file_path).unwrap(), legacy);
    fs::remove_file(&store.spaces_dir).unwrap();
    store.load();
    store
        .update_settings(&json!({"refreshIntervalMin":0}))
        .unwrap();
    assert!(!fs::read_to_string(&store.file_path)
        .unwrap()
        .contains("fake-inline"));
    assert_eq!(
        reload(&dir).accounts[0].secret_cipher.as_deref(),
        Some("fake-inline")
    );
}

#[test]
fn account_patch_distinguishes_omitted_cleared_and_replaced_fields() {
    let mut next = StoredAccount {
        email: Some("keep".into()),
        status_message: Some("clear".into()),
        note: "old".into(),
        ..Default::default()
    };
    AccountPatch {
        status_message: Some(None),
        note: Some("new".into()),
        ..Default::default()
    }
    .apply(&mut next)
    .unwrap();
    assert_eq!(next.email.as_deref(), Some("keep"));
    assert_eq!(next.status_message, None);
    assert_eq!(next.note, "new");
}

#[test]
fn selected_windows_survive_switch_and_are_revoked_on_removal() {
    let (dir, mut store) = fixture();
    for id in ["A", "B"] {
        store.save_account(account(id)).unwrap();
    }
    store.set_active_account_id(Some("A".into())).unwrap();
    assert!(store
        .update_settings(&json!({"startFiveHour":true}))
        .is_err());
    assert!(store
        .update_settings(&json!({"startFiveHour":true,"windowAccounts":["no"]}))
        .is_err());
    store
        .update_settings(&json!({"startFiveHour":true,"windowAccounts":["B","B"]}))
        .unwrap();
    assert!(!store.settings.watches("A") && store.settings.watches("B"));
    store.set_active_account_id(Some("B".into())).unwrap();
    let mut store = reload(&dir);
    assert_eq!(store.settings.window_accounts, ["B"]);
    assert!(store.settings.watches("B"));
    store.remove_account("B").unwrap();
    let settings = reload(&dir).settings;
    assert!(!settings.start_five_hour && settings.window_accounts.is_empty());
}

#[test]
fn legacy_automatic_window_does_not_expand_to_other_accounts() {
    let mut input = json!({"version":1,"activeAccountId":"a","settings":{"startFiveHour":true},
        "accounts":[{"id":"a","secretCipher":"mock"},{"id":"b","secretCipher":"mock"}]});
    let old = decode::normalize_vault(&input).unwrap();
    assert!(old.settings.watches("a") && !old.settings.watches("b"));
    input["settings"]["windowAccounts"] = json!([]);
    assert!(
        !decode::normalize_vault(&input)
            .unwrap()
            .settings
            .start_five_hour
    );
}

#[test]
fn restart_preserves_preflight_reasons_but_never_replays_executing() {
    let (dir, mut store) = fixture();
    store.save_account(account("A")).unwrap();
    let mut p = point("A");
    p.status = "held".into();
    p.interrupted_turn = Some("original".into());
    p.hold_reason = Some("等待登录".into());
    store.commit_switch("A", p.clone()).unwrap();
    let restored = reload(&dir).resume_point.unwrap();
    assert_eq!(restored.hold_reason, p.hold_reason);
    assert_eq!(restored.interrupted_turn, p.interrupted_turn);
    p.status = "executing".into();
    p.hold_reason = None;
    store.set_resume_point(Some(p)).unwrap();
    let recovered = reload(&dir).resume_point.unwrap();
    assert_eq!(recovered.status, "uncertain");
    assert!(recovered.interrupted_turn.is_none());
}
