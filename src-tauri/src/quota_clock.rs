//! Calibrate quota deadlines only. Never change the host clock or local audit times.
use crate::util;
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Instant};

const TTL: i64 = 900_000;
static CLOCK: Mutex<Samples> = Mutex::new(Samples(Vec::new()));

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calibration {
    pub offset_ms: i64,
    pub sampled_ms: i64,
    pub expires_ms: i64,
    pub rtt_ms: i64,
    pub samples: usize,
}

struct Sample {
    at: Instant,
    local: i64,
    delta: i64,
    rtt: i64,
}
struct Samples(Vec<Sample>);
impl Samples {
    fn current(&mut self, local: i64, at: Instant) -> Option<Calibration> {
        self.0.retain(|s| {
            let age = local - s.local;
            (0..TTL).contains(&age)
                && (age - at.saturating_duration_since(s.at).as_millis() as i64).abs() < 2000
        });
        let latest = self.0.last()?;
        let mut offsets: Vec<_> = self.0.iter().map(|s| s.delta).collect();
        offsets.sort_unstable();
        let mid = offsets.len() / 2;
        Some(Calibration {
            offset_ms: (offsets[mid] + offsets[(offsets.len() - 1) / 2]) / 2,
            sampled_ms: latest.local,
            expires_ms: latest.local + TTL,
            rtt_ms: latest.rtt,
            samples: offsets.len(),
        })
    }

    fn record(&mut self, start: i64, local: i64, at: Instant, rtt: i64, date: &str) {
        let Ok(server) = chrono::DateTime::parse_from_rfc2822(date) else {
            return;
        };
        if !(0..=3000).contains(&rtt) || (local - start - rtt).abs() > 250 {
            return;
        }
        // HTTP Date truncates to a second. Estimate its midpoint and half the transit time.
        let delta = server.timestamp_millis() + 500 + rtt / 2 - local;
        if delta.abs() > 86_400_000
            || self
                .current(local, at)
                .is_some_and(|c| (c.offset_ms - delta).abs() > 3000)
        {
            return;
        }
        if self.0.len() == 5 {
            self.0.remove(0);
        }
        self.0.push(Sample {
            at,
            local,
            delta,
            rtt,
        });
    }
}

pub fn observe(start: i64, sent: Instant, date: &str) {
    let mut clock = CLOCK.lock().unwrap();
    let at = Instant::now();
    clock.record(
        start,
        util::now_ms(),
        at,
        at.duration_since(sent).as_millis() as i64,
        date,
    );
}
pub fn status() -> Option<Calibration> {
    let mut clock = CLOCK.lock().unwrap();
    clock.current(util::now_ms(), Instant::now())
}
pub fn offset() -> i64 {
    status().map_or(0, |c| c.offset_ms)
}
pub fn now_ms() -> i64 {
    util::now_ms() + offset()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    const DATE: &str = "Sun, 06 Nov 1994 08:49:37 GMT";
    #[test]
    fn midpoint_filters_drift_and_expires_on_clock_change() {
        let stamp = chrono::DateTime::parse_from_rfc2822(DATE)
            .unwrap()
            .timestamp_millis();
        for skew in [90_000, -90_000] {
            let t = Instant::now();
            let mut s = Samples(vec![]);
            let n = stamp + 600 - skew;
            for d in [0, 100, 650, 10000] {
                s.record(
                    n + d - 200,
                    n + d,
                    t + Duration::from_millis(d as u64),
                    200,
                    DATE,
                );
            }
            let current = s.current(n + 11000, t + Duration::from_secs(11)).unwrap();
            assert_eq!(current.samples, 3);
            assert_eq!(current.offset_ms, skew - 100);
            assert!(s.current(n + 50_000, t + Duration::from_secs(12)).is_none());
            s.record(n - 100, n, t, 100, DATE);
            assert!(s
                .current(n + TTL, t + Duration::from_millis(TTL as u64))
                .is_none());
        }
    }
    #[test]
    fn reject_unreliable_samples() {
        let t = Instant::now();
        let mut s = Samples(vec![]);
        let n = chrono::DateTime::parse_from_rfc2822(DATE)
            .unwrap()
            .timestamp_millis();
        s.record(n - 4000, n, t, 4000, DATE);
        s.record(n - 4000, n, t, 50, DATE);
        s.record(n, n, t, 0, "invalid");
        s.record(0, 0, t, 0, DATE);
        assert!(s.0.is_empty());
    }
}
