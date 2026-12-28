use crate::model::{
    RuntimeDetection, StoredAccount, SwitchCheck, SwitchHistoryResult, SwitchProcessControl,
};

pub(super) fn summarize(
    latest: &StoredAccount,
    runtime: &RuntimeDetection,
    history: &SwitchHistoryResult,
    control: &SwitchProcessControl,
    backup: &str,
    target_quota: &str,
    task_title: &str,
) -> Vec<SwitchCheck> {
    vec![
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
                .unwrap_or_else(|| crate::service::display_name(latest)),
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
            status: if history.history_unchanged {
                "pass".into()
            } else {
                "warn".into()
            },
            detail: format!(
                "{} 个会话文件{}",
                history.summary.session_files + history.summary.archived_files,
                if history.history_unchanged {
                    " · 未改动"
                } else {
                    " · 有外部写入"
                }
            ),
        },
        SwitchCheck {
            id: "config".into(),
            label: "config.toml 未改动".into(),
            status: if history.summary.config_present {
                "pass".into()
            } else {
                "skip".into()
            },
            detail: "仅替换 auth.json".into(),
        },
        SwitchCheck {
            id: "quota".into(),
            label: "额度检测".into(),
            status: match target_quota {
                "ok" => "pass".into(),
                "unknown" => "skip".into(),
                _ => "warn".into(),
            },
            detail: match target_quota {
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
            status: if control.was_running {
                if control.relaunched && runtime.codex_process_running {
                    "pass".into()
                } else {
                    "warn".into()
                }
            } else if runtime.codex_process_running {
                "warn".into()
            } else {
                "pass".into()
            },
            detail: if control.was_running {
                if control.relaunched && runtime.codex_process_running {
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
    ]
}
