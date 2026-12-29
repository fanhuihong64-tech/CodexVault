//! Only a successful live read may start a window. A claim precedes process
//! creation and survives crashes and clock drift, including a missing reset.
use crate::{
    capabilities, codex_home, continuation, credential, isolated::Scratch, model::StoredAccount,
    service::AppState, util,
};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};

const WINDOW: i64 = 18_000_000;
const UNKNOWN: &str = "未确认完成，本周期不再发送";

fn unused(a: &StoredAccount, now: i64) -> Result<i64, &'static str> {
    if a.auth_mode != "oauth" || a.status != "ok" {
        return Err("等待有效的 OAuth 登录");
    }
    let q = a.quota.as_ref().ok_or("等待同步")?;
    if a.last_synced_at.as_ref() != Some(&q.fetched_at)
        || !util::parse_iso_ms(Some(&q.fetched_at))
            .is_some_and(|t| (0..=30_000).contains(&(now - t)))
    {
        return Err("等待最新额度");
    }
    let w = q
        .primary
        .as_ref()
        .filter(|w| w.window_seconds == Some(18000.0))
        .ok_or("未发现 5 小时窗口")?;
    if q.limit_reached
        || w.limit_reached == Some(true)
        || q.secondary
            .as_ref()
            .is_some_and(|w| w.remaining_percent <= 0.0 || w.limit_reached == Some(true))
    {
        return Err("可用额度不足");
    }
    let reset = util::parse_iso_ms(w.resets_at.as_deref()).unwrap_or(0);
    // A rounded 0% midway through a window is still an active window.
    if w.used_percent != 0.0
        || w.remaining_percent != 100.0
        || (reset > now && (reset - now - WINDOW).abs() > 60_000)
    {
        return Err("窗口已在计时");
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

fn candidate(state: &AppState, id: &str) -> Result<(String, i64), &'static str> {
    let store = state.store.lock().unwrap();
    if !store.settings.start_five_hour || store.active_account_id.as_deref() != Some(id) {
        return Err("账户或设置已变化");
    }
    if store.resume_point.as_ref().is_some_and(|p| {
        matches!(
            p.status.as_str(),
            "queued" | "executing" | "uncertain" | "held" | "interrupted"
        )
    }) {
        return Err("等待续接任务处理");
    }
    let a = store.get_account(id).ok_or("账户不存在")?;
    let reset = unused(&a, util::now_ms())?;
    let mismatch = "请先同步本机登录";
    let account = a
        .account_id
        .as_deref()
        .filter(|v| !v.is_empty())
        .ok_or(mismatch)?;
    let owner = a
        .user_id
        .as_ref()
        .or(a.email.as_ref())
        .filter(|s| !s.is_empty())
        .ok_or(mismatch)?;
    let raw = fs::read_to_string(codex_home::resolve_shared_auth_path()).map_err(|_| mismatch)?;
    let parsed = credential::parse_auth_json(&raw).map_err(|_| mismatch)?;
    let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
    let token = parsed.payload.access_token.as_deref().ok_or(mismatch)?;
    if !crate::login::matches_identity(&a, &meta)
        || store
            .decrypt_secret(&a)
            .map_err(|_| mismatch)?
            .access_token
            .as_deref()
            != Some(token)
        || !crate::jwt::token_expiry_ms(Some(token)).is_some_and(|at| at > util::now_ms() + 120_000)
    {
        return Err(mismatch);
    }
    Ok((
        format!("{:x}", Sha256::digest(format!("{account}\0{owner}"))),
        reset,
    ))
}

pub(super) async fn after_sync(app: &tauri::AppHandle, state: &AppState, id: &str) -> &'static str {
    let (owner, reset) = match candidate(state, id) {
        Ok(c) => c,
        Err(reason) => return reason,
    };
    if continuation::busy() {
        return "任务运行中，稍后检查";
    }
    let Some(core) = capabilities::installed_core() else {
        return "找不到 Codex";
    };
    let Ok(dir) = Scratch::create(&state.data_dir) else {
        return "无法隔离工作目录";
    };
    let now = util::now_ms();
    {
        let blocked = "无法记录尝试，已暂停";
        let Ok(db) = journal(&state.data_dir) else {
            return blocked;
        };
        match claim(&db, &owner, now, reset) {
            Ok(true) => {}
            Ok(false) => {
                return if db
                    .query_row(
                        "SELECT completed FROM window_starts WHERE owner=?1",
                        [&owner],
                        |row| row.get::<_, bool>(0),
                    )
                    .unwrap_or(false)
                {
                    "本周期已发送"
                } else {
                    UNKNOWN
                }
            }
            Err(_) => return blocked,
        }
    }
    if candidate(state, id).ok() != Some((owner.clone(), reset)) || continuation::busy() {
        return UNKNOWN;
    }
    let mut cmd = dir.command(&core);
    cmd.env("CODEX_HOME", codex_home::resolve_shared_codex_home())
        .args([
            "exec",
            "--ignore-user-config",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--web-search",
            "disabled",
            "只回复 OK。不要调用工具、读写文件或执行任何命令。",
        ]);
    let Ok(mut child) = cmd.spawn() else {
        return UNKNOWN;
    };
    state.maintenance.monitor.lock().unwrap().window_status =
        Some((id.into(), "正在发送一次短请求".into()));
    super::monitor::emit_monitor(app, state, true);
    match tokio::time::timeout(Duration::from_secs(60), child.wait()).await {
        Ok(Ok(status)) if status.success() => {
            if let Ok(db) = journal(&state.data_dir) {
                let _ = db.execute(
                    "UPDATE window_starts SET completed=1 WHERE owner=?1 AND attempted=?2",
                    params![owner, now],
                );
            }
            let _ =
                crate::refresh::refresh_locked(state, id, crate::refresh::Mode::Background).await;
            "短请求已完成，计时以服务端为准"
        }
        _ => {
            let _ = child.kill().await;
            UNKNOWN
        }
    }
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
