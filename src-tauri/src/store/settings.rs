use super::VaultStore;
use crate::model::Settings;
use serde_json::Value;

impl VaultStore {
    // Loading tolerates individual invalid settings; a live patch must pass in full.
    fn apply_setting(settings: &mut Settings, key: &str, value: &Value) -> Result<(), String> {
        let boolean = |err: &str| value.as_bool().ok_or_else(|| err.to_owned());
        let number = || value.as_f64().filter(|n| n.is_finite());
        match key {
            "refreshIntervalMin" => {
                settings.refresh_interval_min = number()
                    .filter(|n| [0.0, 1.0, 5.0, 15.0, 30.0].contains(n))
                    .ok_or("自动刷新间隔无效。")?
                    as u32;
            }
            "windowAccounts" => {
                settings.window_accounts =
                    serde_json::from_value(value.clone()).map_err(|_| "账户列表无效。")?
            }
            "startFiveHour" => settings.start_five_hour = boolean("自动启动窗口设置无效。")?,
            "launchAtLogin" => settings.launch_at_login = boolean("开机启动设置无效。")?,
            "closeToTray" => settings.close_to_tray = boolean("托盘设置无效。")?,
            "lowQuotaNotify" => settings.low_quota_notify = boolean("额度提醒设置无效。")?,
            "reopenThreadAfterSwitch" => {
                settings.reopen_thread_after_switch = boolean("会话恢复设置无效。")?
            }
            "autoSwitchOnLowQuota" => {
                settings.auto_switch_on_low_quota = boolean("自动切换设置无效。")?
            }
            "autoRenewTokens" => settings.auto_renew_tokens = boolean("自动刷新令牌设置无效。")?,
            "autoCheckSubscription" => {
                settings.auto_check_subscription = boolean("自动检查订阅设置无效。")?
            }
            "autoRepairCodexNetwork" => {
                settings.auto_repair_codex_network = boolean("自动修复连接设置无效。")?
            }
            "autoRestartProxy" => settings.auto_restart_proxy = boolean("自动重启代理设置无效。")?,
            "codexGlobalProxyEnv" => {
                settings.codex_global_proxy_env = boolean("全局代理环境设置无效。")?
            }
            "lowQuotaThreshold" => {
                settings.low_quota_threshold =
                    number().ok_or("低额度阈值无效。")?.round().clamp(5.0, 50.0);
            }
            "autoSwitchThreshold" => {
                settings.auto_switch_threshold = number()
                    .ok_or("自动切换阈值无效。")?
                    .round()
                    .clamp(5.0, 30.0);
            }
            "liveRefreshSecs" => {
                settings.live_refresh_secs = number()
                    .filter(|n| [0.0, 30.0, 60.0, 120.0, 300.0].contains(n))
                    .ok_or("实时监测间隔无效。")?
                    as u32;
            }
            "unattended" => {
                settings.unattended =
                    serde_json::from_value(value.clone()).map_err(|_| "无人值守配置无效。")?
            }
            "theme" => match value.as_str() {
                Some(theme @ ("system" | "light" | "dark" | "aurora")) => {
                    settings.theme = theme.to_owned()
                }
                _ => return Err("外观设置无效。".into()),
            },
            _ => {}
        }
        Ok(())
    }

    pub fn coerce_settings(input: &Value) -> Settings {
        let mut settings = Settings::default();
        if let Some(obj) = input.as_object() {
            for (key, value) in obj {
                let _ = Self::apply_setting(&mut settings, key, value);
            }
        }
        settings
    }

    pub fn update_settings(&mut self, patch: &Value) -> Result<(), String> {
        let mut next = self.settings.clone();
        for (key, value) in patch.as_object().ok_or("设置内容无效。")? {
            Self::apply_setting(&mut next, key, value)?;
        }
        if patch.get("windowAccounts").is_some() || patch.get("startFiveHour").is_some() {
            next.window_accounts.sort();
            next.window_accounts.dedup();
            if next.start_five_hour && next.window_accounts.is_empty() {
                return Err("请选择要自动启动的账户。".into());
            }
            if !next.window_accounts.iter().all(|id| {
                self.accounts
                    .iter()
                    .any(|a| a.id == *id && a.auth_mode == "oauth")
            }) {
                return Err("账户已移除或不支持 OAuth，请重新选择。".into());
            }
        }
        if let Some(plan) = next.unattended.as_mut() {
            if patch.get("unattended").is_some() {
                plan.since = crate::util::now_ms();
                plan.project = crate::continuation::project(&plan.project)?;
                plan.accounts.sort();
                plan.accounts.dedup();
                if plan.accounts.len() < 2
                    || !plan.accounts.iter().all(|id| {
                        self.accounts
                            .iter()
                            .any(|a| a.id == *id && a.auth_mode == "oauth")
                    })
                    || !self
                        .active_account_id
                        .as_ref()
                        .is_some_and(|id| plan.accounts.contains(id))
                {
                    return Err("请选择当前账户和至少一个可授权的备用账户。".into());
                }
                if !next.auto_switch_on_low_quota
                    || next.refresh_interval_min == 0 && next.live_refresh_secs == 0
                {
                    return Err("无人值守需要自动切换和自动刷新。".into());
                }
            } else if !next.auto_switch_on_low_quota
                || next.refresh_interval_min == 0 && next.live_refresh_secs == 0
            {
                next.unattended = None;
            }
        }
        let mut vault = self.pending()?;
        vault.settings = &next;
        self.persist(&vault)?;
        self.settings = next;
        Ok(())
    }
}
