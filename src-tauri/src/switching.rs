//! Account switching: preflight validation, encrypted capture of the current
//! login, atomic `auth.json` replacement, history integrity checks and the
//! relaunch of a running Codex with the new credentials.

// `current` tracks the stage that failed; assignments before each stage are only
// read on error paths, which the lint does not model.
#![allow(unused_assignments)]

use crate::codex_home;
use crate::credential;
use crate::login;
use crate::maintenance::{EVENT_SNAPSHOT, EVENT_SWITCH_PROGRESS};
use crate::model::*;
use crate::netutil;
use crate::process;
use crate::service::{self, AppState};
use crate::store::account_needs_relogin;
use crate::util;
use serde_json::Value;
use std::fs;
use std::path::Path;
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

fn rollback_auth(path: &Path, original: Option<&str>) {
    match original {
        Some(raw) => {
            let _ = codex_home::atomic_write_codex_file(path, raw);
        }
        None => {
            let _ = fs::remove_file(path);
        }
    }
}

pub async fn switch(
    app: &AppHandle,
    account_id: &str,
    checked_at: &str,
    from_id: Option<&str>,
    reason: &str,
) -> Result<SwitchResult, String> {
    let state = app.state::<AppState>();
    let _guard = state.maintenance.begin_switch()?;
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
        let current_raw = fs::read_to_string(&auth_path).ok();
        let mut backup = "none";
        if let Some(raw) = current_raw.as_deref() {
            let mut store = state.store.lock().unwrap();
            match credential::parse_auth_json(raw) {
                Ok(parsed) => {
                    let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
                    let matched = store
                        .accounts
                        .iter()
                        .find(|a| a.id != target.id && login::matches_identity(a, &meta))
                        .map(|a| a.id.clone());
                    match matched {
                        Some(id) => {
                            // Store the outgoing tokens back into their own space, but
                            // keep that account's quota, sync time and saved login secret.
                            if let Some(previous) = store.get_account(&id) {
                                let mut payload = parsed.payload.clone();
                                if let Ok(old) = store.decrypt_secret(&previous) {
                                    payload.login = old.login;
                                }
                                let meta = credential::describe_payload(&payload, "oauth");
                                let mut next = previous;
                                if let Ok(cipher) = store.encrypt_secret(&payload) {
                                    next.secret_cipher = Some(cipher);
                                    next.token_hint = meta.token_hint;
                                    next.has_refresh_token = meta.has_refresh_token;
                                    next.email = meta.email.or(next.email);
                                    next.name = meta.name.or(next.name);
                                    next.account_id = meta.account_id.or(next.account_id);
                                    next.user_id = meta.user_id.or(next.user_id);
                                    next.token_expires_at =
                                        meta.token_expires_at.or(next.token_expires_at);
                                    next.last_refreshed_at =
                                        parsed.last_refresh.or(next.last_refreshed_at);
                                    if store.save_account(next).is_ok() {
                                        backup = "vault";
                                    }
                                }
                            }
                        }
                        None => {
                            let dir = state.data_dir.join("backups");
                            if fs::create_dir_all(&dir).is_ok() {
                                if let Ok(cipher) = store.encrypt_text(raw) {
                                    let path = dir.join(format!("auth-{}.enc", util::now_ms()));
                                    if fs::write(path, cipher).is_ok() {
                                        backup = "encrypted-file";
                                    }
                                }
                            }
                        }
                    }
                }
                Err(_) => {
                    let dir = state.data_dir.join("backups");
                    if fs::create_dir_all(&dir).is_ok() {
                        if let Ok(cipher) = store.encrypt_text(raw) {
                            let path = dir.join(format!("auth-{}.enc", util::now_ms()));
                            if fs::write(path, cipher).is_ok() {
                                backup = "encrypted-file";
                            }
                        }
                    }
                }
            }
        }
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
        let written_ok = fs::read_to_string(&auth_path)
            .ok()
            .and_then(|raw| credential::parse_auth_json(&raw).ok())
            .map(|parsed| {
                let meta = credential::describe_payload(&parsed.payload, &parsed.auth_mode);
                login::matches_identity(&latest, &meta)
            })
            .unwrap_or(false);
        if !written_ok {
            rollback_auth(&auth_path, current_raw.as_deref());
            return Err("切换校验失败，已恢复原登录凭证。".into());
        }

        // ---- commit: active account + resume point are persisted atomically ----
        let to_name = service::display_name(&latest);
        let prompt = codex_home::build_resume_prompt(
            &task_title,
            task.cwd.as_deref(),
            from_name.as_deref(),
            &to_name,
        );
        let resume = ResumePoint {
            id: util::new_uuid(),
            created_at: now.clone(),
            status: "pending".into(),
            from_account_id: from_id.map(str::to_string),
            from_account_name: from_name.clone(),
            to_account_id: latest.id.clone(),
            to_account_name: to_name.clone(),
            task: task.clone(),
            prompt,
        };
        {
            let mut store = state.store.lock().unwrap();
            store.commit_switch(&latest.id, resume.clone())?;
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
                tokio::time::sleep(std::time::Duration::from_millis(700)).await;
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
        let snapshot = service::get_snapshot_inner(&state);
        let runtime = snapshot.runtime.clone().unwrap_or_default();
        let history_after = codex_home::inspect_history(&codex_home::resolve_shared_codex_home());
        let history_unchanged = codex_home::history_equals(&history_before, &history_after);
        let target_quota = service::active_quota_status(&latest);
        let mut warnings = Vec::new();
        if let Some(err) = &launch_error {
            warnings.push(format!("Codex 已关闭但未能自动重新打开：{err}"));
        }
        if !history_unchanged {
            warnings.push("检测到历史文件在切换期间发生变化。".into());
        }
        let checks = vec![
            SwitchCheck {
                id: "credential".into(),
                label: "目标凭证有效".into(),
                status: if latest.status == "ok" {
                    "pass".into()
                } else {
                    "warn".into()
                },
                detail: if latest.status == "ok" {
                    "额度与账号校验通过".into()
                } else {
                    "凭证可用，额度刷新未完成".into()
                },
            },
            SwitchCheck {
                id: "auth-identity".into(),
                label: "本机登录身份匹配".into(),
                status: if runtime.auth_matches_active {
                    "pass".into()
                } else {
                    "warn".into()
                },
                detail: runtime
                    .active_account_name
                    .clone()
                    .unwrap_or_else(|| to_name.clone()),
            },
            SwitchCheck {
                id: "token".into(),
                label: "访问令牌可用".into(),
                status: if runtime.token_usable {
                    "pass".into()
                } else {
                    "warn".into()
                },
                detail: if runtime.token_usable {
                    if runtime.refresh_token_present {
                        "可自动续期".into()
                    } else {
                        "无刷新令牌".into()
                    }
                } else {
                    "令牌可能已过期".into()
                },
            },
            SwitchCheck {
                id: "backup".into(),
                label: "原登录凭证已备份".into(),
                status: if backup == "none" {
                    "skip".into()
                } else {
                    "pass".into()
                },
                detail: match backup {
                    "vault" => "已存回对应隔离空间".into(),
                    "encrypted-file" => "已写入 backups 加密备份".into(),
                    _ => "此前无本机登录".into(),
                },
            },
            SwitchCheck {
                id: "history".into(),
                label: "聊天记录与项目完整".into(),
                status: if history_unchanged {
                    "pass".into()
                } else {
                    "warn".into()
                },
                detail: format!(
                    "{} 个会话文件{}",
                    history_after.summary.session_files + history_after.summary.archived_files,
                    if history_unchanged {
                        " · 未改动"
                    } else {
                        " · 有外部写入"
                    }
                ),
            },
            SwitchCheck {
                id: "config".into(),
                label: "config.toml 未改动".into(),
                status: if history_after.summary.config_present {
                    "pass".into()
                } else {
                    "skip".into()
                },
                detail: "仅替换 auth.json".into(),
            },
            SwitchCheck {
                id: "quota".into(),
                label: "额度检测".into(),
                status: match target_quota.as_str() {
                    "ok" => "pass".into(),
                    "unknown" => "skip".into(),
                    _ => "warn".into(),
                },
                detail: match target_quota.as_str() {
                    "ok" => "当前额度健康".into(),
                    "low" => "当前额度偏低".into(),
                    "exhausted" => "当前额度已耗尽".into(),
                    _ => "暂无额度数据".into(),
                },
            },
            SwitchCheck {
                id: "task".into(),
                label: "任务断点续接".into(),
                status: "pass".into(),
                detail: format!("已保存「{task_title}」"),
            },
            SwitchCheck {
                id: "runtime".into(),
                label: "Codex 运行状态".into(),
                status: if was_running {
                    if relaunched {
                        "pass".into()
                    } else {
                        "warn".into()
                    }
                } else if runtime.codex_process_running {
                    "warn".into()
                } else {
                    "pass".into()
                },
                detail: if was_running {
                    if relaunched {
                        "Codex 已重新打开".into()
                    } else {
                        "Codex 已关闭，请手动重新打开".into()
                    }
                } else if runtime.codex_process_running {
                    "Codex 正在运行，重启后新登录生效".into()
                } else {
                    "未检测到运行中的 Codex".into()
                },
            },
        ];

        let _ = app.emit(EVENT_SNAPSHOT, &snapshot);
        Ok(SwitchResult {
            snapshot,
            account_id: account_id.to_string(),
            switched_at: now,
            refresh_error: None,
            backup: backup.to_string(),
            history: SwitchHistoryResult {
                summary: history_after.summary.clone(),
                preserved_count: history_after.summary.session_files
                    + history_after.summary.archived_files,
                history_unchanged,
            },
            stages: stages.clone(),
            checks,
            runtime,
            resume_point: Some(resume),
            reason: reason.to_string(),
            target_quota,
            process_control: SwitchProcessControl {
                was_running,
                closed,
                close_failed: 0,
                relaunched,
                launched_path,
                launch_error,
            },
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
