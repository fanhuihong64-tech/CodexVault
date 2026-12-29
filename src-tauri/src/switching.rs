//! Account switching: preflight validation, encrypted capture of the current
//! login, atomic `auth.json` replacement, history integrity checks and the
//! relaunch of a running Codex with the new credentials.

// `current` tracks the stage that failed; assignments before each stage are only
// read on error paths, which the lint does not model.
#![allow(unused_assignments)]

use crate::codex_home;
mod auth;
mod checks;
use crate::maintenance::{EVENT_SNAPSHOT, EVENT_SWITCH_PROGRESS};
use crate::model::*;
use crate::netutil;
use crate::process;
use crate::service::{self, AppState};
use crate::store::account_needs_relogin;
use crate::util;
use auth::{capture_login, matches_login, read_login, rollback_auth};
use serde_json::Value;
use std::fs;
use tauri::{AppHandle, Emitter, Manager};

fn stage_template() -> Vec<SwitchStage> {
    [
        ("prepare", "准备目标账户"),
        ("capture", "保护当前登录"),
        ("checkpoint", "记录任务断点"),
        ("close", "关闭 Codex"),
        ("write", "写入 auth.json"),
        ("verify", "校验登录"),
        ("relaunch", "重开 Codex"),
        ("resume", "生成续接指令"),
    ]
    .into_iter()
    .map(|(key, label)| SwitchStage {
        key: key.into(),
        label: label.into(),
        status: "pending".into(),
        detail: None,
    })
    .collect()
}

fn emit_stage(
    app: &AppHandle,
    stages: &mut [SwitchStage],
    context: &SwitchContext<'_>,
    key: &str,
    status: &str,
    detail: Option<String>,
) {
    if let Some(stage) = stages.iter_mut().find(|s| s.key == key) {
        stage.status = status.into();
        if detail.is_some() {
            stage.detail = detail;
        }
    }
    let stage_detail = stages
        .iter()
        .find(|s| s.key == key)
        .and_then(|s| s.detail.clone());
    let _ = app.emit(
        EVENT_SWITCH_PROGRESS,
        SwitchProgressEvent {
            account_id: context.account_id.into(),
            account_name: context.account_name.into(),
            from_account_id: context.from_id.map(str::to_string),
            from_account_name: context.from_name.map(str::to_string),
            reason: context.reason.into(),
            stage: key.into(),
            status: status.into(),
            detail: stage_detail,
            stages: stages.to_vec(),
        },
    );
}

struct SwitchContext<'a> {
    account_id: &'a str,
    account_name: &'a str,
    from_id: Option<&'a str>,
    from_name: Option<&'a str>,
    reason: &'a str,
}

pub async fn switch(
    app: &AppHandle,
    account_id: &str,
    checked_at: &str,
    from_id: Option<&str>,
    reason: &str,
) -> Result<SwitchResult, String> {
    let state = app.state::<AppState>();
    let _guard = if reason == "manual" {
        state.maintenance.wait_for_switch().await?
    } else {
        state.maintenance.begin_switch()?
    };
    if state
        .store
        .lock()
        .unwrap()
        .resume_point
        .as_ref()
        .is_some_and(|p| matches!(p.status.as_str(), "queued" | "executing"))
    {
        return Err("任务正在续接，暂时无法切换账户。".into());
    }
    let now = util::now_iso();
    let mut stages = stage_template();
    #[allow(unused_assignments)]
    let mut current = "prepare";

    // ---- validate the target against the snapshot the UI confirmed ----
    let (target, from_name) = {
        let store = state.store.lock().unwrap();
        let target = store
            .get_account(account_id)
            .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
        if target.auth_mode != "oauth" {
            return Err("API Key 凭证仅支持保存，不能切换为 Codex 登录账户。".into());
        }
        if account_needs_relogin(&target) {
            return Err(target
                .status_message
                .clone()
                .unwrap_or_else(|| "目标账户凭证已失效，请重新登录。".into()));
        }
        if !checked_at.is_empty() && target.last_synced_at.as_deref() != Some(checked_at) {
            return Err("目标账户状态已更新，请确认最新额度后重试。".into());
        }
        if let Some(expected_from) = from_id {
            if store.active_account_id.as_deref() != Some(expected_from) {
                return Err("当前账户已变化，请确认后重试。".into());
            }
        }
        let secret = store.decrypt_secret(&target)?;
        if secret
            .access_token
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            return Err("目标账户缺少访问令牌，请重新登录。".into());
        }
        if crate::jwt::token_expiry_ms(secret.access_token.as_deref())
            .is_some_and(|expiry| expiry <= util::now_ms())
        {
            return Err("目标账户访问令牌已过期，请先刷新额度后再切换。".into());
        }
        let from_name = from_id
            .and_then(|id| store.get_account(id))
            .map(|a| service::display_name(&a));
        (target, from_name)
    };
    let account_name = service::display_name(&target);
    let context = SwitchContext {
        account_id,
        account_name: &account_name,
        from_id,
        from_name: from_name.as_deref(),
        reason,
    };
    emit_stage(
        app,
        &mut stages,
        &context,
        "prepare",
        "done",
        Some(format!("凭证有效 · {}", target.token_hint)),
    );

    let result: Result<SwitchResult, String> = async {
        // ---- capture: keep the current local login encrypted before replacing it ----
        current = "capture";
        emit_stage(
            app,
            &mut stages,
            &context,
            "capture",
            "running",
            Some("读取当前 Codex 登录".into()),
        );
        // Local safety snapshot of the whole vault before any credential changes.
        let _ = crate::backup::write_local_snapshot(&state);
        let auth_path = codex_home::resolve_shared_auth_path();
        let current_raw = read_login(&auth_path)?;
        if reason != "manual" {
            let store = state.store.lock().unwrap();
            let source = from_id
                .and_then(|id| store.get_account(id))
                .ok_or("未找到原账户，已暂停自动切换。")?;
            if (reason == "auto-work") != store.settings.unattended.is_some()
                || !crate::maintenance::auto_eligible(
                    &source,
                    &target,
                    &store.settings,
                    util::now_ms(),
                )
                || !current_raw
                    .as_deref()
                    .is_some_and(|raw| matches_login(raw, &source))
            {
                return Err("本机登录、设置或额度已变化，已暂停自动切换。".into());
            }
        }
        let backup = if let Some(raw) = current_raw.as_deref() {
            capture_login(&state, raw, &target.id)?
        } else {
            "none"
        };
        emit_stage(
            app,
            &mut stages,
            &context,
            "capture",
            "done",
            Some(
                match backup {
                    "vault" => "当前账户凭证已存回保险库",
                    "encrypted-file" => "当前登录已加密备份",
                    _ => "此前没有本机登录",
                }
                .into(),
            ),
        );

        // ---- checkpoint: read-only snapshot of the latest local task ----
        current = "checkpoint";
        emit_stage(
            app,
            &mut stages,
            &context,
            "checkpoint",
            "running",
            Some("读取活动会话".into()),
        );
        let codex_home_dir = codex_home::resolve_shared_codex_home();
        let history_before = codex_home::inspect_history(&codex_home_dir);
        let task = codex_home::read_task_checkpoint(
            &codex_home_dir,
            history_before.summary.session_files,
            history_before.summary.archived_files,
        );
        let (interrupted_turn, context_seal) = if reason == "auto-work" {
            let (turn, seal) = crate::continuation::prepare(
                &state,
                &task,
                from_id.unwrap_or_default(),
                account_id,
            )
            .await?;
            (Some(turn), Some(seal))
        } else {
            (None, None)
        };
        let task_title = if task.title.trim().is_empty() {
            "继续上次 Codex 会话".to_string()
        } else {
            task.title.clone()
        };
        emit_stage(
            app,
            &mut stages,
            &context,
            "checkpoint",
            "done",
            Some(format!(
                "任务「{}」· {} 个会话文件",
                task_title,
                task.session_files + task.archived_files
            )),
        );

        // ---- close: stop Codex so the new login is picked up on relaunch ----
        current = "close";
        emit_stage(
            app,
            &mut stages,
            &context,
            "close",
            "running",
            Some("检查 Codex 进程".into()),
        );
        if reason != "manual" && crate::continuation::busy() {
            return Err("检测到任务进行中，已推迟自动切换。".into());
        }
        if read_login(&auth_path)? != current_raw {
            return Err("本机登录已更新，已取消切换。".into());
        }
        let detection = process::detect_codex_processes();
        let was_running = detection.running;
        let mut closed = 0u32;
        let mut preferred_path: Option<String> = None;
        if was_running {
            let result = process::close_codex_processes(&detection.processes);
            closed = result.closed;
            if result.failed > 0 || process::detect_codex_processes().running {
                return Err(format!(
                    "Codex 仍有 {} 个进程未能关闭，请手动退出后重试。",
                    result.failed.max(1)
                ));
            }
            preferred_path = result.paths.first().cloned();
            emit_stage(
                app,
                &mut stages,
                &context,
                "close",
                "done",
                Some(format!("已关闭 {closed} 个进程")),
            );
        } else {
            emit_stage(
                app,
                &mut stages,
                &context,
                "close",
                "skipped",
                Some("Codex 未运行".into()),
            );
        }

        // ---- write: atomically replace only auth.json ----
        current = "write";
        emit_stage(
            app,
            &mut stages,
            &context,
            "write",
            "running",
            Some("写入 auth.json".into()),
        );
        let (latest, latest_secret) = {
            let store = state.store.lock().unwrap();
            let latest = store
                .get_account(account_id)
                .ok_or_else(|| "账户不存在或已被移除。".to_string())?;
            let latest_secret = store.decrypt_secret(&latest)?;
            (latest, latest_secret)
        };
        if read_login(&auth_path)? != current_raw {
            return Err("本机登录已更新，保留最新凭证，请重试。".into());
        }
        let base_json: Option<Value> = current_raw
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let last_refresh = latest
            .last_refreshed_at
            .clone()
            .unwrap_or_else(|| now.clone());
        let content = codex_home::serialize_codex_auth(
            &latest_secret,
            latest.account_id.as_deref(),
            &last_refresh,
            base_json.as_ref(),
        );
        if let Err(err) = codex_home::atomic_write_codex_file(&auth_path, &content) {
            return Err(format!("写入 Codex auth.json 失败：{err}"));
        }
        emit_stage(
            app,
            &mut stages,
            &context,
            "write",
            "done",
            Some("已原子替换 auth.json".into()),
        );

        // ---- verify: read back the identity before committing the switch ----
        current = "verify";
        emit_stage(
            app,
            &mut stages,
            &context,
            "verify",
            "running",
            Some("回读并校验身份".into()),
        );
        let written_ok =
            fs::read_to_string(&auth_path).is_ok_and(|raw| matches_login(&raw, &latest));
        if !written_ok {
            return Err(rollback_auth(
                &auth_path,
                current_raw.as_deref(),
                &content,
                "切换校验失败",
            ));
        }

        // ---- commit: active account + resume point are persisted atomically ----
        let to_name = service::display_name(&latest);
        let prompt = codex_home::build_resume_prompt(
            &task_title,
            task.cwd.as_deref(),
            from_name.as_deref(),
            &to_name,
        );
        let mut resume = ResumePoint {
            hold_reason: None,
            interrupted_turn,
            context_seal,
            id: util::new_uuid(),
            created_at: now.clone(),
            status: if reason == "auto-work" {
                "queued"
            } else {
                "pending"
            }
            .into(),
            from_account_id: from_id.map(str::to_string),
            from_account_name: from_name.clone(),
            to_account_id: latest.id.clone(),
            to_account_name: to_name.clone(),
            task: task.clone(),
            prompt,
        };
        {
            let mut store = state.store.lock().unwrap();
            if let Err(err) = store.commit_switch(&latest.id, resume.clone()) {
                return Err(rollback_auth(
                    &auth_path,
                    current_raw.as_deref(),
                    &content,
                    &err,
                ));
            }
        }
        emit_stage(
            app,
            &mut stages,
            &context,
            "verify",
            "done",
            Some("身份匹配 · 已写入保险库".into()),
        );

        // ---- resume: persist the continuation point (already stored above) ----
        current = "resume";
        emit_stage(
            app,
            &mut stages,
            &context,
            "resume",
            "done",
            Some(format!("已保存任务断点「{task_title}」")),
        );

        // ---- relaunch: reopen Codex with the injected proxy environment ----
        current = "relaunch";
        let mut launch_error: Option<String> = None;
        let mut relaunched = false;
        let mut launched_path: Option<String> = None;
        if was_running {
            emit_stage(
                app,
                &mut stages,
                &context,
                "relaunch",
                "running",
                Some("重新打开 Codex".into()),
            );
            let proxy = netutil::detect_system_proxy();
            let (env, applied) = service::child_env_for_proxy(proxy.as_ref());
            let launch = process::launch_codex_app(
                preferred_path.as_deref(),
                if applied { Some(&env) } else { None },
            );
            if launch.launched {
                relaunched = true;
                launched_path = launch.path;
                emit_stage(
                    app,
                    &mut stages,
                    &context,
                    "relaunch",
                    "done",
                    Some("已重新打开 Codex".into()),
                );
                for _ in 0..16 {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    if process::detect_codex_processes().running {
                        break;
                    }
                }
            } else {
                launch_error = launch.error;
                emit_stage(
                    app,
                    &mut stages,
                    &context,
                    "relaunch",
                    "failed",
                    launch_error.clone(),
                );
            }
        } else {
            emit_stage(
                app,
                &mut stages,
                &context,
                "relaunch",
                "skipped",
                Some("Codex 未运行".into()),
            );
        }

        // ---- final snapshot and safety checks ----
        let mut snapshot = service::get_snapshot_inner(&state);
        let runtime = snapshot.runtime.clone().unwrap_or_default();
        let history_after = codex_home::inspect_history(&codex_home::resolve_shared_codex_home());
        let history_unchanged = codex_home::history_equals(&history_before, &history_after);
        let target_quota = service::active_quota_status(&latest);
        let mut warnings = Vec::new();
        let reopen = state
            .store
            .lock()
            .unwrap()
            .settings
            .reopen_thread_after_switch;
        if reopen && relaunched && reason != "auto-work" {
            if !runtime.auth_matches_active
                || !runtime.codex_process_running
                || !runtime.token_usable
            {
                warnings.push("未能核实 Codex 登录，已保留任务断点。".into());
            } else if let Err(e) = crate::continuation::verified_reopen(&mut resume, &latest).await
            {
                warnings.push(e);
            } else {
                let mut store = state.store.lock().unwrap();
                if let Err(e) = store.set_resume_point(Some(resume.clone())) {
                    warnings.push(e);
                    resume.interrupted_turn = None;
                }
                snapshot = service::snapshot_from_store(&store);
            }
        }
        if let Some(err) = &launch_error {
            warnings.push(format!("Codex 已关闭但未能自动重新打开：{err}"));
        }
        if !history_unchanged {
            warnings.push("检测到历史文件在切换期间发生变化。".into());
        }
        let history = SwitchHistoryResult {
            summary: history_after.summary.clone(),
            preserved_count: history_after.summary.session_files
                + history_after.summary.archived_files,
            history_unchanged,
        };
        let process_control = SwitchProcessControl {
            was_running,
            closed,
            close_failed: 0,
            relaunched,
            launched_path,
            launch_error,
        };
        let checks = checks::summarize(
            &latest,
            &runtime,
            &history,
            &process_control,
            backup,
            &target_quota,
            &task_title,
        );

        let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
        Ok(SwitchResult {
            snapshot,
            account_id: account_id.to_string(),
            switched_at: now,
            refresh_error: None,
            backup: backup.to_string(),
            history,
            stages: stages.clone(),
            checks,
            runtime,
            resume_point: Some(resume),
            reason: reason.to_string(),
            target_quota,
            process_control,
            warnings,
        })
    }
    .await;

    if let Err(err) = &result {
        emit_stage(
            app,
            &mut stages,
            &context,
            current,
            "failed",
            Some(err.clone()),
        );
    }
    result
}
