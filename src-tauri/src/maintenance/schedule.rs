use super::MonitorState;
use crate::model::Settings;
use crate::store::VaultStore;
use std::collections::HashSet;

/// Minimum spacing between two usage reads for one account, even when the
/// manual refresh is hammered. Token renewal happens inside the same job.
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
                .map(|w| crate::util::parse_iso_ms(w?.resets_at.as_deref())),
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
    pub(super) fn interval(&self, settings: &Settings, active: bool, running: bool) -> u32 {
        let secs = effective_interval(settings, self.live(settings, active, running));
        if settings.watches(&self.id) && self.status != "reauth" {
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

pub(super) fn due_accounts(
    mon: &mut MonitorState,
    settings: &Settings,
    active_id: Option<&str>,
    accounts: &[AccountPlan],
    now: i64,
) -> Vec<String> {
    mon.window_status.retain(|id, _| settings.watches(id));
    mon.window_recheck.retain(|id| settings.watches(id));
    mon.window_queue.retain(|id| settings.watches(id));
    let mut due = Vec::new();
    let mut keep = HashSet::new();
    for account in accounts {
        if account.auth_mode != "oauth" {
            continue;
        }
        keep.insert(account.id.clone());
        let is_active = active_id == Some(account.id.as_str());

        let interval = account.interval(settings, is_active, mon.codex_running);
        if interval == 0 {
            mon.next_due.remove(&account.id);
            continue;
        }

        let interval = interval.max(REFRESH_FLOOR_SECS);
        let interval = if mon.errors.contains_key(&account.id) {
            interval.saturating_mul(2).min(900)
        } else {
            interval
        };
        let last = mon.last_attempt.get(&account.id).copied().unwrap_or(0);
        // One extra refresh at each boundary. The last attempt consumes the deadline
        // even if the server is late returning the new cycle. Respect manual-only mode.
        let mut next = last + i64::from(interval) * 1000;
        if account.status != "reauth" && !mon.errors.contains_key(&account.id) {
            if let Some(reset) = account
                .resets
                .iter()
                .flatten()
                .filter(|&&at| at >= last)
                .min()
            {
                next = next.min((reset + 1000).max(last + i64::from(REFRESH_FLOOR_SECS) * 1000));
            }
        }
        if settings.watches(&account.id)
            && (!mon.window_status.contains_key(&account.id)
                || mon.window_recheck.contains(&account.id))
            && account.status != "reauth"
        {
            next = next.min(last + i64::from(REFRESH_FLOOR_SECS) * 1000);
        }
        mon.next_due.insert(account.id.clone(), next);
        // Codex is actively producing turns: read the quota again without
        // waiting for the full interval, debounced so a long turn does not
        // hammer the usage endpoint.
        let recently_active = is_active
            && mon.codex_running
            && settings.live_refresh_secs > 0
            && now - mon.last_activity_ms <= ACTIVITY_WINDOW_MS;
        let activity_due = recently_active && now - last >= ACTIVITY_MIN_MS;
        if (now >= next || activity_due)
            && mon.window_running.as_ref() != Some(&account.id)
            && !mon.window_queue.contains(&account.id)
        {
            mon.window_recheck.remove(&account.id);
            due.push(account.id.clone());
        }
    }
    mon.next_due.retain(|id, _| keep.contains(id));
    mon.last_attempt.retain(|id, _| keep.contains(id));
    mon.errors.retain(|id, _| keep.contains(id));

    due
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
        assert_eq!(due(&mut state, 125_000), ["a"]);
        state.record_result("a", &Ok(()));
        assert!(state.errors.is_empty());
    }
}
