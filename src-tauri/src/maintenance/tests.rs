use super::{
    quota_guard::{low_windows, ranked_backups},
    schedule::effective_interval,
    Maintenance,
};
use crate::model::QuotaSnapshot;
use crate::model::QuotaWindow;
use crate::model::Settings;
use crate::model::StoredAccount;

fn account(id: &str, remaining: f64) -> StoredAccount {
    StoredAccount {
        id: id.into(),
        auth_mode: "oauth".into(),
        status: "ok".into(),
        quota: Some(QuotaSnapshot {
            primary: Some(QuotaWindow {
                kind: "primary".into(),
                label: "5h".into(),
                used_percent: 100.0 - remaining,
                remaining_percent: remaining,
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[test]
fn switching_and_updates_are_mutually_exclusive() {
    let state = Maintenance::new();
    let a = state.operation().unwrap();
    let b = state.operation().unwrap();
    assert!(state.begin_switch().is_err());
    drop(a);
    assert!(state.begin_switch().is_err());
    drop(b);
    let guard = state.begin_switch().unwrap();
    assert!(state.operation().is_err());
    assert!(state.begin_switch().is_err());
    drop(guard);
    assert!(state.operation().is_ok());
}

#[test]
fn backup_picker_skips_low_exhausted_relogin_and_api_accounts() {
    let mut relogin = account("relogin", 90.0);
    relogin.status = "reauth".into();
    let mut exhausted = account("exhausted", 0.0);
    exhausted.quota.as_mut().unwrap().limit_reached = true;
    let api = StoredAccount {
        id: "api".into(),
        auth_mode: "api_key".into(),
        status: "ok".into(),
        ..Default::default()
    };
    let accounts = vec![
        account("active", 10.0),
        account("mid", 40.0),
        account("best", 80.0),
        relogin,
        exhausted,
        api,
    ];
    assert_eq!(ranked_backups(&accounts, "active", 15.0, 0)[0].id, "best");
    assert!(ranked_backups(&accounts, "active", 85.0, 0).is_empty());
}

#[test]
fn low_windows_cover_threshold_and_limit_reached() {
    let mut target = account("a", 20.0);
    assert!(low_windows(&target, 15.0).is_empty());
    target
        .quota
        .as_mut()
        .unwrap()
        .primary
        .as_mut()
        .unwrap()
        .remaining_percent = 12.0;
    assert_eq!(low_windows(&target, 15.0).len(), 1);
    target
        .quota
        .as_mut()
        .unwrap()
        .primary
        .as_mut()
        .unwrap()
        .limit_reached = Some(true);
    assert_eq!(low_windows(&target, 15.0).len(), 1);
}

#[test]
fn the_fast_lane_only_applies_when_live_refresh_is_enabled() {
    let mut settings = Settings::default();
    assert_eq!(settings.live_refresh_secs, 60);
    assert_eq!(effective_interval(&settings, true), 60);
    assert_eq!(effective_interval(&settings, false), 300);
    settings.live_refresh_secs = 0;
    assert_eq!(effective_interval(&settings, true), 300);
}

#[test]
fn automatic_switch_requires_recent_readings_and_a_still_low_source() {
    let mut current = account("a", 2.);
    let mut backup = account("b", 98.);
    let now = crate::util::now_ms();
    let mut settings = Settings {
        auto_switch_on_low_quota: true,
        auto_switch_threshold: 5.,
        ..Default::default()
    };
    let eligible = super::auto_eligible;
    backup.last_synced_at = Some(crate::util::date_from_ms(now));
    assert!(!eligible(&current, &backup, &settings, now));
    current.last_synced_at = backup.last_synced_at.clone();
    assert!(eligible(&current, &backup, &settings, now));
    assert!(!eligible(&current, &backup, &settings, now + 90_001));
    settings.auto_switch_on_low_quota = false;
    assert!(!eligible(&current, &backup, &settings, now));
    settings.auto_switch_on_low_quota = true;
    current.quota = account("a", 99.).quota;
    assert!(!eligible(&current, &backup, &settings, now));
}

#[test]
fn expired_reading_never_triggers_a_switch_before_refresh() {
    let now = crate::util::now_ms();
    let mut a = account("a", 0.);
    a.last_synced_at = Some(crate::util::date_from_ms(now - 5000));
    a.quota
        .as_mut()
        .unwrap()
        .primary
        .as_mut()
        .unwrap()
        .resets_at = Some(crate::util::date_from_ms(now));
    assert!(!super::quota_guard::fresh_quota(&a, now));
}

#[test]
fn fresh_backup_beats_stale_high_balance() {
    let now = crate::util::now_ms();
    let mut fresh = account("fresh", 35.);
    fresh.last_synced_at = Some(crate::util::date_from_ms(now));
    let accounts = [account("stale", 99.), fresh];
    assert_eq!(ranked_backups(&accounts, "active", 5., now)[0].id, "fresh");
}

#[test]
fn unattended_only_switches_on_exhaustion_within_granted_accounts() {
    let now = crate::util::now_ms();
    let mut s = Settings {
        auto_switch_on_low_quota: true,
        auto_switch_threshold: 15.,
        unattended: Some(crate::model::Unattended {
            project: "repo".into(),
            accounts: vec!["a".into(), "b".into()],
            since: now,
        }),
        ..Default::default()
    };
    let fresh = |id: &str, value: f64| StoredAccount {
        last_synced_at: Some(crate::util::date_from_ms(now)),
        ..account(id, value)
    };
    let can = super::auto_eligible;
    assert!(!can(&fresh("a", 3.), &fresh("b", 55.), &s, now));
    assert!(can(&fresh("a", 0.), &fresh("b", 55.), &s, now));
    assert!(!can(&fresh("a", 0.), &fresh("other", 99.), &s, now));
    assert!(!can(&fresh("a", 0.), &fresh("b", 15.), &s, now));
    s.auto_switch_on_low_quota = false;
    assert!(!can(&fresh("a", 0.), &fresh("b", 88.), &s, now));
}

#[tokio::test]
async fn concurrent_queries_are_isolated_by_account() {
    let m = super::Maintenance::new();
    let held = m.query("one").await;
    let timeout = std::time::Duration::from_millis(30);
    assert!(tokio::time::timeout(timeout, m.query("one")).await.is_err());
    assert!(tokio::time::timeout(timeout, m.query("two")).await.is_ok());
    drop(held);
    assert!(tokio::time::timeout(timeout, m.query("one")).await.is_ok());
}
