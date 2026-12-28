use super::{
    bucket_plan,
    cache::{scan_rollouts, FusionCache},
    forecast::compute_calibration,
    insights::{compute_insights, Context},
    overview::{overview_at, parse_config},
    parser::{parse_rate, parse_rollout},
    quota_sync::{rate_to_quota, sync_quota_at},
    threads::{normalize_path, project_for},
    RateSample, RolloutSummary, MAX_ROLLOUT_FILES,
};
use crate::model::CodexCapabilities;
use crate::model::CodexReconnectSummary;
use crate::model::FusionBucket;
use crate::model::FusionBurn;
use crate::model::FusionTotals;
use crate::model::QuotaSnapshot;
use crate::model::QuotaWindow;
use crate::model::Settings;
use crate::model::StoredAccount;
use crate::service::AppState;
use crate::store::VaultStore;
use crate::util;
use rusqlite::Connection;
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vault-fusion-{}", util::new_uuid()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn parses_rollout_tail_usage_and_rate_limits() {
    let dir = temp_dir();
    let path = dir.join("rollout-test.jsonl");
    let lines = [
        json!({"timestamp":"2026-12-26T10:00:00.000Z","type":"session_meta","payload":{
            "creator_account_id":"acc-1","creator_user_id":"user-1","cwd":"E:\\GitHub\\Demo",
            "originator":"Codex Desktop","cli_version":"0.180.0","source":"vscode"}}),
        json!({"timestamp":"2026-12-26T10:00:01.000Z","type":"turn_context","payload":{"model":"gpt-6.3-astra"}}),
        json!({"timestamp":"2026-12-26T10:00:02.000Z","type":"token_usage_record","payload":{
            "response_id":"resp-1","model":"gpt-6.3-astra","thread_id":"thread-1",
            "usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}),
        json!({"timestamp":"2026-12-26T10:00:03.000Z","type":"event_msg","payload":{
            "type":"token_count",
            "info":{"total_token_usage":{"total_tokens":1200}},
            "rate_limits":{"limit_id":"codex","plan_type":"plus",
                "primary":{"used_percent":4,"window_minutes":300,"resets_at":1798111475},
                "secondary":{"used_percent":97,"window_minutes":10080,"resets_at":1798354878},
                "credits":{"has_credits":false,"unlimited":false,"balance":"0"}}}}),
        json!({"timestamp":"2026-12-26T10:05:00.000Z","type":"event_msg","payload":{
            "type":"token_count","rate_limits":{"limit_id":"premium","plan_type":"plus",
                "primary":null,"secondary":null}}}),
    ];
    let text = lines
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(&path, text).unwrap();
    let summary = parse_rollout(&path, 1_000, 100);
    assert_eq!(summary.account_id.as_deref(), Some("acc-1"));
    assert_eq!(summary.cwd.as_deref(), Some("E:\\GitHub\\Demo"));
    assert_eq!(summary.cli_version.as_deref(), Some("0.180.0"));
    assert_eq!(summary.usage.len(), 1);
    let event = &summary.usage[0];
    assert_eq!(
        (
            event.input,
            event.cached,
            event.output,
            event.reasoning,
            event.total
        ),
        (1000, 600, 200, 50, 1200)
    );
    assert_eq!(event.model.as_deref(), Some("gpt-6.3-astra"));
    assert_eq!(event.thread_id.as_deref(), Some("thread-1"));
    // The empty "premium" snapshot must not replace the real quota reading.
    assert_eq!(summary.rates.len(), 1);
    let sample = &summary.rates[0];
    assert_eq!(sample.plan_type.as_deref(), Some("plus"));
    assert_eq!(sample.primary_used, Some(4.0));
    assert_eq!(sample.secondary_used, Some(97.0));
    assert_eq!(sample.primary_window_minutes, Some(300.0));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn quota_pass_preserves_analytics_cache() {
    let root = temp_dir();
    let sessions = root.join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    for i in 0..12 {
        fs::write(sessions.join(format!("rollout-{i}.jsonl")), "{}").unwrap();
    }
    let mut cache = FusionCache::default();
    assert_eq!(
        scan_rollouts(&root, &mut cache, MAX_ROLLOUT_FILES).len(),
        12
    );
    assert_eq!(scan_rollouts(&root, &mut cache, 8).len(), 8);
    assert_eq!(cache.len(), 12);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn separate_model_limit_does_not_overwrite_main_quota() {
    let mut summary = RolloutSummary::default();
    parse_rate(
        &mut summary,
        &json!({"payload":{"rate_limits":{"limit_id":"review","primary":{"used_percent":98}}}}),
        1,
    );
    assert!(summary.rates.is_empty());
}

#[test]
fn converts_rate_limits_into_quota_windows() {
    let sample = RateSample {
        at_ms: 1_798_111_000_000,
        plan_type: Some("plus".into()),
        primary_used: Some(4.0),
        primary_window_minutes: Some(300.0),
        primary_resets_at: Some(1_798_111_475),
        secondary_used: Some(97.0),
        secondary_window_minutes: Some(10080.0),
        secondary_resets_at: Some(1_798_354_878),
        ..Default::default()
    };
    let snapshot = rate_to_quota(&sample, sample.at_ms).unwrap();
    let primary = snapshot.primary.unwrap();
    assert_eq!(primary.label, "5 小时窗口");
    assert_eq!(primary.remaining_percent, 96.0);
    assert_eq!(primary.window_seconds, Some(18000.0));
    assert_eq!(
        primary.resets_at.as_deref(),
        Some("2026-12-24T11:24:35.000Z")
    );
    let secondary = snapshot.secondary.unwrap();
    assert_eq!(secondary.label, "每周窗口");
    assert_eq!(
        secondary.resets_at.as_deref(),
        Some("2026-12-27T07:01:18.000Z")
    );
    assert_eq!(secondary.limit_reached, Some(false));
    assert!(!snapshot.limit_reached);
    let mut empty = sample.clone();
    empty.primary_used = None;
    empty.secondary_used = None;
    assert!(rate_to_quota(&empty, 0).is_none());
}

#[test]
fn config_profile_parses_safe_keys_and_warns() {
    let dir = temp_dir();
    fs::write(
        dir.join("config.toml"),
        "model = \"gpt-6.3-astra\"\nmodel_reasoning_effort = \"high\"\nsandbox_mode = \"danger-full-access\"\napproval_policy = \"never\"\nmodel_provider = \"openai\"\n\n[mcp_servers.node_repl]\nargs = []\n[mcp_servers.\"docs\"]\ncommand = 'x'\n[plugins.\"pdf@openai-primary-runtime\"]\nenabled = true\n[plugins.\"spreadsheets@openai-primary-runtime\"]\nenabled = false\n[marketplaces.local-tools]\nsource_type = \"local\"\n",
    )
    .unwrap();
    let profile = parse_config(&dir, None);
    assert!(profile.present);
    assert_eq!(profile.model.as_deref(), Some("gpt-6.3-astra"));
    assert_eq!(profile.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(
        profile.mcp_servers,
        vec!["docs".to_string(), "node_repl".to_string()]
    );
    assert_eq!(profile.plugin_count, 1);
    assert_eq!(profile.marketplace_count, 1);
    assert!(profile.warnings.iter().any(|w| w.contains("完全访问")));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn project_lookup_matches_longest_root_and_falls_back_to_folder() {
    let mut projects = HashMap::new();
    projects.insert(normalize_path("E:\\GitHub"), "GitHub".to_string());
    projects.insert(
        normalize_path("\\\\?\\E:\\GitHub\\CodexVault"),
        "CodexVault".to_string(),
    );
    assert_eq!(
        project_for(Some("E:/GitHub/CodexVault/ui"), &projects).as_deref(),
        Some("CodexVault")
    );
    assert_eq!(
        project_for(Some("E:\\GitHub\\Other"), &projects).as_deref(),
        Some("GitHub")
    );
    assert_eq!(
        project_for(Some("D:\\Standalone\\Demo"), &projects).as_deref(),
        Some("demo")
    );
    assert_eq!(project_for(None, &projects), None);
}

#[test]
fn calibration_uses_quota_deltas_between_rate_samples() {
    let first = RateSample {
        at_ms: 0,
        primary_used: Some(10.0),
        primary_resets_at: Some(1_000),
        ..Default::default()
    };
    let second = RateSample {
        at_ms: 10 * 60_000,
        primary_used: Some(20.0),
        primary_resets_at: Some(1_000),
        ..Default::default()
    };
    let samples = vec![&first, &second];
    let events = vec![(1_000i64, 60_000u64), (9 * 60_000, 40_000u64)];
    let calibration = compute_calibration(&samples, &events, Some(50.0));
    assert_eq!(calibration.samples, 1);
    assert!((calibration.tokens_per_percent.unwrap() - 10_000.0).abs() < 0.01);
    assert!((calibration.estimated_tokens_remaining.unwrap() - 500_000.0).abs() < 0.01);
    assert!(calibration.confidence > 0.0);
    // A window reset must not be treated as a negative delta.
    let reset = RateSample {
        at_ms: 20 * 60_000,
        primary_used: Some(2.0),
        primary_resets_at: Some(2_000),
        ..Default::default()
    };
    let samples = vec![&first, &second, &reset];
    let calibration = compute_calibration(&samples, &events, Some(98.0));
    assert_eq!(calibration.samples, 1);
}

#[test]
fn insights_flag_low_quota_and_imminent_exhaustion() {
    let settings = Settings::default();
    let mut account = StoredAccount {
        id: "a".into(),
        auth_mode: "oauth".into(),
        status: "ok".into(),
        ..Default::default()
    };
    account.quota = Some(QuotaSnapshot {
        primary: Some(QuotaWindow {
            kind: "primary".into(),
            label: "5h".into(),
            used_percent: 95.0,
            remaining_percent: 5.0,
            ..Default::default()
        }),
        ..Default::default()
    });
    let totals = FusionTotals {
        tokens: 1_000,
        input: 1_000,
        ..Default::default()
    };
    let buckets = vec![FusionBucket {
        start: "2026-01-01T00:00:00.000Z".into(),
        input: 1_000,
        total: 1_000,
        ..Default::default()
    }];
    let burn = FusionBurn {
        minutes_to_exhaustion: Some(30.0),
        ..Default::default()
    };

    let insights = compute_insights(Context {
        settings: &settings,
        accounts: &[account],
        active_id: Some("a"),
        totals: &totals,
        buckets: &buckets,
        burn: &burn,
        usage_count: 1,
        range_hours: 24,
        reconnect: &CodexReconnectSummary::default(),
    });
    assert!(insights.iter().any(|insight| insight.key == "low-quota"));
    assert!(insights.iter().any(|insight| insight.key == "exhaustion"));
    assert!(!insights.iter().any(|insight| insight.key == "no-usage"));
}

#[test]
fn bucket_plan_matches_range() {
    assert_eq!(bucket_plan(24), (3_600_000, 24));
    assert_eq!(bucket_plan(168), (6 * 3_600_000, 28));
    assert_eq!(bucket_plan(720), (24 * 3_600_000, 30));
}

fn test_state(dir: &Path) -> AppState {
    let vault_dir = dir.join("vault");
    fs::create_dir_all(&vault_dir).unwrap();
    let mut store = VaultStore::new(&vault_dir);
    store.accounts.push(StoredAccount {
        id: "vault-1".into(),
        space_id: "SP-TEST".into(),
        auth_mode: "oauth".into(),
        status: "ok".into(),
        account_id: Some("codex-account-1".into()),
        email: Some("demo@example.test".into()),
        name: Some("Demo".into()),
        plan_type: Some("plus".into()),
        created_at: util::now_iso(),
        updated_at: util::now_iso(),
        ..Default::default()
    });
    AppState {
        maintenance: crate::maintenance::Maintenance::new(),
        fusion: Mutex::new(FusionCache::default()),
        store: Mutex::new(store),
        scanner: Mutex::new(crate::scanner::LocalScanner::new()),
        data_dir: vault_dir,
        capabilities: Mutex::new(CodexCapabilities::default()),
        network_history: Mutex::new(Vec::new()),
    }
}

#[test]
fn fuses_rollout_quota_and_aggregates_usage() {
    let dir = temp_dir();
    let codex_home = dir.join("codex");
    let sessions = codex_home
        .join("sessions")
        .join("2026")
        .join("12")
        .join("26");
    fs::create_dir_all(&sessions).unwrap();
    let now = util::now_ms();
    let at = util::date_from_ms(now - 60_000);
    let lines = [
        json!({"timestamp": at, "type":"session_meta","payload":{
            "session_id":"thread-1","creator_account_id":"codex-account-1","cwd":"E:\\GitHub\\Demo",
            "source":"vscode","cli_version":"0.180.0","originator":"Codex Desktop"}}),
        json!({"timestamp": at, "type":"token_usage_record","payload":{
            "response_id":"r1","model":"gpt-6.3-astra","thread_id":"thread-1",
            "usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}),
        json!({"timestamp": at, "type":"event_msg","payload":{
            "type":"token_count","rate_limits":{"limit_id":"codex","plan_type":"plus",
                "primary":{"used_percent":40,"window_minutes":300,"resets_at":1798111475},
                "secondary":{"used_percent":90,"window_minutes":10080,"resets_at":1798354878},
                "credits":{"has_credits":false,"unlimited":false,"balance":"0"}}}}),
    ];
    let text = lines
        .iter()
        .map(|value| value.to_string())
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(
        sessions.join("rollout-2026-12-26T00-00-00-thread-1.jsonl"),
        text,
    )
    .unwrap();

    let conn = Connection::open(codex_home.join("state_5.sqlite")).unwrap();
    conn.execute_batch(
        "CREATE TABLE threads (id TEXT, title TEXT, name TEXT, preview TEXT, model TEXT, tokens_used INTEGER, cwd TEXT, git_branch TEXT, creator_account_id TEXT, updated_at_ms INTEGER, archived INTEGER, source TEXT, cli_version TEXT);
         CREATE TABLE projects (id TEXT, name TEXT);
         CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO threads (id, title, model, tokens_used, cwd, git_branch, creator_account_id, updated_at_ms, archived, source)
         VALUES ('thread-1', 'Demo task', 'gpt-6.3-astra', 1200, 'E:\\GitHub\\Demo', 'main', 'codex-account-1', ?1, 0, 'vscode')",
        [now],
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO projects (id, name) VALUES ('p1', 'Demo');
         INSERT INTO project_roots (project_id, position, path) VALUES ('p1', 0, 'E:\\GitHub\\Demo');",
    )
    .unwrap();
    drop(conn);

    let state = test_state(&dir);
    let sync = sync_quota_at(&state, &codex_home);
    assert_eq!(sync.updated.len(), 1);
    assert_eq!(sync.updated[0].account_id, "vault-1");
    {
        let store = state.store.lock().unwrap();
        let account = store.get_account("vault-1").unwrap();
        let quota = account.quota.as_ref().unwrap();
        assert_eq!(quota.plan_type.as_deref(), Some("plus"));
        assert_eq!(quota.primary.as_ref().unwrap().used_percent, 40.0);
        assert_eq!(quota.primary.as_ref().unwrap().remaining_percent, 60.0);
        assert_eq!(quota.secondary.as_ref().unwrap().used_percent, 90.0);
    }
    // The same snapshot must not be applied twice.
    assert!(sync_quota_at(&state, &codex_home).updated.is_empty());

    let overview = overview_at(&state, 24, &codex_home);
    assert_eq!(overview.totals.tokens, 1200);
    assert_eq!(overview.totals.cached, 600);
    assert_eq!(overview.totals.sessions, 1);
    assert_eq!(overview.models[0].label, "gpt-6.3-astra");
    assert_eq!(overview.projects[0].label, "Demo");
    assert_eq!(overview.sessions.len(), 1);
    assert_eq!(overview.sessions[0].title, "Demo task");
    assert_eq!(overview.accounts[0].id, "vault-1");
    assert_eq!(overview.accounts[0].tokens, 1200);
    assert_eq!(overview.sources.usage_events, 1);
    assert_eq!(overview.sources.quota_snapshots, 1);
    assert!(overview.sources.threads_db);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn scoped_usage_excludes_other_accounts_and_never_adds_cumulative_snapshots() {
    let dir = temp_dir();
    let state = test_state(&dir);
    let sessions = dir.join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    let at = util::now_iso();
    let snapshot = json!({"timestamp":at,"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":20,"output_tokens":3,"total_tokens":23},"total_token_usage":{"total_tokens":700}}}});
    for (id, owner) in [("a", "codex-account-1"), ("b", "other")] {
        let meta = json!({"timestamp":at,"type":"session_meta","payload":{"session_id":id,"creator_account_id":owner}});
        let usage = json!({"timestamp":at,"type":"token_usage_record","payload":{"response_id":"r","usage":{"total_tokens":35}}});
        let mut body = format!("{meta}\n{snapshot}\n{snapshot}\n");
        if id == "b" {
            body.push_str(&format!("{usage}\n{usage}\n"));
        }
        fs::write(sessions.join(format!("rollout-{id}.jsonl")), body).unwrap();
    }
    let all = overview_at(&state, 1, &dir);
    assert_eq!(all.totals.tokens, 58);
    assert_eq!(all.sources.estimated_files, 1);
    assert_eq!(all.timeline.len(), 60);
    let one = super::overview::scoped(&state, 1, &dir, Some("vault-1"));
    assert_eq!(one.totals.tokens, 23);
    assert_eq!(one.sessions.len(), 1);
    assert_eq!(one.sources.last_hour_tokens, 23);
    assert_eq!(
        super::overview::scoped(&state, 1, &dir, Some("missing"))
            .totals
            .tokens,
        0
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn latest_thread_order_uses_time_not_cli_version() {
    let dir = temp_dir();
    let db = Connection::open(dir.join("state_12.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE threads(id TEXT,updated_at_ms INTEGER,cli_version TEXT);
        INSERT INTO threads VALUES('old',1000,'z'),('new',2000,'a');",
    )
    .unwrap();
    drop(db);
    let (_, rows) = super::threads::read_threads(&dir, 1);
    assert_eq!(rows[0].id, "new");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn one_hour_totals_never_use_lifetime_counts_and_filters_share_the_global_source() {
    let dir = temp_dir();
    let state = test_state(&dir);
    let db = Connection::open(dir.join("state_12.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE threads(id TEXT,updated_at_ms INTEGER,creator_account_id TEXT,tokens_used INTEGER);").unwrap();
    db.execute(
        "INSERT INTO threads VALUES('a',?1,'codex-account-1',9000)",
        [util::now_ms()],
    )
    .unwrap();
    drop(db);
    assert_eq!(overview_at(&state, 1, &dir).totals.tokens, 0);
    assert_eq!(overview_at(&state, 24, &dir).totals.tokens, 9000);
    let sessions = dir.join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    let at = util::now_iso();
    let usage = json!({"timestamp":at,"type":"token_usage_record","payload":{"response_id":"r","usage":{"total_tokens":35}}});
    fs::write(sessions.join("rollout-b.jsonl"), format!("{usage}\n")).unwrap();
    assert_eq!(overview_at(&state, 24, &dir).totals.tokens, 35);
    assert_eq!(
        super::overview::scoped(&state, 24, &dir, Some("vault-1"))
            .totals
            .tokens,
        0
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn shared_workspace_requires_an_unambiguous_member() {
    let accounts = ["a", "b"].map(|id| StoredAccount {
        id: id.into(),
        account_id: Some("team".into()),
        user_id: Some(id.into()),
        ..Default::default()
    });
    let owners = super::Owners::new(&accounts);
    assert!(owners.resolve(Some("team"), None).is_none());
    assert!(owners.resolve(Some("team"), Some("c")).is_none());
    assert_eq!(owners.resolve(Some("team"), Some("B")).unwrap().id, "b");
}
