use super::MonitorState;
use crate::model::Settings;
use crate::store::VaultStore;
use std::collections::HashSet;

/// Minimum spacing for automated reads, including after a manual refresh.
const REFRESH_FLOOR_SECS: u32 = 15;

/// A Codex log write this recent means a turn is in flight right now.
const ACTIVITY_WINDOW_MS: i64 = 12_000;
/// Floor between two activity-triggered quota reads.
const ACTIVITY_MIN_MS: i64 = 25_000;
pub(super) struct AccountPlan {
    pub(super) id: String,
    pub(super) auth_mode: String,
    status: String,
    resets: [Option<i64>; 2],
}

pub(super) fn plan_from_store(store: &VaultStore) -> (Settings, Option<String>, Vec<AccountPlan>) {
    let offset = crate::quota_clock::offset();
    (
        store.settings.clone(),
        store.active_account_id.clone(),
        store
            .accounts
            .iter()
            .map(|a| AccountPlan {
                id: a.id.clone(),
                auth_mode: a.auth_mode.clone(),
                status: a.status.clone(),
                resets: [
                    a.quota.as_ref().and_then(|q| q.primary.as_ref()),
                    a.quota.as_ref().and_then(|q| q.secondary.as_ref()),
                ]
                .map(|w| crate::util::parse_iso_ms(w?.resets_at.as_deref()).map(|t| t - offset)),
            })
            .collect(),
    )
}

pub(super) fn effective_interval(settings: &Settings, live: bool) -> u32 {
    let slow = settings.refresh_interval_min.saturating_mul(60);
    // Turning the fast lane off must not disable background refreshes for the
    // active account; it simply falls back to the regular interval.
    if live && settings.live_refresh_secs > 0 {
        settings.live_refresh_secs
    } else {
        slow
    }
}

impl AccountPlan {
    pub(super) fn interval(
        &self,
        settings: &Settings,
        active: bool,
        running: bool,
        tracked: bool,
    ) -> u32 {
        let secs = effective_interval(settings, self.live(settings, active, running));
        if tracked && self.status != "reauth" {
            if secs == 0 {
                300
            } else {
                secs.min(300)
            }
        } else {
            secs
        }
    }
    pub(super) fn live(&self, settings: &Settings, active: bool, running: bool) -> bool {
        active && running && settings.live_refresh_secs > 0 && self.status != "reauth"
    }
}

const FLOOR_MS: i64 = REFRESH_FLOOR_SECS as i64 * 1000;
const BATCH: usize = 4;

// After a rollover the service can keep returning the old deadline briefly.
// Probe only at bounded offsets. Never synthesize a reset or start from a timer.
fn boundary_due(reset: i64, last: i64, tracked: bool) -> Option<i64> {
    let offsets: &[i64] = if tracked {
        &[1000, 16_000, 46_000, 91_000]
    } else {
        &[1000]
    };
    offsets
        .iter()
        .map(|d| reset + d)
        .find(|at| *at > last)
        .map(|at| at.max(last + FLOOR_MS))
}

pub(super) fn due_accounts(
    mon: &mut MonitorState,
    settings: &Settings,
    active_id: Option<&str>,
    accounts: &[AccountPlan],
    now: i64,
) -> Vec<String> {
    let tracked_ids: HashSet<_> = settings
        .window_accounts
        .iter()
        .filter(|_| settings.start_five_hour)
        .collect();
    mon.window_status.retain(|id, _| tracked_ids.contains(id));
    mon.window_recheck.retain(|id| tracked_ids.contains(id));
    mon.window_queue.retain(|id| tracked_ids.contains(id));
    let mut due = Vec::new();
    let mut keep = HashSet::new();
    for account in accounts {
        if account.auth_mode != "oauth" {
            continue;
        }
        keep.insert(account.id.clone());
        let is_active = active_id == Some(account.id.as_str());

        let tracked = tracked_ids.contains(&account.id);
        let interval = account.interval(settings, is_active, mon.codex_running, tracked);
        // Keep the active credential stable during a resumed turn. Other authorized
        // windows use independent sessions and must not wait for a six-hour turn.
        if interval == 0 || account.status == "reauth" || (mon.handoff && (is_active || !tracked)) {
            mon.next_due.remove(&account.id);
            continue;
        }
        let failed = mon.errors.contains_key(&account.id);
        let interval = interval.max(REFRESH_FLOOR_SECS);
        let last = mon.last_attempt.get(&account.id).copied().unwrap_or(0);
        // A backwards clock jump must not postpone the next successful sample for hours.
        let mut next = if last > now || last == 0 {
            now
        } else if failed {
            let factor = 1_u32 << mon.failures.get(&account.id).copied().unwrap_or(1).min(5);
            last + i64::from(interval.saturating_mul(factor).min(900).max(interval)) * 1000
        } else {
            last + i64::from(interval) * 1000
        };
        if !failed {
            if let Some(deadline) = account
                .resets
                .iter()
                .flatten()
                .filter_map(|&r| boundary_due(r, last, tracked))
                .min()
            {
                next = next.min(deadline);
            }
            if tracked
                && (!mon.window_status.contains_key(&account.id)
                    || mon.window_recheck.contains(&account.id))
            {
                next = next.min(last + FLOOR_MS);
            }
            if is_active
                && mon.codex_running
                && settings.live_refresh_secs > 0
                && (0..=ACTIVITY_WINDOW_MS).contains(&(now - mon.last_activity_ms))
            {
                next = next.min(last + ACTIVITY_MIN_MS);
            }
        }
        mon.next_due.insert(account.id.clone(), next);
        if now >= next
            && !mon.in_flight.contains(&account.id)
            && mon.window_running.as_ref() != Some(&account.id)
            && !mon.window_queue.contains(&account.id)
        {
            due.push((
                if last == 0 { 0 } else { next },
                !tracked,
                !is_active,
                account.id.clone(),
            ));
        }
    }
    mon.next_due.retain(|id, _| keep.contains(id));
    mon.last_attempt.retain(|id, _| keep.contains(id));
    mon.errors.retain(|id, _| keep.contains(id));

    mon.failures.retain(|id, _| keep.contains(id));
    due.sort_unstable();
    due.into_iter()
        .take(BATCH)
        .map(|(_, _, _, id)| id)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oauth() -> AccountPlan {
        AccountPlan {
            id: "a".into(),
            auth_mode: "oauth".into(),
            status: "ok".into(),
            resets: [None, None],
        }
    }

    #[test]
    fn opt_in_tracks_only_selected_accounts_even_when_inactive() {
        let settings = Settings {
            start_five_hour: true,
            window_accounts: vec!["b".into()],
            refresh_interval_min: 0,
            live_refresh_secs: 0,
            ..Default::default()
        };
        let mut mon = MonitorState::default();
        let mut other = oauth();
        other.id = "b".into();
        mon.last_attempt.insert("b".into(), 380_000);
        assert_eq!(
            due_accounts(&mut mon, &settings, Some("a"), &[other, oauth()], 400_000),
            ["b"]
        );
    }

    #[test]
    fn both_reset_boundaries_trigger_once_with_floor_and_no_retry_storm() {
        let mut state = MonitorState::default();
        let mut a = oauth();
        a.resets = [Some(105_000), Some(184_000)];
        let settings = Settings::default();
        let due = |mon: &mut MonitorState, now| {
            due_accounts(mon, &settings, None, std::slice::from_ref(&a), now)
        };
        state.last_attempt.insert("a".into(), 100_000);
        assert!(due(&mut state, 110_000).is_empty());
        assert_eq!(due(&mut state, 115_000), ["a"]);
        state.last_attempt.insert("a".into(), 115_000);
        assert!(due(&mut state, 184_000).is_empty());
        assert_eq!(due(&mut state, 185_000), ["a"]);
        state.last_attempt.insert("a".into(), 185_000);
        assert!(due(&mut state, 200_000).is_empty());
    }

    #[test]
    fn stale_boundary_probes_end_and_rollback_recovers() {
        let reset = 100_000;
        assert_eq!(boundary_due(reset, 95_000, true), Some(110_000));
        assert_eq!(boundary_due(reset, 110_000, true), Some(125_000));
        assert_eq!(boundary_due(reset, 125_000, true), Some(146_000));
        assert_eq!(boundary_due(reset, 146_000, true), Some(191_000));
        assert_eq!(boundary_due(reset, 191_000, true), None);
        let mut m = MonitorState::default();
        m.last_attempt.insert("a".into(), 9_000_000);
        assert_eq!(
            due_accounts(&mut m, &Settings::default(), None, &[oauth()], 500_000),
            ["a"]
        );
    }

    #[test]
    fn handoff_only_admits_selected_non_active_windows() {
        let mut m = MonitorState {
            handoff: true,
            ..Default::default()
        };
        let cfg = Settings {
            start_five_hour: true,
            window_accounts: vec!["a".into(), "b".into()],
            ..Default::default()
        };
        let plans = [
            oauth(),
            AccountPlan {
                id: "b".into(),
                ..oauth()
            },
            AccountPlan {
                id: "c".into(),
                ..oauth()
            },
        ];
        assert_eq!(
            due_accounts(&mut m, &cfg, Some("a"), &plans, 400_000),
            ["b"]
        );
        assert!(!m.next_due.contains_key("a") && !m.next_due.contains_key("c"));
        m.handoff = false;
        assert_eq!(
            due_accounts(&mut m, &cfg, Some("a"), &plans, 400_001).len(),
            3
        );
    }

    #[test]
    fn bounded_batches_do_not_lose_deferred_checks() {
        let mut m = MonitorState::default();
        let plans: Vec<_> = (0..9)
            .map(|i| AccountPlan {
                id: i.to_string(),
                ..oauth()
            })
            .collect();
        let cfg = Settings {
            start_five_hour: true,
            window_accounts: vec!["8".into()],
            ..Default::default()
        };
        m.window_recheck.insert("8".into());
        let first = due_accounts(&mut m, &cfg, None, &plans, 400_000);
        assert_eq!(first.len(), BATCH);
        assert_eq!(first[0], "8");
        m.in_flight.extend(first);
        let second = due_accounts(&mut m, &cfg, None, &plans, 400_001);
        assert_eq!(second.len(), BATCH);
        assert!(!second.iter().any(|id| m.in_flight.contains(id)));
    }

    #[test]
    fn manual_only_and_removed_accounts_do_not_keep_due_times() {
        let settings = Settings {
            refresh_interval_min: 0,
            live_refresh_secs: 0,
            ..Default::default()
        };
        let mut state = MonitorState::default();
        state.next_due.insert("a".into(), 1);
        state.next_due.insert("old".into(), 1);
        state.errors.insert("old".into(), "offline".into());
        assert!(due_accounts(&mut state, &settings, Some("a"), &[oauth()], 200_000).is_empty());
        assert!(state.next_due.is_empty() && state.errors.is_empty());
    }

    #[test]
    fn live_refresh_respects_floor_backoff_and_debounce() {
        let settings = Settings {
            refresh_interval_min: 5,
            live_refresh_secs: 1,
            ..Default::default()
        };
        let mut state = MonitorState {
            codex_running: true,
            ..Default::default()
        };
        state.last_attempt.insert("a".into(), 100_000);
        let due = |state: &mut MonitorState, at| {
            due_accounts(state, &settings, Some("a"), &[oauth()], at)
        };
        assert!(due(&mut state, 114_999).is_empty());
        assert_eq!(due(&mut state, 115_000), ["a"]);
        state.record_result("a", &Err("offline".into()));
        assert!(due(&mut state, 129_999).is_empty());
        assert_eq!(due(&mut state, 130_000), ["a"]);
        state.last_activity_ms = 124_000;
        assert!(due(&mut state, 124_999).is_empty());
        assert!(due(&mut state, 125_000).is_empty());
        state.record_result("a", &Err("offline".into()));
        assert!(due(&mut state, 159_999).is_empty());
        assert_eq!(due(&mut state, 160_000), ["a"]);
        state.record_result("a", &Ok(()));
        assert!(state.errors.is_empty());
    }
}
