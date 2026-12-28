use super::{
    cache, forecast, insights, sessions,
    threads::{read_projects, read_threads},
    usage, Owners, RolloutSummary, Window, MAX_ROLLOUT_FILES,
};
use crate::codex_home;
use crate::model::CodexConfigProfile;
use crate::model::FusionOverview;
use crate::model::FusionSources;
use crate::service::AppState;
use crate::util;
use std::path::Path;

pub(super) fn parse_config(
    codex_home: &Path,
    newest: Option<&RolloutSummary>,
) -> CodexConfigProfile {
    let mut profile = crate::integration::config(codex_home);
    profile.cli_version = newest.and_then(|s| s.cli_version.clone());
    profile.originator = newest.and_then(|s| s.originator.clone());
    profile
}

pub fn overview(state: &AppState, range_hours: u32) -> FusionOverview {
    overview_at(state, range_hours, &codex_home::resolve_shared_codex_home())
}

pub(super) fn overview_at(state: &AppState, range_hours: u32, codex_home: &Path) -> FusionOverview {
    scoped(state, range_hours, codex_home, None)
}

pub(super) fn scoped(
    state: &AppState,
    range_hours: u32,
    codex_home: &Path,
    filter: Option<&str>,
) -> FusionOverview {
    let range_hours = range_hours.clamp(1, 720);
    let now = util::now_ms();

    let mut window = Window::new(range_hours, now);
    let (mut accounts, active_id, settings) = {
        let store = state.store.lock().unwrap();
        (
            store.accounts.clone(),
            store.active_account_id.clone(),
            store.settings.clone(),
        )
    };

    let mut summaries = cache::collect(state, codex_home, MAX_ROLLOUT_FILES);
    let (threads_db, mut threads) = read_threads(codex_home, 400);
    // Resolve against all identities before filtering, preserving ambiguity.
    if let Some(id) = filter {
        // Filtering must not change the source of the totals from events to lifetime counters.
        window.allow_thread_estimates &= !summaries
            .iter()
            .flat_map(|s| &s.usage)
            .any(|e| window.contains(e.at_ms));
        let owners = Owners::new(&accounts);
        summaries.retain(|r| {
            owners
                .resolve(r.account_id.as_deref(), r.user_id.as_deref())
                .is_some_and(|a| a.id == id)
        });
        threads.retain(|t| {
            owners
                .resolve(t.account_id.as_deref(), None)
                .is_some_and(|a| a.id == id)
        });
        accounts.retain(|a| a.id == id);
    }
    let projects = read_projects(codex_home);
    let owners = Owners::new(&accounts);
    let usage::Usage {
        mut totals,
        mut buckets,
        accounts: account_rows,
        models,
        projects: project_rows,
        events: usage_count,
    } = usage::summarize(
        window,
        &owners,
        &accounts,
        active_id.as_deref(),
        &threads,
        &summaries,
        &projects,
    );
    let (sessions, extra) = sessions::recent(window, &owners, &threads, &summaries, &projects);
    totals.sessions = totals.sessions.saturating_add(extra);
    let active_codex_id = filter
        .or(active_id.as_deref())
        .and_then(|id| accounts.iter().find(|a| a.id == id))
        .and_then(|a| a.account_id.clone());

    let (burn, calibration, quota_samples) =
        forecast::project(window, &owners, &summaries, active_codex_id, &mut buckets);
    let insights = insights::compute_insights(insights::Context {
        settings: &settings,
        accounts: &accounts,
        active_id: active_id.as_deref(),
        totals: &totals,
        buckets: &buckets,
        burn: &burn,
        usage_count,
        range_hours,
        reconnect: &crate::diagnostics::read_reconnect(&state.data_dir),
    });
    let newest = summaries
        .iter()
        .filter(|s| s.updated_at_ms > 0)
        .max_by_key(|s| s.updated_at_ms);
    let config = parse_config(codex_home, newest);
    FusionOverview {
        range_hours,
        generated_at: util::now_iso(),
        totals,
        timeline: buckets,
        accounts: account_rows,

        models,
        projects: project_rows,
        sessions,
        burn,
        calibration,
        insights,
        config,
        sources: FusionSources {
            estimated_files: summaries.iter().filter(|s| s.estimated).count() as u32,
            last_hour_tokens: summaries
                .iter()
                .flat_map(|s| s.usage.iter())
                .filter(|e| e.at_ms >= now - 3_600_000 && e.at_ms <= now + 60_000)
                .fold(0u64, |n, e| n.saturating_add(e.total)),
            threads_db,
            rollout_files: summaries.len() as u32,
            usage_events: usage_count,
            quota_snapshots: quota_samples,
            truncated_files: summaries.iter().filter(|s| s.truncated).count() as u32,
            last_rollout_at: newest.map(|s| util::date_from_ms(s.updated_at_ms)),
        },
    }
}
