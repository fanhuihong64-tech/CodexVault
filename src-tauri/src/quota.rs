use crate::jwt::{is_paid_plan, normalize_plan};
use crate::model::*;
use crate::util::{parse_time_to_iso, pick_bool, pick_number, pick_string};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{Map, Value};

pub fn window_label(seconds: Option<f64>, kind: &str) -> String {
    let secs = match seconds {
        Some(s) if s > 0.0 => s,
        _ => {
            return match kind {
                "secondary" => "周期窗口".into(),
                "primary" => "主额度窗口".into(),
                _ => "额度窗口".into(),
            }
        }
    };
    if secs == 18000.0 {
        return "5 小时窗口".into();
    }
    if secs == 604800.0 {
        return "每周窗口".into();
    }
    if secs == 2592000.0 {
        return "每月窗口".into();
    }
    if secs == 86400.0 {
        return "每日窗口".into();
    }
    let s = secs.round() as i64;
    if s % 86400 == 0 {
        return format!("{} 天窗口", s / 86400);
    }
    if s % 3600 == 0 {
        return format!("{} 小时窗口", s / 3600);
    }
    if s % 60 == 0 {
        return format!("{} 分钟窗口", s / 60);
    }
    format!("{} 秒窗口", s)
}

fn clamp_percent(value: f64) -> f64 {
    (value.clamp(0.0, 100.0) * 10.0).round() / 10.0
}

fn get<'a>(obj: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    obj.get(key).filter(|v| !v.is_null())
}

fn get_any<'a>(obj: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    for k in keys {
        if let Some(v) = get(obj, k) {
            return Some(v);
        }
    }
    None
}

fn read_window(raw: Option<&Value>, kind: &str, at: Option<i64>) -> Option<QuotaWindow> {
    let obj = raw?.as_object()?;
    let used_raw = pick_number(get_any(obj, &["used_percent", "usedPercent", "used_percentage", "utilization"]))?;
    if !(0.0..=100.0).contains(&used_raw) {
        return None;
    }
    // Tiny usage must never become an empty window after display rounding.
    let used_percent = if used_raw < 0.05 { used_raw } else { clamp_percent(used_raw) };
    let remaining_percent = clamp_percent(100.0 - used_percent);
    let window_seconds = pick_number(get_any(obj, &[
        "limit_window_seconds", "window_seconds", "window_duration_seconds", "windowSeconds", "limitWindowSeconds",
    ])).or_else(|| pick_number(get_any(obj, &["window_minutes", "windowMinutes"])).map(|m| m * 60.0))
        .filter(|s| s.is_finite() && *s > 0.0);
    let absolute = get_any(obj, &["reset_at", "resets_at", "reset_time", "resetsAt", "resetAt"]);
    let relative = get_any(obj, &["reset_after_seconds", "resetAfterSeconds"]);
    let resets_at = parse_time_to_iso(absolute).or_else(|| {
        let seconds = pick_number(relative)?;
        if !(0.0..=31_536_000.0).contains(&seconds) { return None; }
        Some(crate::util::date_from_ms(at? + (seconds * 1000.0).round() as i64))
    });
    if resets_at.is_none() && (absolute.is_some() || relative.is_some()) {
        return None;
    }
    let limit_reached = pick_bool(get_any(obj, &["limit_reached", "limitReached"]));
    Some(QuotaWindow {
        kind: kind.to_string(),
        label: window_label(window_seconds, kind),
        used_percent,
        remaining_percent,
        window_seconds,
        resets_at,
        limit_reached,
    })
}

fn is_exhausted(w: Option<&QuotaWindow>) -> bool {
    match w {
        Some(w) => w.limit_reached == Some(true) || w.used_percent >= 100.0 || w.remaining_percent <= 0.0,
        None => false,
    }
}

pub fn normalize_usage_response(raw: &Value, fetched_at: &str) -> Result<QuotaSnapshot, String> {
    let obj = raw.as_object().ok_or_else(|| "额度响应不是有效的 JSON 对象".to_string())?;
    let has_rate_limit = obj.get("rate_limit").map(|v| !v.is_null()).unwrap_or(false)
        || obj.get("rate_limits").map(|v| !v.is_null()).unwrap_or(false);
    if let Some(err) = obj.get("error").filter(|v| !v.is_null()) {
        if !has_rate_limit {
            let message = if let Some(eo) = err.as_object() {
                pick_string(eo.get("message"))
            } else {
                pick_string(Some(err))
            };
            return Err(message.unwrap_or_else(|| "额度接口返回错误".into()));
        }
    }
    let known = ["plan_type", "rate_limit", "rate_limits", "credits", "code_review_rate_limit", "additional_rate_limits"]
        .iter()
        .any(|k| obj.contains_key(*k));
    if !known {
        return Err("额度响应格式无法识别".into());
    }
    let empty = Map::new();
    let rate: &Map<String, Value> = match get(obj, "rate_limit") {
        Some(Value::Object(m)) => m,
        _ => match get(obj, "rate_limits") {
            Some(Value::Object(m)) => m,
            _ => &empty,
        },
    };
    let at = crate::util::parse_iso_ms(Some(fetched_at)).map(|t| t + crate::quota_clock::offset());
    let parse_window = |raw: Option<&Value>, kind: &str| read_window(raw, kind, at);
    let first = get_any(rate, &["primary_window", "primaryWindow", "primary"]).or_else(|| get(obj, "primary_window"));
    let second = get_any(rate, &["secondary_window", "secondaryWindow", "secondary"]).or_else(|| get(obj, "secondary_window"));
    let primary = parse_window(first, "primary");
    let secondary = parse_window(second, "secondary");
    if (first.is_some() && primary.is_none()) || (second.is_some() && secondary.is_none()) {
        return Err("额度窗口数据异常，等待重新同步".into());
    }

    let code_review = obj.get("code_review_rate_limit").and_then(|rv| rv.as_object()).and_then(|r| {
        let windows: Vec<QuotaWindow> = [
            parse_window(get(r, "primary_window").or_else(|| get(r, "primary")), "code_review_primary"),
            parse_window(get(r, "secondary_window").or_else(|| get(r, "secondary")), "code_review_secondary"),
        ]
        .into_iter()
        .flatten()
        .collect();
        let limit_reached = pick_bool(get_any(r, &["limit_reached", "limitReached"]));
        if windows.is_empty() && limit_reached.is_none() {
            None
        } else {
            Some(CodeReviewQuota { windows, limit_reached })
        }
    });

    let mut additional: Vec<AdditionalLimit> = Vec::new();
    let extras: &[Value] = obj
        .get("additional_rate_limits")
        .and_then(|v| v.as_array())
        .or_else(|| obj.get("additional_limits").and_then(|v| v.as_array()))
        .map(|v| v.as_slice())
        .unwrap_or(&[]);
    for (index, entry) in extras.iter().enumerate() {
        let e = match entry.as_object() {
            Some(e) => e,
            None => continue,
        };
        let name = pick_string(get_any(e, &["name", "limit_name", "title", "metered_feature", "id"]))
            .unwrap_or_else(|| format!("附加额度 {}", index + 1));
        let id = pick_string(get_any(e, &["id", "metered_feature", "limit_name", "name"])).unwrap_or_else(|| format!("extra-{}", index));
        let rate_obj = e.get("rate_limit").and_then(|v| v.as_object()).unwrap_or(e);
        let windows: Vec<QuotaWindow> = [
            parse_window(get(rate_obj, "primary_window").or_else(|| get(rate_obj, "primary")), &format!("additional:{}:primary", id)),
            parse_window(
                get(rate_obj, "secondary_window").or_else(|| get(rate_obj, "secondary")),
                &format!("additional:{}:secondary", id),
            ),
        ]
        .into_iter()
        .flatten()
        .collect();
        let limit_reached = pick_bool(
            get(e, "limit_reached")
                .or_else(|| get(e, "limitReached"))
                .or_else(|| get(rate_obj, "limit_reached")),
        );
        if windows.is_empty() && limit_reached.is_none() {
            continue;
        }
        additional.push(AdditionalLimit {
            id,
            name,
            windows,
            limit_reached,
        });
    }

    let credits = obj.get("credits").and_then(|v| v.as_object()).and_then(|s| {
        let has_credits = pick_bool(get_any(s, &["has_credits", "hasCredits"])).unwrap_or(false);
        let unlimited = pick_bool(get(s, "unlimited")).unwrap_or(false);
        let balance = pick_number(get_any(s, &["balance", "available_balance", "remaining"]));
        if has_credits || unlimited || balance.is_some() {
            Some(CreditsInfo {
                has_credits,
                unlimited,
                balance,
            })
        } else {
            None
        }
    });

    let limit_reached = pick_bool(get_any(rate, &["limit_reached", "limitReached"]))
        .or_else(|| pick_bool(get_any(obj, &["limit_reached", "limitReached"])))
        == Some(true)
        || is_exhausted(primary.as_ref())
        || is_exhausted(secondary.as_ref())
        || code_review.as_ref().map(|c| c.limit_reached == Some(true) || c.windows.iter().any(|w| is_exhausted(Some(w)))).unwrap_or(false)
        || additional
            .iter()
            .any(|extra| extra.limit_reached == Some(true) || extra.windows.iter().any(|w| is_exhausted(Some(w))));

    let plan_raw = pick_string(get_any(obj, &["plan_type", "plan", "planType"]));
    let plan_type = normalize_plan(plan_raw.as_deref());
    Ok(QuotaSnapshot {
        plan_type,
        primary,
        secondary,
        code_review,
        additional,
        credits,
        limit_reached,
        fetched_at: fetched_at.to_string(),
    })
}

pub fn normalize_reset_credits(raw: &Value, fetched_at: &str) -> Result<ResetCreditsSnapshot, String> {
    let obj = raw.as_object().ok_or_else(|| "重置券响应格式无法识别".to_string())?;
    let list_val = get_any(obj, &["credits", "reset_credits", "items", "data"]);
    if let Some(v) = list_val {
        if !v.is_array() {
            return Err("重置券响应格式无法识别".into());
        }
    }
    let mut credits: Vec<ResetCredit> = Vec::new();
    if let Some(arr) = list_val.and_then(|v| v.as_array()) {
        for item in arr {
            let it = match item.as_object() {
                Some(o) => o,
                None => continue,
            };
            let id = pick_string(get_any(it, &["id", "credit_id"])).unwrap_or_else(|| format!("credit-{}", credits.len()));
            let status = pick_string(get(it, "status")).unwrap_or_else(|| "unknown".into()).to_lowercase();
            let mut credit = ResetCredit {
                id,
                status,
                ..Default::default()
            };
            credit.title = pick_string(get_any(it, &["title", "name"]));
            credit.description = pick_string(get(it, "description"));
            credit.reset_type = pick_string(get_any(it, &["reset_type", "resetType"]));
            credit.granted_at = parse_time_to_iso(get_any(it, &["granted_at", "grantedAt"]));
            credit.expires_at = parse_time_to_iso(get_any(it, &["expires_at", "expiresAt"]));
            credits.push(credit);
        }
    }
    let available_raw = pick_number(get_any(obj, &["available_count", "availableCount"]));
    if available_raw.is_none() && list_val.is_none() {
        return Err("重置券响应缺少可用数量".into());
    }
    let available_count = available_raw
        .map(|n| n.round().max(0.0) as u32)
        .unwrap_or_else(|| credits.iter().filter(|c| c.status == "available").count() as u32);
    Ok(ResetCreditsSnapshot {
        available_count,
        credits,
        fetched_at: fetched_at.to_string(),
    })
}

pub fn subscription_from_claims(
    plan_type: Option<&str>,
    start_at: Option<&str>,
    active_until: Option<&str>,
    checked_at: &str,
) -> Option<SubscriptionSnapshot> {
    if active_until.is_none() && start_at.is_none() {
        return None;
    }
    let normalized_plan = normalize_plan(plan_type);
    let start = crate::util::parse_time_str(start_at);
    let until = crate::util::parse_time_str(active_until);
    if start.is_none() && until.is_none() {
        return None;
    }
    let now_ms = crate::util::parse_iso_ms(Some(checked_at)).unwrap_or(0);
    let is_future = until
        .as_deref()
        .and_then(|s| crate::util::parse_iso_ms(Some(s)))
        .map(|ms| ms > now_ms)
        .unwrap_or(false);
    Some(SubscriptionSnapshot {
        state: if is_future { "active".into() } else { "unknown".into() },
        plan_type: normalized_plan,
        active_start_at: start,
        expires_at: until,
        source: "id_token".into(),
        checked_at: checked_at.to_string(),
        ..Default::default()
    })
}

#[derive(Debug, Clone, Default)]
pub struct AccountCheckResult {
    pub subscription: Option<SubscriptionSnapshot>,
    pub plan_type: Option<String>,
}

struct WorkspaceEntry<'a> {
    key: Option<String>,
    node: &'a Map<String, Value>,
}

fn looks_like_workspace(v: &Map<String, Value>) -> bool {
    v.get("account").map(|x| x.is_object()).unwrap_or(false)
        || v.get("entitlement").map(|x| x.is_object()).unwrap_or(false)
        || v.get("last_active_subscription").map(|x| x.is_object()).unwrap_or(false)
        || v.get("entitlements").map(|x| x.is_array()).unwrap_or(false)
        || v.get("plan_type").map(|x| x.is_string()).unwrap_or(false)
}

fn collect_workspaces<'a>(raw: &'a Map<String, Value>) -> Vec<WorkspaceEntry<'a>> {
    let mut entries = Vec::new();
    fn visit<'a>(key: Option<String>, value: &'a Value, entries: &mut Vec<WorkspaceEntry<'a>>) {
        let obj = match value.as_object() {
            Some(o) => o,
            None => return,
        };
        if looks_like_workspace(obj) {
            entries.push(WorkspaceEntry { key: key.clone(), node: obj });
        }
        if let Some(Value::Object(accounts)) = obj.get("accounts") {
            for (k, v) in accounts {
                visit(Some(k.clone()), v, entries);
            }
        } else if let Some(Value::Array(accounts)) = obj.get("accounts") {
            for (i, v) in accounts.iter().enumerate() {
                visit(Some(i.to_string()), v, entries);
            }
        }
    }
    if let Some(Value::Object(accounts)) = raw.get("accounts") {
        for (k, v) in accounts {
            visit(Some(k.clone()), v, &mut entries);
        }
    } else if let Some(Value::Array(accounts)) = raw.get("accounts") {
        for (i, v) in accounts.iter().enumerate() {
            visit(Some(i.to_string()), v, &mut entries);
        }
    } else if looks_like_workspace(raw) {
        entries.push(WorkspaceEntry { key: None, node: raw });
    }
    entries
}

fn workspace_ids(entry: &WorkspaceEntry) -> Vec<String> {
    let empty = Map::new();
    let account = entry.node.get("account").and_then(|v| v.as_object()).unwrap_or(&empty);
    let mut ids: Vec<String> = Vec::new();
    if let Some(s) = pick_string(get_any(account, &["account_id", "id", "workspace_id"])) {
        ids.push(s.trim().to_lowercase());
    }
    if let Some(s) = pick_string(get_any(entry.node, &["account_id", "workspace_id", "id"])) {
        ids.push(s.trim().to_lowercase());
    }
    if let Some(k) = &entry.key {
        if !k.trim().is_empty() {
            ids.push(k.trim().to_lowercase());
        }
    }
    ids
}

fn first_non_null<'a>(values: &[Option<&'a Value>]) -> Option<&'a Value> {
    values.iter().flatten().copied().find(|v| !v.is_null())
}

fn pick_string_chain(values: &[Option<&Value>]) -> Option<String> {
    for v in values.iter().flatten() {
        if let Some(s) = pick_string(Some(v)) {
            return Some(s);
        }
    }
    None
}

fn pick_bool_chain(values: &[Option<&Value>]) -> Option<bool> {
    for v in values.iter().flatten() {
        if let Some(b) = pick_bool(Some(v)) {
            return Some(b);
        }
    }
    None
}

pub fn parse_account_check(raw: &Value, account_id: Option<&str>, checked_at: &str) -> AccountCheckResult {
    static PAST_DUE: Lazy<Regex> = Lazy::new(|| Regex::new(r"past[_ -]?due|unpaid|delinquent|payment[_ -]?failed").unwrap());
    static CANCELED: Lazy<Regex> = Lazy::new(|| Regex::new(r"cancel|ended|terminated").unwrap());

    let raw_obj = match raw.as_object() {
        Some(o) => o,
        None => return AccountCheckResult::default(),
    };
    let entries = collect_workspaces(raw_obj);
    let target = account_id.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let chosen: Option<&WorkspaceEntry> = if let Some(t) = &target {
        entries.iter().find(|e| workspace_ids(e).iter().any(|id| id == t))
    } else {
        let mut found = None;
        if let Some(Value::Array(ordering)) = raw_obj.get("account_ordering") {
            for ord in ordering {
                if let Some(ord_id) = ord.as_str() {
                    let low = ord_id.to_lowercase();
                    if let Some(e) = entries.iter().find(|e| workspace_ids(e).contains(&low)) {
                        found = Some(e);
                        break;
                    }
                }
            }
        }
        found
            .or_else(|| entries.iter().find(|e| e.node.get("entitlement").map(|v| v.is_object()).unwrap_or(false)))
            .or_else(|| entries.first())
    };
    let chosen = match chosen {
        Some(c) => c,
        None => return AccountCheckResult::default(),
    };
    let empty = Map::new();
    let node = chosen.node;
    let account = node.get("account").and_then(|v| v.as_object()).unwrap_or(&empty);
    let entitlement = node.get("entitlement").and_then(|v| v.as_object()).unwrap_or(&empty);
    let last_sub = node.get("last_active_subscription").and_then(|v| v.as_object()).unwrap_or(&empty);
    let ent_list: Vec<&Map<String, Value>> = node
        .get("entitlements")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_object()).collect())
        .unwrap_or_default();
    let first_ent: &Map<String, Value> = ent_list.first().copied().unwrap_or(&empty);
    let sub_info = node.get("subscription").and_then(|v| v.as_object()).unwrap_or(&empty);

    let plan_type = normalize_plan(
        pick_string_chain(&[
            get(account, "plan_type"),
            get(node, "plan_type"),
            get(entitlement, "subscription_plan"),
            get(first_ent, "subscription_plan"),
            get(last_sub, "subscription_plan"),
            get(entitlement, "plan_type"),
            get(sub_info, "plan_type"),
            get(sub_info, "plan"),
            get(sub_info, "subscription_plan"),
            get(raw_obj, "plan_type"),
        ])
        .as_deref(),
    );

    let expires_val = first_non_null(&[
        get(entitlement, "expires_at"),
        get(first_ent, "expires_at"),
        get(entitlement, "active_until"),
        get(entitlement, "current_period_end"),
        get(last_sub, "expires_at"),
        get(last_sub, "active_until"),
        get(entitlement, "ends_at"),
        get(sub_info, "expires_at"),
        get(sub_info, "current_period_end"),
        get(sub_info, "active_until"),
        get(sub_info, "ends_at"),
    ]);
    let expires_at = parse_time_to_iso(expires_val);

    let renews_val = first_non_null(&[
        get(entitlement, "renews_at"),
        get(first_ent, "renews_at"),
        get(entitlement, "next_renewal_at"),
        get(entitlement, "current_period_end"),
        get(last_sub, "renews_at"),
        get(sub_info, "renews_at"),
        get(sub_info, "next_renewal_at"),
        get(sub_info, "current_period_end"),
        get(sub_info, "next_billing_at"),
    ]);
    let renews_at = parse_time_to_iso(renews_val);

    let cancels_val = first_non_null(&[
        get(entitlement, "cancels_at"),
        get(first_ent, "cancels_at"),
        get(last_sub, "cancels_at"),
        get(entitlement, "cancel_at"),
        get(entitlement, "canceled_at"),
        get(entitlement, "cancelled_at"),
        get(first_ent, "cancel_at"),
        get(last_sub, "canceled_at"),
        get(sub_info, "cancels_at"),
        get(sub_info, "cancel_at"),
        get(sub_info, "canceled_at"),
        get(sub_info, "cancelled_at"),
    ]);
    let cancels_at = parse_time_to_iso(cancels_val);

    let billing_period = pick_string_chain(&[
        get(entitlement, "billing_period"),
        get(entitlement, "billing_cycle"),
        get(first_ent, "billing_period"),
        get(last_sub, "billing_period"),
        get(entitlement, "interval"),
        get(sub_info, "billing_period"),
        get(sub_info, "billing_cycle"),
        get(sub_info, "interval"),
    ]);

    let raw_status = pick_string_chain(&[
        get(sub_info, "status"),
        get(entitlement, "status"),
        get(first_ent, "status"),
        get(last_sub, "status"),
    ])
    .unwrap_or_default()
    .to_lowercase();
    let status_past_due = PAST_DUE.is_match(&raw_status);
    let status_canceled = CANCELED.is_match(&raw_status);

    let has_active_subscription = pick_bool_chain(&[
        get(entitlement, "has_active_subscription"),
        get(first_ent, "has_active_subscription"),
        get(last_sub, "has_active_subscription"),
        get(entitlement, "has_active"),
        get(sub_info, "has_active_subscription"),
        get(sub_info, "active"),
    ]);
    let is_delinquent = pick_bool_chain(&[
        get(entitlement, "is_delinquent"),
        get(first_ent, "is_delinquent"),
        get(last_sub, "is_delinquent"),
        get(sub_info, "is_delinquent"),
    ]);
    let cancel_at_period_end = pick_bool_chain(&[
        get(entitlement, "cancel_at_period_end"),
        get(first_ent, "cancel_at_period_end"),
        get(last_sub, "cancel_at_period_end"),
        get(sub_info, "cancel_at_period_end"),
    ]);
    let explicit_will_renew = pick_bool_chain(&[
        get(last_sub, "will_renew"),
        get(last_sub, "auto_renew"),
        get(entitlement, "will_renew"),
        get(entitlement, "auto_renew"),
        get(first_ent, "will_renew"),
        get(first_ent, "auto_renew"),
        get(sub_info, "will_renew"),
        get(sub_info, "auto_renew"),
    ]);
    let paid = is_paid_plan(plan_type.as_deref());
    let will_renew = match explicit_will_renew {
        Some(v) => Some(v),
        None => {
            if cancel_at_period_end == Some(true) || status_canceled {
                Some(false)
            } else if cancel_at_period_end == Some(false) && (paid || raw_status == "active") {
                Some(true)
            } else {
                None
            }
        }
    };

    let active_start_val = first_non_null(&[
        get(entitlement, "active_start"),
        get(entitlement, "current_period_start"),
        get(entitlement, "starts_at"),
        get(first_ent, "active_start"),
        get(last_sub, "active_start"),
        get(last_sub, "started_at"),
        get(sub_info, "active_start"),
        get(sub_info, "current_period_start"),
        get(sub_info, "starts_at"),
        get(sub_info, "started_at"),
    ]);
    let active_start_at = parse_time_to_iso(active_start_val);

    let has_any_info = expires_at.is_some()
        || renews_at.is_some()
        || cancels_at.is_some()
        || has_active_subscription.is_some()
        || is_delinquent.is_some()
        || will_renew.is_some()
        || billing_period.is_some()
        || !raw_status.is_empty()
        || cancel_at_period_end.is_some();
    if !has_any_info && plan_type.is_none() {
        return AccountCheckResult::default();
    }

    let now_ms = crate::util::parse_iso_ms(Some(checked_at)).unwrap_or(0);
    let expires_ms = expires_at.as_deref().and_then(|s| crate::util::parse_iso_ms(Some(s)));
    let expires_past = expires_ms.map(|ms| ms < now_ms).unwrap_or(false);
    let mut state = "unknown";
    if is_delinquent == Some(true) || status_past_due {
        state = "past_due";
    } else if has_active_subscription == Some(false) || (status_canceled && expires_past) {
        state = "inactive";
    } else if status_canceled
        || (cancels_at.is_some() && will_renew != Some(true))
        || (will_renew == Some(false) && (paid || has_active_subscription == Some(true)))
    {
        state = "canceling";
    } else if has_active_subscription == Some(true) || paid {
        state = if expires_past && will_renew != Some(true) { "inactive" } else { "active" };
    } else if plan_type.as_deref() == Some("free") {
        state = "inactive";
    } else if expires_at.is_some() || renews_at.is_some() {
        state = "active";
    }

    let subscription = SubscriptionSnapshot {
        state: state.into(),
        plan_type: plan_type.clone(),
        expires_at,
        renews_at,
        cancels_at,
        active_start_at,
        billing_period,
        will_renew,
        has_active_subscription,
        is_delinquent,
        source: "billing".into(),
        checked_at: checked_at.to_string(),
    };
    AccountCheckResult {
        subscription: Some(subscription),
        plan_type,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn relative_clock_and_sub_percent_usage() {
        let raw = json!({"rate_limit":{
            "primaryWindow":{"usedPercent":0.01,"windowMinutes":300,"resetAfterSeconds":120},
            "secondary_window":{"used_percent":0,"window_seconds":604800,"reset_at":"1900000000000","reset_after_seconds":12}
        }});
        let q = normalize_usage_response(&raw, "2026-01-01T00:00:00.000Z").unwrap();
        let w=q.primary.unwrap();
        assert_eq!(w.window_seconds,Some(18000.0));
        assert_eq!(w.used_percent,0.01);
        assert_eq!(w.resets_at.as_deref(),Some("2026-01-01T00:02:00.000Z"));
        assert_eq!(q.secondary.unwrap().resets_at,Some(crate::util::date_from_ms(1900000000000)));
        for invalid in [json!({"used_percent":-1}),json!({"used_percent":0,"reset_at":"bad"}),json!({"used_percent":0,"reset_after_seconds":-5})] {
            assert!(normalize_usage_response(&json!({"rate_limit":{"primary":invalid}}),"2026-01-01T00:00:00Z").is_err());
        }
    }

    #[test]
    fn usage_parsing() {
        let raw = json!({
            "plan_type": "chatgptplusplan",
            "rate_limit": {
                "primary_window": {"used_percent": 12.34, "limit_window_seconds": 18000, "reset_at": 1900000000},
                "secondary_window": {"used_percent": 100, "limit_window_seconds": 604800}
            },
            "credits": {"has_credits": false, "unlimited": false, "balance": 0}
        });
        let q = normalize_usage_response(&raw, "2026-01-01T00:00:00.000Z").unwrap();
        assert_eq!(q.plan_type.as_deref(), Some("plus"));
        assert!(q.limit_reached);
        assert_eq!(q.primary.as_ref().unwrap().remaining_percent, 87.7);
        assert_eq!(q.primary.as_ref().unwrap().label, "5 小时窗口");
    }

    #[test]
    fn account_check_picks_target() {
        let raw = json!({
            "accounts": {
                "acc-1": {"account": {"account_id": "acc-1", "plan_type": "plus"}, "entitlement": {"expires_at": "2027-01-16T19:49:22.000Z", "has_active_subscription": true}},
                "acc-2": {"account": {"account_id": "acc-2", "plan_type": "pro"}}
            }
        });
        let res = parse_account_check(&raw, Some("acc-1"), "2026-12-25T00:00:00.000Z");
        assert_eq!(res.plan_type.as_deref(), Some("plus"));
        assert_eq!(res.subscription.unwrap().state, "active");
    }
}
