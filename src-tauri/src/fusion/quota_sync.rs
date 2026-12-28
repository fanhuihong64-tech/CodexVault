use super::{cache, RateSample};
use crate::codex_home;
use crate::model::CreditsInfo;
use crate::model::FusionQuotaSync;
use crate::model::FusionQuotaUpdate;
use crate::model::QuotaSnapshot;
use crate::model::QuotaWindow;
use crate::model::StoredAccount;
use crate::quota;
use crate::service;
use crate::service::AppState;
use crate::store::AccountPatch;
use crate::store::VaultStore;
use crate::util;
use std::collections::HashMap;
use std::path::Path;

fn window(kind: &str, used: f64, minutes: Option<f64>, resets_at: Option<i64>) -> QuotaWindow {
    let seconds = minutes.filter(|m| *m > 0.0).map(|m| m * 60.0);
    QuotaWindow {
        kind: kind.to_string(),
        label: quota::window_label(seconds, kind),
        used_percent: used,
        remaining_percent: (100.0 - used).clamp(0.0, 100.0),
        window_seconds: seconds,
        resets_at: resets_at.map(|secs| util::date_from_ms(secs.saturating_mul(1000))),
        limit_reached: Some(used >= 100.0),
    }
}

pub(super) fn rate_to_quota(sample: &RateSample, at_ms: i64) -> Option<QuotaSnapshot> {
    let primary = sample.primary_used.map(|used| {
        window(
            "primary",
            used,
            sample.primary_window_minutes,
            sample.primary_resets_at,
        )
    });
    let secondary = sample.secondary_used.map(|used| {
        window(
            "secondary",
            used,
            sample.secondary_window_minutes,
            sample.secondary_resets_at,
        )
    });
    if primary.is_none() && secondary.is_none() {
        return None;
    }
    let credits =
        if sample.credits_has || sample.credits_unlimited || sample.credits_balance.is_some() {
            Some(CreditsInfo {
                has_credits: sample.credits_has,
                unlimited: sample.credits_unlimited,
                balance: sample.credits_balance,
            })
        } else {
            None
        };
    Some(QuotaSnapshot {
        plan_type: sample.plan_type.clone(),
        primary,
        secondary,
        credits,
        limit_reached: sample.limit_reached,
        fetched_at: util::date_from_ms(at_ms),
        ..Default::default()
    })
}

fn find_account(
    store: &VaultStore,
    account_id: Option<&str>,
    user_id: Option<&str>,
) -> Option<StoredAccount> {
    if let Some(id) = account_id {
        if let Some(account) = store.accounts.iter().find(|a| {
            a.account_id
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case(id))
        }) {
            return Some(account.clone());
        }
    }
    if let Some(uid) = user_id {
        if let Some(account) = store.accounts.iter().find(|a| {
            a.user_id
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case(uid))
        }) {
            return Some(account.clone());
        }
    }
    // Only fall back to the active account when the session carries no identity.
    if account_id.is_none() && user_id.is_none() {
        return store
            .active_account_id
            .as_ref()
            .and_then(|id| store.get_account(id));
    }
    None
}

/// Fuses the newest Codex `rate_limits` snapshots into the vault. Returns only
/// the accounts whose cached quota actually advanced.
pub fn sync_quota(state: &AppState) -> FusionQuotaSync {
    sync_quota_at(state, &codex_home::resolve_shared_codex_home())
}

pub(super) fn sync_quota_at(state: &AppState, codex_home: &Path) -> FusionQuotaSync {
    let summaries = cache::collect(state, codex_home, 8);
    let mut store = state.store.lock().unwrap();
    let data_dir = store.data_dir.clone();

    let mut snapshots = 0u32;
    let mut last_sample_at: Option<i64> = None;
    let mut latest: HashMap<String, &RateSample> = HashMap::new();
    for summary in &summaries {
        let sample = summary
            .rates
            .iter()
            .filter(|r| r.primary_used.is_some() || r.secondary_used.is_some())
            .max_by_key(|r| r.at_ms);
        let Some(sample) = sample else { continue };
        snapshots += 1;
        last_sample_at =
            Some(last_sample_at.map_or(sample.at_ms, |current| current.max(sample.at_ms)));
        let Some(account) = find_account(
            &store,
            summary.account_id.as_deref(),
            summary.user_id.as_deref(),
        ) else {
            continue;
        };
        let entry = latest.entry(account.id.clone()).or_insert(sample);
        if sample.at_ms > entry.at_ms {
            *entry = sample;
        }
    }

    let mut updated = Vec::new();
    for (id, sample) in latest {
        let Some(account) = store.get_account(&id) else {
            continue;
        };
        let existing_ms = account
            .quota
            .as_ref()
            .and_then(|q| util::parse_iso_ms(Some(q.fetched_at.as_str())))
            .unwrap_or(0);
        if sample.at_ms <= existing_ms {
            continue;
        }
        let Some(mut snapshot) = rate_to_quota(sample, sample.at_ms) else {
            continue;
        };
        if let Some(prior) = &account.quota {
            snapshot.additional = prior.additional.clone();
            snapshot.code_review = prior.code_review.clone();
        }
        let at = snapshot.fetched_at.clone();
        let patch = AccountPatch {
            quota: Some(Some(snapshot.clone())),
            plan_type: sample.plan_type.clone().map(Some),
            status: Some("ok".into()),
            status_code: Some(None),
            status_message: Some(None),
            last_synced_at: Some(Some(at.clone())),
            ..Default::default()
        };
        if store.update_account(&id, patch).is_err() {
            continue;
        }
        crate::quota_history::record(
            &data_dir,
            &id,
            &at,
            snapshot.primary.as_ref().map(|w| w.remaining_percent),
            snapshot.secondary.as_ref().map(|w| w.remaining_percent),
        );
        updated.push(FusionQuotaUpdate {
            account_id: id,
            account_name: service::display_name(&account),
            at,
            plan_type: sample.plan_type.clone(),
            primary_used: sample.primary_used,
            secondary_used: sample.secondary_used,
        });
    }
    updated.sort_by(|left, right| right.at.cmp(&left.at));
    FusionQuotaSync {
        checked_at: util::now_iso(),
        scanned: summaries.len() as u32,
        snapshots,
        last_sample_at: last_sample_at.map(util::date_from_ms),
        updated,
    }
}
