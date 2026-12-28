use super::{Owners, RateSample, RolloutSummary, Window};
use crate::model::FusionBucket;
use crate::model::FusionBurn;
use crate::model::FusionCalibration;
use crate::model::FusionQuotaSample;
use crate::service;
use crate::util;
use std::collections::HashMap;

pub(super) fn project(
    window: Window,
    owners: &Owners<'_>,
    summaries: &[RolloutSummary],
    active_codex_id: Option<String>,
    buckets: &mut [FusionBucket],
) -> (FusionBurn, FusionCalibration, u32) {
    let now = window.now;
    let bucket_count = buckets.len();
    let mut quota_samples = 0u32;
    let mut bucket_primary_at = vec![0i64; bucket_count];
    let mut bucket_secondary_at = vec![0i64; bucket_count];
    let mut all_samples: Vec<(&RateSample, Option<&str>)> = Vec::new();
    for summary in summaries {
        for sample in &summary.rates {
            if !window.contains(sample.at_ms) {
                continue;
            }
            quota_samples += 1;
            all_samples.push((sample, summary.account_id.as_deref()));
        }
    }
    // Prefer the vault-active account; when it has no recent Codex sessions,
    // fall back to whichever account Codex most recently used so the forecast
    // still describes real usage instead of staying empty.
    let same_account = |id: Option<&str>, target: &Option<String>| match (target, id) {
        (Some(active), Some(session)) => active.eq_ignore_ascii_case(session),
        (Some(_), None) => false,
        (None, _) => true,
    };
    let recent: Vec<(&RateSample, Option<&str>)> = all_samples
        .iter()
        .copied()
        .filter(|(sample, _)| sample.at_ms >= now - 8 * 3_600_000)
        .collect();
    let active_has_samples = recent
        .iter()
        .any(|(_, id)| same_account(*id, &active_codex_id));
    let target_id = if active_has_samples {
        active_codex_id.clone()
    } else {
        recent
            .iter()
            .max_by_key(|(sample, _)| sample.at_ms)
            .and_then(|(_, id)| id.map(str::to_string))
            .or_else(|| active_codex_id.clone())
    };
    for (sample, id) in &all_samples {
        if !same_account(*id, &target_id) {
            continue;
        }
        let index = window.bucket(sample.at_ms);
        if let Some(used) = sample.primary_used {
            if sample.at_ms >= bucket_primary_at[index] {
                bucket_primary_at[index] = sample.at_ms;
                buckets[index].primary_used = Some(used);
            }
        }
        if let Some(used) = sample.secondary_used {
            if sample.at_ms >= bucket_secondary_at[index] {
                bucket_secondary_at[index] = sample.at_ms;
                buckets[index].secondary_used = Some(used);
            }
        }
    }
    let burn_candidates: Vec<(&RateSample, Option<&str>)> = recent
        .into_iter()
        .filter(|(_, id)| same_account(*id, &target_id))
        .collect();
    let target_name = target_id
        .as_ref()
        .and_then(|id| owners.resolve(Some(id), None))
        .map(service::display_name);
    // ---- burn rate / exhaustion forecast ----
    let mut burn = compute_burn(&burn_candidates, summaries, owners, &target_id, now);
    burn.account_name = target_name;

    let calibration = calibrate(
        owners,
        summaries,
        &target_id,
        &burn_candidates,
        &mut burn,
        now,
    );
    burn.account_id = target_id;
    (burn, calibration, quota_samples)
}

fn calibrate(
    owners: &Owners<'_>,
    summaries: &[RolloutSummary],
    target_id: &Option<String>,
    burn_candidates: &[(&RateSample, Option<&str>)],
    burn: &mut FusionBurn,
    now: i64,
) -> FusionCalibration {
    // ---- quota/token calibration: learn tokens per 1% from rate snapshots ----
    let target_events: Vec<(i64, u64)> = {
        let mut events = Vec::new();
        for summary in summaries {
            let owner = owners.resolve(summary.account_id.as_deref(), summary.user_id.as_deref());
            let matches = match (target_id, owner.as_ref().map(|a| a.account_id.clone())) {
                (Some(active), Some(account)) => account
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(active)),
                (None, _) => true,
                (Some(_), None) => false,
            };
            if !matches {
                continue;
            }
            for event in &summary.usage {
                events.push((event.at_ms, event.total));
            }
        }
        events.sort_by_key(|(at, _)| *at);
        events
    };
    let mut calibration_samples: Vec<&RateSample> =
        burn_candidates.iter().map(|(sample, _)| *sample).collect();
    calibration_samples.sort_by_key(|sample| sample.at_ms);
    let calibration =
        compute_calibration(&calibration_samples, &target_events, burn.primary_remaining);
    // Without a measurable quota slope, fall back to the calibrated token rate.
    if burn.minutes_to_exhaustion.is_none() {
        if let (Some(tokens_per_percent), Some(tokens_per_hour), Some(remaining)) = (
            calibration.tokens_per_percent,
            burn.tokens_per_hour,
            burn.primary_remaining,
        ) {
            if tokens_per_percent > 0.0 && tokens_per_hour > 0.0 && remaining > 0.0 {
                let percent_per_hour = tokens_per_hour / tokens_per_percent;
                if percent_per_hour > 0.01 {
                    let minutes = remaining / percent_per_hour * 60.0;
                    burn.quota_percent_per_hour = Some(percent_per_hour);
                    burn.minutes_to_exhaustion = Some(minutes);
                    burn.projected_at = Some(util::date_from_ms(now + (minutes * 60_000.0) as i64));
                }
            }
        }
    }

    calibration
}

pub(super) fn compute_calibration(
    samples: &[&RateSample],
    events: &[(i64, u64)],
    primary_remaining: Option<f64>,
) -> FusionCalibration {
    let mut tokens_sum = 0.0f64;
    let mut percent_sum = 0.0f64;
    let mut count = 0u32;
    for pair in samples.windows(2) {
        let (prev, curr) = (pair[0], pair[1]);
        if prev.primary_resets_at != curr.primary_resets_at {
            continue;
        }
        let (Some(a), Some(b)) = (prev.primary_used, curr.primary_used) else {
            continue;
        };
        let delta = b - a;
        if delta < 1.0 || curr.at_ms - prev.at_ms < 60_000 {
            continue;
        }
        let tokens: u64 = events
            .iter()
            .filter(|(at, _)| *at > prev.at_ms && *at <= curr.at_ms)
            .map(|(_, total)| *total)
            .sum();
        if tokens == 0 {
            continue;
        }
        tokens_sum += tokens as f64;
        percent_sum += delta;
        count += 1;
    }
    let tokens_per_percent = (percent_sum > 0.0).then(|| tokens_sum / percent_sum);
    FusionCalibration {
        tokens_per_percent,
        estimated_tokens_remaining: match (tokens_per_percent, primary_remaining) {
            (Some(tpp), Some(remaining)) => Some(tpp * remaining),
            _ => None,
        },
        samples: count,
        confidence: (count as f64 / 6.0).min(1.0),
    }
}

fn compute_burn<'a>(
    candidates: &[(&'a RateSample, Option<&'a str>)],
    summaries: &'a [RolloutSummary],
    owners: &Owners<'_>,
    active_codex_id: &Option<String>,
    now: i64,
) -> FusionBurn {
    // Group by window (resets_at) so a reset never looks like a drop in usage.
    let mut by_window: HashMap<i64, Vec<&RateSample>> = HashMap::new();
    for (sample, _) in candidates {
        let Some(used) = sample.primary_used else {
            continue;
        };
        let key = sample.primary_resets_at.unwrap_or(0);
        let _ = used;
        by_window.entry(key).or_default().push(*sample);
    }
    let group = by_window
        .into_iter()
        .filter(|(_, samples)| samples.len() >= 2)
        .max_by_key(|(key, samples)| (samples.iter().map(|s| s.at_ms).max().unwrap_or(0), *key))
        .map(|(_, mut samples)| {
            samples.sort_by_key(|s| s.at_ms);
            samples
        });
    let Some(samples) = group else {
        return FusionBurn::default();
    };
    let first = (*samples.first().unwrap()).clone();
    let last = (*samples.last().unwrap()).clone();
    let used = last.primary_used.unwrap_or(0.0);
    let span_hours = (last.at_ms - first.at_ms) as f64 / 3_600_000.0;
    let slope = if span_hours >= 0.1
        && last.primary_used.unwrap_or(0.0) >= first.primary_used.unwrap_or(0.0)
    {
        let delta = last.primary_used.unwrap_or(0.0) - first.primary_used.unwrap_or(0.0);
        (delta / span_hours).max(0.0)
    } else {
        0.0
    };
    let minutes = if used >= 100.0 {
        Some(0.0)
    } else if slope > 0.05 {
        Some(((100.0 - used) / slope * 60.0).max(0.0))
    } else {
        None
    };

    // Tokens/hour over the last 3 hours for the active account.
    let mut tokens_3h = 0u64;
    let mut earliest = now;
    for summary in summaries {
        let owner = owners.resolve(summary.account_id.as_deref(), summary.user_id.as_deref());
        let matches = match (
            active_codex_id,
            owner.as_ref().map(|a| a.account_id.clone()),
        ) {
            (Some(active), Some(account)) => account
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(active)),
            _ => true,
        };
        if !matches {
            continue;
        }
        for event in &summary.usage {
            if event.at_ms >= now - 3 * 3_600_000 && event.at_ms <= now + 60_000 {
                tokens_3h = tokens_3h.saturating_add(event.total);
                earliest = earliest.min(event.at_ms);
            }
        }
    }
    let hours = ((now - earliest) as f64 / 3_600_000.0).clamp(0.25, 3.0);
    let tokens_per_hour = (tokens_3h > 0).then(|| tokens_3h as f64 / hours);

    let sample_list: Vec<FusionQuotaSample> = samples
        .iter()
        .rev()
        .take(24)
        .rev()
        .map(|sample| FusionQuotaSample {
            at: util::date_from_ms(sample.at_ms),
            account_id: None,
            primary_used: sample.primary_used,
            secondary_used: sample.secondary_used,
            plan_type: sample.plan_type.clone(),
        })
        .collect();

    FusionBurn {
        tokens_per_hour,
        quota_percent_per_hour: (slope > 0.0).then_some(slope),
        primary_used: Some(used),
        primary_remaining: Some((100.0 - used).clamp(0.0, 100.0)),
        secondary_used: last.secondary_used,
        secondary_remaining: last
            .secondary_used
            .map(|value| (100.0 - value).clamp(0.0, 100.0)),
        window_minutes: last.primary_window_minutes,
        minutes_to_exhaustion: minutes,
        projected_at: minutes.map(|m| util::date_from_ms(now + (m * 60_000.0) as i64)),
        last_sample_at: Some(util::date_from_ms(last.at_ms)),
        samples: sample_list,
        ..Default::default()
    }
}
