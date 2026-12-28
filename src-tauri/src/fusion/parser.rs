use super::{RateSample, RolloutSummary, UsageEvent};
use crate::util;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::io::SeekFrom;
use std::io::{BufRead, BufReader, Read, Seek};
use std::path::Path;

const TAIL_BYTES: u64 = 2 * 1024 * 1024;
const HEAD_BYTES: u64 = 1024 * 1024;

pub(super) const MAX_USAGE_EVENTS: usize = 4000;
const MAX_RATE_SAMPLES: usize = 240;

fn read_head(path: &Path, max_bytes: u64) -> String {
    let Ok(file) = fs::File::open(path) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = BufReader::new(file)
        .take(max_bytes)
        .read_until(b'\n', &mut buf);
    String::from_utf8_lossy(&buf).to_string()
}

pub(super) fn read_tail(path: &Path, max_bytes: u64) -> std::io::Result<(String, bool)> {
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let truncated = size > max_bytes;
    let start = if truncated { size - max_bytes } else { 0 };
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((size - start) as usize);
    file.read_to_end(&mut buf)?;
    Ok((String::from_utf8_lossy(&buf).to_string(), truncated))
}

fn apply_meta(summary: &mut RolloutSummary, value: &Value) {
    let payload = value.get("payload").unwrap_or(value);
    let text = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty())
    };
    if let Some(v) = text("session_id").or_else(|| text("id")) {
        summary.session_id = Some(v);
    }
    if let Some(v) = text("creator_account_id") {
        summary.account_id = Some(v);
    }
    if let Some(v) = text("creator_user_id") {
        summary.user_id = Some(v);
    }
    if let Some(v) = text("cwd") {
        summary.cwd = Some(v);
    }
    if let Some(v) = text("originator") {
        summary.originator = Some(v);
    }
    if let Some(v) = text("cli_version") {
        summary.cli_version = Some(v);
    }
    if let Some(v) = text("source") {
        summary.source = Some(v);
    }
}

fn num_u64(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn num_f64(value: Option<&Value>, key: &str) -> Option<f64> {
    value?.get(key)?.as_f64()
}

fn num_i64(value: Option<&Value>, key: &str) -> Option<i64> {
    let v = value?.get(key)?;
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
}

fn parse_usage(
    summary: &mut RolloutSummary,
    value: &Value,
    at_ms: i64,
    seen: &mut HashSet<String>,
) {
    let Some(payload) = value.get("payload") else {
        return;
    };
    let response_id = payload
        .get("response_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    let Some(usage) = payload.get("usage") else {
        return;
    };
    let key = if response_id.is_empty() {
        format!("{at_ms}:{}", num_u64(usage, "total_tokens"))
    } else {
        response_id.to_string()
    };
    if !seen.insert(key) {
        return;
    }
    let input = num_u64(usage, "input_tokens");
    let output = num_u64(usage, "output_tokens");
    let total = usage
        .get("total_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(input.saturating_add(output));
    summary.usage.push(UsageEvent {
        at_ms,
        model: payload
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
        input,
        cached: num_u64(usage, "cached_input_tokens"),
        output,
        reasoning: num_u64(usage, "reasoning_output_tokens"),
        total,
        thread_id: payload
            .get("thread_id")
            .and_then(Value::as_str)
            .map(str::to_string),
    });
}

pub(super) fn parse_rate(summary: &mut RolloutSummary, value: &Value, at_ms: i64) {
    let Some(rl) = value.pointer("/payload/rate_limits") else {
        return;
    };
    // A model-specific pool is not the account-wide Codex quota.
    if rl
        .get("limit_id")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.is_empty() && id != "codex")
    {
        return;
    }
    let plan_type = rl
        .get("plan_type")
        .and_then(Value::as_str)
        .map(str::to_string);
    let primary = rl.get("primary").filter(|v| !v.is_null());
    let secondary = rl.get("secondary").filter(|v| !v.is_null());
    let primary_used = num_f64(primary, "used_percent");
    let secondary_used = num_f64(secondary, "used_percent");
    // Newer builds emit a "premium" limit with null windows; keep the sample
    // out of quota updates, but remember the plan type.
    if primary_used.is_none() && secondary_used.is_none() {
        return;
    }
    let credits = rl.get("credits");
    let balance = credits
        .and_then(|c| c.get("balance"))
        .and_then(|b| match b {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.trim().parse::<f64>().ok(),
            _ => None,
        });
    let limit_reached = primary_used.is_some_and(|v| v >= 100.0)
        || secondary_used.is_some_and(|v| v >= 100.0)
        || rl
            .get("rate_limit_reached_type")
            .is_some_and(|v| !v.is_null());
    summary.rates.push(RateSample {
        at_ms,
        plan_type,
        primary_used,
        primary_window_minutes: num_f64(primary, "window_minutes"),
        primary_resets_at: num_i64(primary, "resets_at"),
        secondary_used,
        secondary_window_minutes: num_f64(secondary, "window_minutes"),
        secondary_resets_at: num_i64(secondary, "resets_at"),
        credits_has: credits
            .and_then(|c| c.get("has_credits"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        credits_unlimited: credits
            .and_then(|c| c.get("unlimited"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        credits_balance: balance,
        limit_reached,
    });
}

pub(super) fn parse_rollout(path: &Path, mtime: i64, size: u64) -> RolloutSummary {
    let mut summary = RolloutSummary {
        updated_at_ms: mtime,
        ..Default::default()
    };
    let head = read_head(path, HEAD_BYTES);
    if let Some(first) = head.lines().next() {
        if first.contains("session_meta") {
            if let Ok(value) = serde_json::from_str::<Value>(first) {
                apply_meta(&mut summary, &value);
            }
        }
    }
    let Ok((tail, truncated)) = read_tail(path, TAIL_BYTES) else {
        return summary;
    };
    summary.truncated = truncated;
    let mut seen_usage = HashSet::new();
    let mut fallback = Vec::new();
    let mut prior_total = None;
    let mut current_model: Option<String> = None;
    let mut lines = tail.lines();
    if truncated {
        // The first line of a tail slice is usually cut in half.
        lines.next();
    }
    for line in lines {
        if line.len() < 24 {
            continue;
        }
        if !line.contains("token_usage_record")
            && !line.contains("token_count")
            && !line.contains("session_meta")
            && !line.contains("turn_context")
        {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        let at_ms = util::parse_iso_ms(value.get("timestamp").and_then(Value::as_str)).unwrap_or(0);
        match kind {
            "session_meta" => apply_meta(&mut summary, &value),
            "turn_context" => {
                if let Some(model) = value.pointer("/payload/model").and_then(Value::as_str) {
                    current_model = Some(model.to_string());
                }
            }
            "token_usage_record" => {
                if at_ms > 0 {
                    let before = summary.usage.len();
                    parse_usage(&mut summary, &value, at_ms, &mut seen_usage);
                    if summary.usage.len() > before
                        && summary.usage.last().is_some_and(|e| e.model.is_none())
                    {
                        if let Some(model) = &current_model {
                            if let Some(last) = summary.usage.last_mut() {
                                last.model = Some(model.clone());
                            }
                        }
                    }
                }
            }
            "event_msg"
                if value.pointer("/payload/type").and_then(Value::as_str)
                    == Some("token_count")
                    && at_ms > 0 =>
            {
                parse_rate(&mut summary, &value, at_ms);
                // Repeated quota notifications often carry the same cumulative usage.
                if let Some(info) = value.pointer("/payload/info") {
                    if let (Some(total), Some(last)) = (
                        info.pointer("/total_token_usage/total_tokens")
                            .and_then(Value::as_u64),
                        info.get("last_token_usage").filter(|v| v.is_object()),
                    ) {
                        let input = num_u64(last, "input_tokens");
                        let output = num_u64(last, "output_tokens");
                        let amount = last
                            .get("total_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(input.saturating_add(output));
                        if prior_total != Some(total) && amount > 0 && total >= amount {
                            fallback.push(UsageEvent {
                                at_ms,
                                model: current_model.clone(),
                                input,
                                output,
                                cached: num_u64(last, "cached_input_tokens"),
                                reasoning: num_u64(last, "reasoning_output_tokens"),
                                total: amount,
                                thread_id: summary.session_id.clone(),
                            });
                        }
                        prior_total = Some(total);
                    }
                }
            }
            _ => {}
        }
    }
    if summary.usage.is_empty() && !fallback.is_empty() {
        summary.usage = fallback;
        summary.estimated = true;
    }
    summary.usage.sort_by_key(|event| event.at_ms);
    if summary.usage.len() > MAX_USAGE_EVENTS {
        let keep = summary.usage.len() - MAX_USAGE_EVENTS;
        summary.usage.drain(..keep);
    }
    summary.rates.sort_by_key(|sample| sample.at_ms);
    if summary.rates.len() > MAX_RATE_SAMPLES {
        let keep = summary.rates.len() - MAX_RATE_SAMPLES;
        summary.rates.drain(..keep);
    }
    if summary.updated_at_ms <= 0 {
        summary.updated_at_ms = mtime.max(size as i64);
    }
    summary
}
