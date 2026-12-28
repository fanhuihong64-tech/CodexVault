use super::{threads::project_for, Owners, RolloutSummary, ThreadRow, Window};
use crate::model::FusionAccount;
use crate::model::FusionBucket;
use crate::model::FusionShare;
use crate::model::FusionTotals;
use crate::model::StoredAccount;
use crate::service;
use crate::util;
use std::collections::BTreeMap;
use std::collections::HashMap;

fn share_list(
    map: BTreeMap<String, (u64, Option<String>)>,
    total: u64,
    limit: usize,
) -> Vec<FusionShare> {
    let mut list: Vec<FusionShare> = map
        .into_iter()
        .map(|(key, (tokens, detail))| FusionShare {
            label: key.clone(),
            key,
            tokens,
            share: if total > 0 {
                tokens as f64 / total as f64
            } else {
                0.0
            },
            detail,
        })
        .collect();
    list.sort_by_key(|row| std::cmp::Reverse(row.tokens));
    list.truncate(limit);
    list
}

#[derive(Default)]
struct Attribution {
    tokens: HashMap<String, u64>,
    last: HashMap<String, i64>,
    sessions: HashMap<String, u32>,
    models: BTreeMap<String, (u64, Option<String>)>,
    projects: BTreeMap<String, (u64, Option<String>)>,
}

impl Attribution {
    fn record(
        &mut self,
        owner: &str,
        at: i64,
        amount: u64,
        model: Option<&str>,
        cwd: Option<&str>,
        projects: &HashMap<String, String>,
    ) {
        let tokens = self.tokens.entry(owner.to_owned()).or_default();
        *tokens = tokens.saturating_add(amount);
        let last = self.last.entry(owner.to_owned()).or_default();
        *last = (*last).max(at);
        let model = self
            .models
            .entry(model.unwrap_or("未知模型").to_owned())
            .or_default();
        model.0 = model.0.saturating_add(amount);
        let project = project_for(cwd, projects).unwrap_or_else(|| "未归属项目".into());
        let entry = self.projects.entry(project).or_default();
        entry.0 = entry.0.saturating_add(amount);
        if entry.1.is_none() {
            entry.1 = cwd.map(str::to_owned);
        }
    }

    fn rows(&self, accounts: &[StoredAccount], active_id: Option<&str>) -> Vec<FusionAccount> {
        let account_tokens = &self.tokens;
        let account_sessions = &self.sessions;
        let account_last = &self.last;
        let mut account_rows: Vec<FusionAccount> = accounts
            .iter()
            .map(|account| {
                let tokens = account_tokens.get(&account.id).copied().unwrap_or(0);
                let sessions = account_sessions.get(&account.id).copied().unwrap_or(0);
                let last = account_last.get(&account.id).copied().unwrap_or(0);
                FusionAccount {
                    id: account.id.clone(),
                    name: service::display_name(account),
                    account_id: account.account_id.clone(),
                    plan_type: account.plan_type.clone(),
                    tokens,
                    sessions,
                    last_active_at: (last > 0).then(|| util::date_from_ms(last)),
                    primary_remaining: account
                        .quota
                        .as_ref()
                        .and_then(|q| q.primary.as_ref().map(|w| w.remaining_percent)),
                    secondary_remaining: account
                        .quota
                        .as_ref()
                        .and_then(|q| q.secondary.as_ref().map(|w| w.remaining_percent)),
                    quota_fetched_at: account
                        .quota
                        .as_ref()
                        .map(|q| q.fetched_at.clone())
                        .filter(|s| !s.is_empty()),
                    active: active_id == Some(account.id.as_str()),
                }
            })
            .collect();
        for (key, tokens) in account_tokens {
            if key.starts_with("unknown") && *tokens > 0 {
                let last = account_last.get(key).copied().unwrap_or(0);
                account_rows.push(FusionAccount {
                    id: key.clone(),
                    name: "未归属账户".into(),
                    account_id: key.strip_prefix("unknown:").map(str::to_string),
                    plan_type: None,
                    tokens: *tokens,
                    sessions: 0,
                    last_active_at: (last > 0).then(|| util::date_from_ms(last)),
                    primary_remaining: None,
                    secondary_remaining: None,
                    quota_fetched_at: None,
                    active: false,
                });
            }
        }
        account_rows.sort_by_key(|row| std::cmp::Reverse(row.tokens));

        account_rows
    }
}

pub(super) struct Usage {
    pub totals: FusionTotals,
    pub buckets: Vec<FusionBucket>,
    pub accounts: Vec<FusionAccount>,
    pub models: Vec<FusionShare>,
    pub projects: Vec<FusionShare>,
    pub events: u32,
}

pub(super) fn summarize(
    window: Window,
    owners: &Owners<'_>,
    accounts: &[StoredAccount],
    active_id: Option<&str>,
    threads: &[ThreadRow],
    summaries: &[RolloutSummary],
    projects: &HashMap<String, String>,
) -> Usage {
    let thread_by_id: HashMap<&str, &ThreadRow> =
        threads.iter().map(|t| (t.id.as_str(), t)).collect();

    // ---- usage events + timeline ----
    let mut buckets: Vec<FusionBucket> = (0..window.count)
        .map(|index| FusionBucket {
            start: util::date_from_ms(window.start + index as i64 * window.bucket_ms),
            ..Default::default()
        })
        .collect();
    let mut totals = FusionTotals::default();

    let mut by = Attribution::default();
    let mut usage_count = 0;
    for summary in summaries {
        let owner = owners.resolve(summary.account_id.as_deref(), summary.user_id.as_deref());
        let owner_key = owner
            .map(|a| a.id.clone())
            .or_else(|| {
                summary
                    .account_id
                    .as_ref()
                    .map(|id| format!("unknown:{id}"))
            })
            .unwrap_or_else(|| "unknown".into());
        for event in &summary.usage {
            if !window.contains(event.at_ms) {
                continue;
            }
            usage_count += 1;
            totals.tokens = totals.tokens.saturating_add(event.total);
            totals.input = totals.input.saturating_add(event.input);
            totals.cached = totals.cached.saturating_add(event.cached);
            totals.output = totals.output.saturating_add(event.output);
            totals.reasoning = totals.reasoning.saturating_add(event.reasoning);
            let index = window.bucket(event.at_ms);
            let bucket = &mut buckets[index];
            bucket.input = bucket.input.saturating_add(event.input);
            bucket.cached = bucket.cached.saturating_add(event.cached);
            bucket.output = bucket.output.saturating_add(event.output);
            bucket.reasoning = bucket.reasoning.saturating_add(event.reasoning);
            bucket.total = bucket.total.saturating_add(event.total);

            let cwd = event
                .thread_id
                .as_deref()
                .and_then(|id| thread_by_id.get(id))
                .and_then(|thread| thread.cwd.as_deref())
                .or(summary.cwd.as_deref());
            by.record(
                &owner_key,
                event.at_ms,
                event.total,
                event.model.as_deref(),
                cwd,
                projects,
            );
        }
    }
    // A thread total is a fallback, never additive with per-turn usage.
    for thread in threads
        .iter()
        .filter(|thread| window.contains(thread.updated_ms))
    {
        totals.sessions += 1;
        let owner = owners.resolve(thread.account_id.as_deref(), None);
        if let Some(account) = owner {
            *by.sessions.entry(account.id.clone()).or_default() += 1;
        }
        if usage_count == 0 && window.allow_thread_estimates {
            totals.tokens = totals.tokens.saturating_add(thread.tokens_used);
            by.record(
                owner.map_or("unknown", |a| a.id.as_str()),
                thread.updated_ms,
                thread.tokens_used,
                thread.model.as_deref(),
                thread.cwd.as_deref(),
                projects,
            );
        }
    }
    totals.cache_hit_rate = if totals.input > 0 {
        totals.cached as f64 / totals.input as f64
    } else {
        0.0
    };

    let account_rows = by.rows(accounts, active_id);
    totals.active_accounts = account_rows
        .iter()
        .filter(|a| a.tokens > 0 || a.sessions > 0)
        .count() as u32;

    let models = share_list(by.models, totals.tokens, 8);
    let projects = share_list(by.projects, totals.tokens, 8);
    Usage {
        totals,
        buckets,
        accounts: account_rows,
        models,
        projects,
        events: usage_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fusion::UsageEvent;

    #[test]
    fn fallback_counts_threads_only_when_no_events_are_in_range() {
        let window = Window::new(24, 100_000_000);
        let accounts = [StoredAccount {
            id: "local".into(),
            account_id: Some("A".into()),
            user_id: Some("U".into()),
            ..Default::default()
        }];
        let owners = Owners::new(&accounts);
        let threads = [ThreadRow {
            id: "session".into(),
            account_id: Some("a".into()),
            tokens_used: 700,
            updated_ms: window.now,
            ..Default::default()
        }];
        let collect = |at_ms| {
            summarize(
                window,
                &owners,
                &accounts,
                Some("local"),
                &threads,
                &[RolloutSummary {
                    user_id: Some("u".into()),
                    usage: vec![UsageEvent {
                        at_ms,
                        total: 23,
                        ..Default::default()
                    }],
                    ..Default::default()
                }],
                &HashMap::new(),
            )
        };
        for (at, tokens, events) in [
            (window.start - 1, 700, 0),
            (window.start, 23, 1),
            (window.now + 60_000, 23, 1),
            (window.now + 60_001, 700, 0),
        ] {
            let result = collect(at);
            assert_eq!(result.totals.tokens, tokens);
            assert_eq!(result.events, events);
            assert_eq!(result.accounts[0].tokens, tokens);
            assert_eq!(result.accounts[0].sessions, 1);
            assert_eq!(result.totals.sessions, 1);
        }
        assert_eq!(collect(window.start).buckets[0].total, 23);
        assert_eq!(collect(window.now).buckets.last().unwrap().total, 23);
    }

    #[test]
    fn account_id_wins_over_a_conflicting_user_id() {
        let accounts = [
            StoredAccount {
                id: "first".into(),
                account_id: Some("primary".into()),
                ..Default::default()
            },
            StoredAccount {
                id: "second".into(),
                user_id: Some("user".into()),
                ..Default::default()
            },
        ];
        let owners = Owners::new(&accounts);
        assert_eq!(
            owners.resolve(Some("PRIMARY"), Some("USER")).unwrap().id,
            "first"
        );
        assert_eq!(owners.resolve(None, Some("USER")).unwrap().id, "second");
        assert!(owners.resolve(Some("unknown"), None).is_none());
        assert!(owners.resolve(Some("unknown"), Some("user")).is_none());
    }
}
