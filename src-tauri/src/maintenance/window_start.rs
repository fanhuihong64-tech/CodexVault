//! Only a successful live read may start a window. A claim precedes process
//! creation and survives crashes and clock drift, including a missing reset.
use crate::{
    capabilities, continuation, credential, isolated::Scratch, model::StoredAccount,
    service::AppState, stdio::Channel, util,
};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};

const WINDOW: i64 = 18_000_000;
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Progress {
    Active,
    Stale,
    Preparing,
    Sending,
    Confirming,
    Submitted,
    Uncertain,
    Hold(&'static str),
}
impl Progress {
    pub(super) fn phase(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Stale => "stale",
            Self::Preparing => "preparing",
            Self::Sending => "sending",
            Self::Confirming => "confirming",
            Self::Submitted => "submitted",
            Self::Uncertain => "uncertain",
            Self::Hold(_) => "hold",
        }
    }
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Active => "窗口计时中",
            Self::Stale => "等待最新额度",
            Self::Preparing => "准备只读会话",
            Self::Sending => "正在发送短请求",
            Self::Confirming => "已完成，待核实额度",
            Self::Submitted => "本周期已发送",
            Self::Uncertain => "结果不明，不补发",
            Self::Hold(reason) => reason,
        }
    }
    fn recheck(self) -> bool {
        matches!(self, Self::Stale | Self::Confirming)
    }
}

fn unused(a: &StoredAccount, now: i64) -> Result<i64, Progress> {
    if a.auth_mode != "oauth" || a.status != "ok" {
        return Err(Progress::Hold("等待有效的 OAuth 登录"));
    }
    let q = a.quota.as_ref().ok_or(Progress::Hold("等待同步"))?;
    if a.last_synced_at.as_ref() != Some(&q.fetched_at)
        || !util::parse_iso_ms(Some(&q.fetched_at))
            .is_some_and(|t| (0..=30_000).contains(&(now - t)))
    {
        return Err(Progress::Stale);
    }
    let w = q
        .primary
        .as_ref()
        .filter(|w| w.window_seconds == Some(18000.0))
        .ok_or(Progress::Hold("未发现 5 小时窗口"))?;
    if q.limit_reached
        || w.limit_reached == Some(true)
        || q.secondary
            .as_ref()
            .is_some_and(|w| w.remaining_percent <= 0.0 || w.limit_reached == Some(true))
    {
        return Err(Progress::Hold("可用额度不足"));
    }
    let reset = util::parse_iso_ms(w.resets_at.as_deref()).unwrap_or(0);
    let now = now + crate::quota_clock::offset();
    if reset != 0 && reset <= now {
        return Err(Progress::Hold("等待新周期数据"));
    }
    // A rounded 0% midway through a window is still an active window.
    if w.used_percent != 0.0
        || w.remaining_percent != 100.0
        || (reset > now && (reset - now - WINDOW).abs() > 60_000)
    {
        return Err(Progress::Active);
    }
    Ok(reset)
}

fn journal(dir: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(dir.join("handoffs.sqlite"))?;
    db.execute_batch(
        "PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS window_starts (
        owner TEXT PRIMARY KEY, attempted INTEGER NOT NULL, reset INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;",
    )?;
    Ok(db)
}
fn claim(db: &Connection, owner: &str, now: i64, reset: i64) -> rusqlite::Result<bool> {
    db.execute(
        "INSERT INTO window_starts(owner,attempted,reset) VALUES (?1,?2,?3)
        ON CONFLICT(owner) DO UPDATE SET attempted=?2,reset=?3,completed=0
        WHERE attempted<=?4 AND (reset=0 OR reset<>?3 OR reset<=attempted)",
        params![owner, now, reset, now - WINDOW],
    )
    .map(|n| n == 1)
}

mod session;
use session::{prepare, send_once};
use std::process::Stdio;
use tauri::{AppHandle, Manager};

struct Candidate {
    token: String,
    account: String,
    owner: String,
    reset: i64,
}

fn candidate(state: &AppState, id: &str) -> Result<Candidate, Progress> {
    let store = state.store.lock().unwrap();
    if !store.settings.watches(id) {
        return Err(Progress::Hold("未授权此账户"));
    }
    let a = store.get_account(id).ok_or(Progress::Hold("账户不存在"))?;
    let reset = unused(&a, util::now_ms())?;
    let active = store.active_account_id.as_deref() == Some(id);
    if store.resume_point.as_ref().is_some_and(|p| {
        p.to_account_id == id
            && matches!(
                p.status.as_str(),
                "queued" | "executing" | "uncertain" | "held" | "interrupted"
            )
    }) {
        return Err(Progress::Hold("等待续接任务处理"));
    }
    let mismatch = Progress::Hold("请重新同步账户身份");
    let secret = store.decrypt_secret(&a).map_err(|_| mismatch)?;
    drop(store);
    let account = a
        .account_id
        .as_ref()
        .filter(|x| !x.is_empty())
        .ok_or(mismatch)?;
    let owner = a
        .user_id
        .as_ref()
        .or(a.email.as_ref())
        .filter(|v| !v.is_empty())
        .ok_or(mismatch)?;
    let token = secret.access_token.ok_or(mismatch)?;
    let identity = credential::describe_payload(
        &crate::model::SecretPayload {
            access_token: Some(token.clone()),
            ..Default::default()
        },
        "oauth",
    );
    if !crate::login::matches_identity(&a, &identity)
        || !crate::jwt::token_expiry_ms(Some(&token))
            .is_some_and(|at| at > crate::quota_clock::now_ms() + 120_000)
    {
        return Err(mismatch);
    }
    if active && continuation::busy() {
        return Err(Progress::Hold("当前任务运行中，稍后检查"));
    }
    Ok(Candidate {
        token,
        account: account.clone(),
        owner: format!("{:x}", Sha256::digest(format!("{account}\0{owner}"))),
        reset,
    })
}

// Run at most one isolated server. Never hold the switch gate while waiting for a model.
pub(super) fn enqueue(app: &AppHandle, state: &AppState, id: &str, ok: bool) {
    let eligible = if ok {
        state
            .store
            .lock()
            .unwrap()
            .get_account(id)
            .ok_or(Progress::Hold("账户已移除"))
            .and_then(|a| unused(&a, util::now_ms()))
    } else {
        Err(Progress::Hold("同步失败，等待下次检查"))
    };
    let mut mon = state.maintenance.monitor.lock().unwrap();
    if let Err(reason) = eligible {
        mon.window_status.insert(id.into(), reason);
        return;
    }
    if mon.window_queue.iter().any(|x| x == id) || mon.window_running.as_deref() == Some(id) {
        return;
    }
    mon.window_status.insert(id.into(), Progress::Preparing);
    if mon.window_running.is_some() {
        mon.window_queue.push_back(id.into());
        return;
    }
    mon.window_running = Some(id.into());
    let app = app.clone();
    let mut id = id.to_owned();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        loop {
            let result = after_sync(&app, &state, &id).await;
            let next = {
                let mut mon = state.maintenance.monitor.lock().unwrap();
                if result.recheck() {
                    mon.window_recheck.insert(id.clone());
                }
                mon.window_status.insert(id, result);
                let next = mon.window_queue.pop_front();
                mon.window_running = next.clone();
                next
            };
            state.maintenance.wake.notify_one();
            super::monitor::emit_monitor(&app, &state, true);
            let Some(value) = next else {
                break;
            };
            id = value;
        }
    });
}

fn previous(dir: &Path, c: &Candidate) -> rusqlite::Result<Option<bool>> {
    use rusqlite::OptionalExtension;
    journal(dir)?
        .query_row(
            "SELECT completed FROM window_starts WHERE owner=?1 AND
        (attempted>?2 OR (reset>attempted AND reset=?3))",
            params![c.owner, crate::quota_clock::now_ms() - WINDOW, c.reset],
            |r| r.get(0),
        )
        .optional()
}

async fn after_sync(app: &AppHandle, state: &AppState, id: &str) -> Progress {
    #[cfg(windows)]
    if crate::upgrade::requested() {
        return Progress::Hold("等待程序更新");
    }
    let c = match candidate(state, id) {
        Ok(c) => c,
        Err(reason) => return reason,
    };
    let blocked = Progress::Hold("无法记录尝试，已暂停");
    match previous(&state.data_dir, &c) {
        Ok(Some(true)) => return Progress::Submitted,
        Ok(Some(false)) => return Progress::Uncertain,
        Err(_) => return blocked,
        _ => {}
    }
    let Some(core) = capabilities::installed_core() else {
        return Progress::Hold("找不到 Codex");
    };
    let Ok(dir) = Scratch::create(&state.data_dir) else {
        return Progress::Hold("无法创建隔离目录");
    };
    let work = dir.0.join("work");
    if fs::create_dir(&work).is_err()
        || fs::write(
            dir.0.join("config.toml"),
            "cli_auth_credentials_store='ephemeral'\n[analytics]\nenabled=false\n",
        )
        .is_err()
    {
        return Progress::Hold("无法初始化隔离目录");
    }
    let Ok(mut child) = dir
        .command(&core)
        .current_dir(&work)
        .env("CODEX_HOME", &dir.0)
        .args(["app-server", "--listen", "stdio://"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
    else {
        return Progress::Hold("无法启动隔离进程");
    };
    let result = async {
        let Some(mut ch) = Channel::attach(&mut child) else {
            return Progress::Hold("无法连接 Codex");
        };
        let Ok(Some(thread)) =
            tokio::time::timeout(Duration::from_secs(25), prepare(&mut ch, &c, &work)).await
        else {
            return Progress::Hold("无法建立只读会话，未发送");
        };
        let now = crate::quota_clock::now_ms();
        {
            let Ok(_lease) = state.maintenance.operation() else {
                return Progress::Hold("正在切换账户，稍后检查");
            };
            match candidate(state, id) {
                Err(reason) => return reason,
                Ok(fresh)
                    if fresh.token != c.token
                        || fresh.owner != c.owner
                        || fresh.reset != c.reset =>
                {
                    return Progress::Hold("账户已变化，稍后检查")
                }
                _ => {}
            }
            match journal(&state.data_dir).and_then(|db| claim(&db, &c.owner, now, c.reset)) {
                Ok(true) => {}
                Ok(false) => return Progress::Hold("已记录，本周期不再发送"),
                Err(_) => return blocked,
            }
        }
        state
            .maintenance
            .monitor
            .lock()
            .unwrap()
            .window_status
            .insert(id.into(), Progress::Sending);
        super::monitor::emit_monitor(app, state, true);
        if matches!(
            tokio::time::timeout(Duration::from_secs(60), send_once(&mut ch, &thread)).await,
            Ok(Some(true))
        ) {
            if let Ok(db) = journal(&state.data_dir) {
                let _ = db.execute(
                    "UPDATE window_starts SET completed=1 WHERE owner=?1 AND attempted=?2",
                    params![c.owner, now],
                );
            }
            Progress::Confirming
        } else {
            Progress::Uncertain
        }
    }
    .await;
    if tokio::time::timeout(Duration::from_secs(2), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{QuotaSnapshot, QuotaWindow};
    #[test]
    fn fresh_empty_five_hour_only() {
        let now = util::now_ms();
        let mut a = StoredAccount {
            status: "ok".into(),
            auth_mode: "oauth".into(),
            last_synced_at: Some(util::date_from_ms(now)),
            quota: Some(QuotaSnapshot {
                fetched_at: util::date_from_ms(now),
                primary: Some(QuotaWindow {
                    remaining_percent: 100.,
                    window_seconds: Some(18000.),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(unused(&a, now), Ok(0));
        let w = a.quota.as_mut().unwrap().primary.as_mut().unwrap();
        w.used_percent = 0.01;
        assert_eq!(unused(&a, now), Err(Progress::Active));
        let w = a.quota.as_mut().unwrap().primary.as_mut().unwrap();
        w.used_percent = 0.0;
        w.resets_at = Some(util::date_from_ms(now - 1));
        assert!(matches!(unused(&a, now), Err(Progress::Hold(_))));
        assert!(unused(&a, now + 31_000).is_err());
        a.quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .resets_at = Some(util::date_from_ms(now + WINDOW));
        assert!(unused(&a, now).is_ok());
        a.quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .resets_at = Some(util::date_from_ms(now + 900_000));
        assert!(unused(&a, now).is_err());
        a.quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .resets_at = None;
        a.quota.as_mut().unwrap().secondary = Some(QuotaWindow::default());
        assert!(unused(&a, now).is_err());
        a.quota.as_mut().unwrap().secondary = None;
        a.quota
            .as_mut()
            .unwrap()
            .primary
            .as_mut()
            .unwrap()
            .window_seconds = Some(604800.);
        assert!(unused(&a, now).is_err());
    }
    #[test]
    fn only_read_only_checks_can_be_requeued() {
        assert!(Progress::Stale.recheck() && Progress::Confirming.recheck());
        for phase in [
            Progress::Uncertain,
            Progress::Submitted,
            Progress::Sending,
            Progress::Hold("等待最新额度"),
        ] {
            assert!(!phase.recheck());
        }
    }
    #[test]
    fn once_across_restart_skew_and_missing_deadline() {
        let dir = Scratch::create(&std::env::temp_dir()).unwrap();
        let try_at = |id, t, r| claim(&journal(&dir.0).unwrap(), id, t, r).unwrap();
        assert!(try_at("a", 0, WINDOW));
        assert!(!try_at("a", 100, WINDOW + 100));
        assert!(!try_at("a", WINDOW, WINDOW));
        assert!(try_at("b", 100, 0));
        assert!(!try_at("b", 99, 0));
        assert!(!try_at("b", WINDOW, 0));
        assert!(try_at("a", WINDOW + 1, 2 * WINDOW));
        assert!(try_at("b", WINDOW + 101, 0));
    }
}
