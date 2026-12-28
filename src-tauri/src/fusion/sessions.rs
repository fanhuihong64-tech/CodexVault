use super::{threads::project_for, Owners, RolloutSummary, ThreadRow, Window};
use crate::model::FusionSession;
use crate::service;
use crate::util;
use std::collections::HashMap;
use std::collections::HashSet;

const MAX_SESSIONS: usize = 30;

pub(super) fn recent(
    window: Window,
    owners: &Owners<'_>,
    threads: &[ThreadRow],
    summaries: &[RolloutSummary],
    projects: &HashMap<String, String>,
) -> (Vec<FusionSession>, u32) {
    let threads_in_range = threads.iter().filter(|t| window.contains(t.updated_ms));
    let mut sessions: Vec<FusionSession> = threads_in_range
        .take(MAX_SESSIONS)
        .map(|thread| FusionSession {
            id: thread.id.clone(),
            title: thread.title.clone(),
            model: thread.model.clone(),
            account_name: owners
                .resolve(thread.account_id.as_deref(), None)
                .map(service::display_name),
            project: project_for(thread.cwd.as_deref(), projects),
            cwd: thread.cwd.clone(),
            git_branch: thread.git_branch.clone(),
            tokens_used: thread.tokens_used,
            updated_at: (thread.updated_ms > 0).then(|| util::date_from_ms(thread.updated_ms)),
            archived: thread.archived,
            source: thread.source.clone(),
        })
        .collect();
    let known_sessions: HashSet<&str> = threads.iter().map(|thread| thread.id.as_str()).collect();
    let mut rollout_only = Vec::new();
    for summary in summaries {
        let Some(session_id) = summary.session_id.as_deref() else {
            continue;
        };
        if known_sessions.contains(session_id) {
            continue;
        }
        let mut tokens = 0u64;
        let mut last = 0i64;
        let mut model = None;
        for event in &summary.usage {
            if !window.contains(event.at_ms) {
                continue;
            }
            tokens = tokens.saturating_add(event.total);
            if event.at_ms >= last {
                last = event.at_ms;
                model = event.model.clone().or(model);
            }
        }
        if tokens == 0 {
            continue;
        }
        rollout_only.push(FusionSession {
            id: session_id.to_string(),
            title: format!("会话 {}", session_id.chars().take(8).collect::<String>()),
            model,
            account_name: owners
                .resolve(summary.account_id.as_deref(), summary.user_id.as_deref())
                .map(service::display_name),
            project: project_for(summary.cwd.as_deref(), projects),
            cwd: summary.cwd.clone(),
            git_branch: None,
            tokens_used: tokens,
            updated_at: (last > 0).then(|| util::date_from_ms(last)),
            archived: false,
            source: summary.source.clone(),
        });
    }
    rollout_only.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    let extra = rollout_only.len() as u32;
    sessions.extend(rollout_only.into_iter().take(10));
    sessions.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    sessions.truncate(MAX_SESSIONS + 10);

    (sessions, extra)
}
