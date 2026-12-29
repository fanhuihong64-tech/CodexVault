//! Durable ownership of an interrupted thread. A claim survives replacing the vault
//! or crashing between sending turn/start and receiving its acknowledgement.
use super::worker::Pause::{self, Stop, Wait};
use crate::{
    app_server, capabilities, codex_home, maintenance,
    model::{ResumePoint, StoredAccount, TaskCheckpoint, Unattended},
    service::{self, AppState},
    util,
};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{Emitter, Manager};
const MAX_AGE: i64 = 3_600_000;

pub(crate) fn project(value: &str) -> Result<String, String> {
    let path = Path::new(value);
    if !path.is_absolute()
        || value.starts_with(['\\', '/'])
        || path.parent().is_none()
        || !path.is_dir()
    {
        return Err("请选择本机的项目文件夹，不能是盘符根目录。".into());
    }
    let real = path.canonicalize().map_err(|_| "无法核实项目路径。")?;
    let normalized = codex_home::normalize_codex_cwd(real.to_str()).ok_or("项目路径无效。")?;
    if !Path::new(&normalized).is_absolute() || Path::new(&normalized).parent().is_none() {
        return Err("请选择本机项目。".into());
    }
    Ok(normalized)
}

pub(crate) fn exhausted(a: &StoredAccount) -> bool {
    a.quota.as_ref().is_some_and(|q| {
        q.limit_reached
            || [&q.primary, &q.secondary].into_iter().flatten().any(|w| {
                w.limit_reached == Some(true) || w.used_percent >= 100. || w.remaining_percent <= 0.
            })
    })
}

pub(crate) fn allows(plan: &Unattended, source: &str, target: &str) -> bool {
    plan.since > 0
        && source != target
        && [source, target]
            .iter()
            .all(|id| plan.accounts.iter().any(|v| v == id))
}

fn current(
    plan: &Unattended,
    task: &TaskCheckpoint,
    check: &app_server::ThreadCheck,
    now: i64,
) -> bool {
    let ended = check.ended;
    check.login_matches
        && check.readable
        && check.quota_failure
        && check.turn.is_some()
        && task.source == "sqlite"
        && task.cwd.as_ref() == Some(&plan.project)
        && task.cwd == check.cwd
        && ended.is_some_and(|at| at >= plan.since && (0..=MAX_AGE).contains(&(now - at)))
}

fn journal(dir: &Path) -> Result<rusqlite::Connection, String> {
    let db = rusqlite::Connection::open(dir.join("handoffs.sqlite"))
        .map_err(|_| "无法打开续接记录。")?;
    db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS claims(thread TEXT NOT NULL, turn TEXT NOT NULL, point TEXT NOT NULL, claimed_ms INTEGER NOT NULL, PRIMARY KEY(thread,turn)) WITHOUT ROWID;").map_err(|_|"无法校验续接记录。")?;
    Ok(db)
}

pub(super) fn claim(dir: &Path, point: &ResumePoint) -> Result<(), String> {
    let thread = point.task.thread_id.as_deref().ok_or("缺少会话 ID。")?;
    let turn = point.interrupted_turn.as_deref().ok_or("缺少中断轮次。")?;
    let changed = journal(dir)?
        .execute(
            "INSERT OR IGNORE INTO claims VALUES (?1,?2,?3,?4)",
            rusqlite::params![thread, turn, point.id, util::now_ms()],
        )
        .map_err(|_| "无法写入续接记录。")?;
    if changed != 1 {
        return Err("此轮已经尝试续接，请核对原会话。".into());
    }
    Ok(())
}

pub(crate) async fn prepare(
    state: &AppState,
    task: &TaskCheckpoint,
    from: &str,
    to: &str,
) -> Result<(String, crate::model::ContextSeal), String> {
    let paused = "未确认授权项目中的额度中断，已暂停无人值守切换。";
    let (plan, source) = {
        let store = state.store.lock().unwrap();
        (
            store.settings.unattended.clone().ok_or(paused)?,
            store.get_account(from).ok_or(paused)?,
        )
    };
    if !allows(&plan, from, to)
        || task.cwd.as_ref() != Some(&plan.project)
        || project(&plan.project)? != plan.project
    {
        return Err(paused.into());
    }
    let id = task.thread_id.as_deref().ok_or(paused)?;
    super::thread_url(Some(id))?;
    let core = capabilities::installed_core().ok_or("找不到本机 Codex。")?;
    let check = app_server::check_thread(
        &core,
        id,
        source.email.as_deref(),
        source.user_id.as_deref(),
    )
    .await?;
    if !current(&plan, task, &check, util::now_ms()) {
        return Err(paused.into());
    }
    // A held pre-send check must not disable every later handoff. It can only
    // be superseded by a separately verified, newer interruption.
    if state
        .store
        .lock()
        .unwrap()
        .resume_point
        .as_ref()
        .is_some_and(|p| p.status == "held" && !newer_failure(p, &check))
    {
        return Err("原断点仍待核对，已阻止重复切换。".into());
    }
    let turn = check.turn.ok_or(paused)?;
    let seal =
        super::context::seal(task, &turn).ok_or("会话记录不完整或工具结果未确认，已暂停切换。")?;
    if journal(&state.data_dir)?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM claims WHERE thread=?1 AND turn=?2)",
            [id, &turn],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(true)
    {
        return Err("此轮已有续接记录，已阻止重放。".into());
    }
    let store = state.store.lock().unwrap();
    if store.settings.unattended.as_ref() != Some(&plan)
        || !store.settings.auto_switch_on_low_quota
        || !crate::maintenance::auto_eligible(
            &source,
            &store.get_account(to).ok_or(paused)?,
            &store.settings,
            util::now_ms(),
        )
    {
        return Err(paused.into());
    }
    Ok((turn, seal))
}

fn newer_failure(p: &ResumePoint, check: &app_server::ThreadCheck) -> bool {
    check.quota_failure
        && check.turn.is_some()
        && check.turn != p.interrupted_turn
        && check
            .ended
            .zip(util::parse_iso_ms(Some(&p.created_at)))
            .is_some_and(|(end, created)| end > created)
}

pub(crate) async fn recheck(state: &AppState, mut p: ResumePoint) -> Result<(), String> {
    let stale = "断点已过期、授权已变更或原任务已有进展，请打开会话核对。";
    let created = util::parse_iso_ms(Some(&p.created_at)).ok_or(stale)?;
    if p.status != "held"
        || !(0..=MAX_AGE).contains(&(util::now_ms() - created))
        || !authorized(state, &p, "held")
        || !super::context::unchanged(&p.task, p.context_seal.as_ref().ok_or(stale)?)
    {
        return Err(stale.into());
    }
    let account = state
        .store
        .lock()
        .unwrap()
        .get_account(&p.to_account_id)
        .ok_or(stale)?;
    let (_, check) = super::inspect(&p, &account).await?;
    let id = p.task.thread_id.as_deref().ok_or(stale)?;
    let turn = check.turn.as_deref().ok_or(stale)?;
    if !check.quota_failure
        || check.cwd != p.task.cwd
        || p.interrupted_turn.as_deref().is_some_and(|old| old != turn)
        || !check
            .ended
            .is_some_and(|end| end <= created && created - end <= MAX_AGE)
        || journal(&state.data_dir)?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM claims WHERE thread=?1 AND turn=?2)",
                [id, turn],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(true)
        || !authorized(state, &p, "held")
    {
        return Err(stale.into());
    }
    let mut store = state.store.lock().unwrap();
    if !store
        .resume_point
        .as_ref()
        .is_some_and(|old| old.id == p.id && old.status == "held")
    {
        return Err(stale.into());
    }
    p.status = "queued".into();
    p.hold_reason = None;
    p.interrupted_turn = check.turn;
    store.set_resume_point(Some(p))?;
    state.maintenance.wake.notify_one();
    Ok(())
}

pub(super) fn authorized(state: &AppState, p: &ResumePoint, status: &str) -> bool {
    let store = state.store.lock().unwrap();
    store.settings.auto_switch_on_low_quota
        && store.active_account_id.as_ref() == Some(&p.to_account_id)
        && store.resume_point.as_ref().is_some_and(|v| {
            v.id == p.id && v.status == status && v.interrupted_turn == p.interrupted_turn
        })
        && store.settings.unattended.as_ref().is_some_and(|plan| {
            allows(
                plan,
                p.from_account_id.as_deref().unwrap_or_default(),
                &p.to_account_id,
            ) && p.task.cwd.as_ref() == Some(&plan.project)
                && util::parse_iso_ms(Some(&p.created_at))
                    .is_some_and(|created| created >= plan.since)
        })
}

fn publish(app: &tauri::AppHandle, state: &AppState) {
    let _ = app.emit(
        maintenance::EVENT_SNAPSHOT,
        service::get_snapshot_inner(state),
    );
}

pub(super) fn commit_start(
    app: &tauri::AppHandle,
    state: &AppState,
    p: &ResumePoint,
) -> Result<(), Pause> {
    let now = util::now_ms();
    let invalid = Stop("续接授权已变更或断点已过期");
    let created = util::parse_iso_ms(Some(&p.created_at)).ok_or(invalid)?;
    if !(0..=MAX_AGE).contains(&(now - created)) || !authorized(state, p, "queued") {
        return Err(invalid);
    }
    if super::busy() {
        return Err(Wait("等待当前任务结束"));
    }
    if !super::context::unchanged(&p.task, p.context_seal.as_ref().ok_or(invalid)?) {
        return Err(Stop("会话已有新内容或原始记录不完整"));
    }
    let runtime = service::get_snapshot_inner(state)
        .runtime
        .ok_or(Wait("等待本机登录状态"))?;
    if !runtime.auth_matches_active || !runtime.token_usable {
        return Err(Wait("等待目标账户登录生效"));
    }
    {
        let mut store = state.store.lock().unwrap();
        let plan = store.settings.unattended.as_ref().ok_or(invalid)?;
        if plan.since > created
            || !store.settings.auto_switch_on_low_quota
            || store.active_account_id.as_ref() != Some(&p.to_account_id)
            || !store.resume_point.as_ref().is_some_and(|v| {
                v.id == p.id && v.status == "queued" && v.interrupted_turn == p.interrupted_turn
            })
        {
            return Err(invalid);
        }
        claim(&state.data_dir, p).map_err(|_| Stop("无法安全登记或本轮已登记，已阻止重发"))?;
        let mut next = p.clone();
        next.hold_reason = None;
        next.status = "executing".into();
        store
            .set_resume_point(Some(next))
            .map_err(|_| Stop("无法保存执行状态，已阻止重发"))?;
    }
    publish(app, state);
    Ok(())
}

fn retry_delay(result: &Result<Option<bool>, Pause>, attempt: usize) -> Option<u64> {
    if matches!(result, Err(Wait(_))) {
        [2, 5, 10, 20].get(attempt).copied()
    } else {
        None
    }
}

// The worker holds a read lease throughout the turn. Switches and network
// restarts require the exclusive lease. UI settings can still cancel the turn.
pub(crate) fn dispatch(app: &tauri::AppHandle, state: &AppState) -> bool {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.load(Ordering::Acquire) {
        return true;
    }
    let Some(point) = state
        .store
        .lock()
        .unwrap()
        .resume_point
        .as_ref()
        .filter(|p| p.status == "queued")
        .cloned()
    else {
        return false;
    };
    if RUNNING.swap(true, Ordering::AcqRel) {
        return true;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                RUNNING.store(false, Ordering::Release);
            }
        }
        let _reset = Reset;
        let state = app.state::<AppState>();
        let Ok(_lease) = state.maintenance.operation() else {
            return;
        };
        if !state
            .store
            .lock()
            .unwrap()
            .resume_point
            .as_ref()
            .is_some_and(|v| v.id == point.id && v.status == "queued")
        {
            return;
        }
        let mut attempt = 0;
        let result = loop {
            let result = super::worker::run(&app, &state, &point).await;
            let Some(delay) = retry_delay(&result, attempt) else {
                break result;
            };
            attempt += 1;
            if let Err(reason) = result {
                let mut store = state.store.lock().unwrap();
                let Some(mut next) = store
                    .resume_point
                    .clone()
                    .filter(|p| p.id == point.id && p.status == "queued")
                else {
                    return;
                };
                next.hold_reason = Some(format!(
                    "{} · {} 秒后重查 ({}/4)",
                    reason.reason(),
                    delay,
                    attempt
                ));
                if store.set_resume_point(Some(next)).is_err() {
                    return;
                }
            }
            publish(&app, &state);
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        };
        let reopen = {
            let mut store = state.store.lock().unwrap();
            let Some(mut next) = store.resume_point.clone().filter(|v| v.id == point.id) else {
                return;
            };
            next.status = match (next.status.as_str(), result) {
                ("executing", Ok(Some(true))) => "finished",
                ("executing", Ok(Some(false))) => "interrupted",
                ("executing", _) => "uncertain",
                _ => "held",
            }
            .into();
            next.hold_reason = result.err().map(|r| r.reason().into());
            if next.status != "held" {
                next.interrupted_turn = None;
            }
            if store.set_resume_point(Some(next)).is_err() {
                return;
            }
            store.settings.reopen_thread_after_switch && matches!(result, Ok(Some(true)))
        };
        publish(&app, &state);
        if reopen
            && service::get_snapshot_inner(&state)
                .runtime
                .is_some_and(|r| r.auth_matches_active && r.codex_process_running)
        {
            let _ = super::reopen(&point);
        }
        state.maintenance.wake.notify_one();
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_hold_only_yields_to_a_new_verified_interruption() {
        let p = ResumePoint {
            created_at: util::date_from_ms(1_800_000_000_000),
            interrupted_turn: Some("old".into()),
            ..Default::default()
        };
        let mut c = app_server::ThreadCheck {
            readable: true,
            login_matches: true,
            cwd: None,
            quota_failure: true,
            turn: Some("new".into()),
            ended: Some(1_799_999_999_999),
        };
        assert!(!newer_failure(&p, &c));
        c.ended = Some(1_800_000_000_001);
        assert!(newer_failure(&p, &c));
        c.turn = p.interrupted_turn.clone();
        assert!(!newer_failure(&p, &c));
    }
    #[test]
    fn retry_only_before_send_and_only_for_transient_results() {
        assert_eq!(retry_delay(&Err(Wait("login")), 0), Some(2));
        assert_eq!(retry_delay(&Err(Wait("login")), 4), None);
        for r in [
            Err(Stop("scope")),
            Ok(None),
            Ok(Some(false)),
            Ok(Some(true)),
        ] {
            assert_eq!(retry_delay(&r, 0), None);
        }
    }
    #[test]
    fn claim_survives_restart_and_different_switch_id() {
        let root = std::env::temp_dir().join(util::new_uuid());
        std::fs::create_dir(&root).unwrap();
        let mut p = ResumePoint {
            task: TaskCheckpoint {
                thread_id: Some("thread".into()),
                ..Default::default()
            },
            interrupted_turn: Some("t".into()),
            ..Default::default()
        };
        claim(&root, &p).unwrap();
        p.id = "other".into();
        assert!(claim(&root, &p).is_err());
        p.interrupted_turn = Some("new".into());
        claim(&root, &p).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn scope_and_time_must_match() {
        let plan = Unattended {
            project: "project".into(),
            since: 100,
            accounts: vec!["a".into(), "b".into()],
        };
        assert!(allows(&plan, "a", "b"));
        assert!(!allows(&plan, "b", "c"));
        assert!(!allows(&plan, "b", "b"));
        let task = TaskCheckpoint {
            source: "sqlite".into(),
            cwd: Some("project".into()),
            ..Default::default()
        };
        let mut check = app_server::ThreadCheck {
            ended: Some(110),
            cwd: task.cwd.clone(),
            turn: Some("turn".into()),
            login_matches: true,
            readable: true,
            quota_failure: true,
        };
        assert!(current(&plan, &task, &check, 111));
        assert!(!current(&plan, &task, &check, 110 + MAX_AGE + 1));
        check.ended = Some(90);
        assert!(!current(&plan, &task, &check, 111));
        check.ended = Some(110);
        check.quota_failure = false;
        assert!(!current(&plan, &task, &check, 111));
    }
}
