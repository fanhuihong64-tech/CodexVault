use crate::model::CodexReconnectSummary;
use crate::model::FusionBucket;
use crate::model::FusionBurn;
use crate::model::FusionInsight;
use crate::model::FusionTotals;
use crate::model::Settings;
use crate::model::StoredAccount;
use crate::service;
use crate::store::account_needs_relogin;
use crate::util;

fn format_minutes(minutes: f64) -> String {
    if minutes <= 0.0 {
        return "即将耗尽".into();
    }
    if minutes < 60.0 {
        return format!("{} 分钟", minutes.round() as i64);
    }
    format!(
        "{} 小时 {} 分",
        (minutes / 60.0).floor() as i64,
        (minutes % 60.0).round() as i64
    )
}

pub(super) struct Context<'a> {
    pub settings: &'a Settings,
    pub accounts: &'a [StoredAccount],
    pub active_id: Option<&'a str>,
    pub totals: &'a FusionTotals,
    pub buckets: &'a [FusionBucket],
    pub burn: &'a FusionBurn,
    pub usage_count: u32,
    pub range_hours: u32,
    pub reconnect: &'a CodexReconnectSummary,
}

pub(super) fn compute_insights(ctx: Context<'_>) -> Vec<FusionInsight> {
    let Context {
        settings,
        accounts,
        active_id,
        totals,
        buckets,
        burn,
        usage_count,
        range_hours,
        reconnect,
    } = ctx;
    let mut out = Vec::new();
    let threshold = settings.low_quota_threshold;
    for account in accounts {
        if !account_needs_relogin(account) {
            continue;
        }
        let is_active = active_id == Some(account.id.as_str());
        out.push(FusionInsight {
            key: if is_active {
                "reauth-active".into()
            } else {
                format!("reauth:{}", account.id)
            },
            severity: if is_active {
                "danger".into()
            } else {
                "warn".into()
            },
            title: if is_active {
                "当前账户需要重新登录".into()
            } else {
                "账户需要重新登录".into()
            },
            detail: format!(
                "{} 的登录已失效，请在 Codex 中重新登录后使用「同步本机登录」。",
                service::display_name(account)
            ),
        });
    }
    if let Some(active) = active_id.and_then(|id| accounts.iter().find(|a| a.id == id)) {
        if !account_needs_relogin(active) {
            if let Some(lowest) = active.quota.as_ref().and_then(util::lowest_remaining) {
                if lowest <= threshold {
                    out.push(FusionInsight {
                        key: "low-quota".into(),
                        severity: "warn".into(),
                        title: "当前账户额度偏低".into(),
                        detail: format!(
                            "{} 最低剩余 {:.0}%，低于提醒阈值 {:.0}%。",
                            service::display_name(active),
                            lowest,
                            threshold
                        ),
                    });
                }
            }
        }
    }
    if usage_count > 0 && range_hours >= 6 {
        let last_bucket = buckets.last().map(|bucket| bucket.total).unwrap_or(0);
        let average = totals.tokens as f64 / range_hours as f64;
        if average > 0.0 && last_bucket as f64 > average * 3.0 && last_bucket > 50_000 {
            out.push(FusionInsight {
                key: "burn-spike".into(),
                severity: "warn".into(),
                title: "Token 消耗激增".into(),
                detail: format!(
                    "最近时段消耗 {} tokens，是区间均值 {:.0} 的 {:.1} 倍。",
                    format_tokens(last_bucket),
                    average,
                    last_bucket as f64 / average
                ),
            });
        }
    }
    if totals.input > 0 && totals.cache_hit_rate >= 0.5 {
        let recent: Vec<&FusionBucket> = buckets
            .iter()
            .rev()
            .take(4)
            .filter(|bucket| bucket.input > 0)
            .collect();
        if recent.len() >= 2 {
            let recent_input: u64 = recent.iter().map(|bucket| bucket.input).sum();
            let recent_cached: u64 = recent.iter().map(|bucket| bucket.cached).sum();
            if recent_input > 0 {
                let recent_rate = recent_cached as f64 / recent_input as f64;
                if recent_rate < 0.35 {
                    out.push(FusionInsight {
                        key: "cache-drop".into(),
                        severity: "info".into(),
                        title: "缓存命中率下降".into(),
                        detail: format!(
                            "最近 {} 个时段缓存命中 {:.0}%，低于区间整体 {:.0}%。",
                            recent.len(),
                            recent_rate * 100.0,
                            totals.cache_hit_rate * 100.0
                        ),
                    });
                }
            }
        }
    }
    if reconnect.active && reconnect.count > 0 {
        out.push(FusionInsight {
            key: "reconnect".into(),
            severity: "warn".into(),
            title: "Codex 重连未恢复".into(),
            detail: reconnect
                .last_message
                .clone()
                .unwrap_or_else(|| format!("已记录 {} 次重连。", reconnect.count)),
        });
    }
    if let Some(minutes) = burn.minutes_to_exhaustion {
        if minutes <= 60.0 {
            out.push(FusionInsight {
                key: "exhaustion".into(),
                severity: "warn".into(),
                title: "预计 1 小时内额度耗尽".into(),
                detail: format!(
                    "按当前速度约 {} 后耗尽，可考虑提前切换账户。",
                    format_minutes(minutes)
                ),
            });
        }
    }
    if usage_count == 0 {
        out.push(FusionInsight {
            key: "no-usage".into(),
            severity: "info".into(),
            title: "暂无用量数据".into(),
            detail: "当前时间范围内没有解析到 Codex 会话用量。".into(),
        });
    }
    out
}

fn format_tokens(value: u64) -> String {
    if value >= 1_000_000 {
        format!("{:.1}M", value as f64 / 1_000_000.0)
    } else if value >= 1_000 {
        format!("{:.0}K", value as f64 / 1_000.0)
    } else {
        value.to_string()
    }
}
