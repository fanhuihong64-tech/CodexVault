//! Durable ownership of an interrupted thread. A claim survives replacing the vault
//! or crashing between sending turn/start and receiving its acknowledgement.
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
) -> Option<()> {
    let now = util::now_ms();
    let created = util::parse_iso_ms(Some(&p.created_at))?;
    if !(0..=MAX_AGE).contains(&(now - created)) || super::busy() || !authorized(state, p, "queued")
    {
        return None;
    }
    if !super::context::unchanged(&p.task, p.context_seal.as_ref()?) {
        return None;
    }
    let runtime = service::get_snapshot_inner(state).runtime?;
    if !runtime.auth_matches_active || !runtime.token_usable {
        return None;
    }
    {
        let mut store = state.store.lock().unwrap();
        let plan = store.settings.unattended.as_ref()?;
        if plan.since > created
            || !store.settings.auto_switch_on_low_quota
            || !store
                .resume_point
                .as_ref()
                .is_some_and(|v| v.id == p.id && v.status == "queued")
        {
            return None;
        }
        claim(&state.data_dir, p).ok()?;
        let mut next = p.clone();
        next.status = "executing".into();
        store.set_resume_point(Some(next)).ok()?;
    }
    publish(app, state);
    Some(())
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
        let result = super::worker::run(&app, &state, &point).await;
        let reopen = {
            let mut store = state.store.lock().unwrap();
            let Some(mut next) = store.resume_point.clone().filter(|v| v.id == point.id) else {
                return;
            };
            next.status = match (next.status.as_str(), result) {
                ("executing", Some(true)) => "finished",
                ("executing", Some(false)) => "interrupted",
                ("executing", None) => "uncertain",
                _ => "held",
            }
            .into();
            next.interrupted_turn = None;
            if store.set_resume_point(Some(next)).is_err() {
                return;
            }
            store.settings.reopen_thread_after_switch && result == Some(true)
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
