use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn parse_iso_ms(value: Option<&str>) -> Option<i64> {
    let s = value?.trim();
    if s.is_empty() {
        return None;
    }
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp_millis())
        .or_else(|| {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
                .ok()
                .map(|d| Utc.from_utc_datetime(&d).timestamp_millis())
        })
        .or_else(|| {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S")
                .ok()
                .map(|d| Utc.from_utc_datetime(&d).timestamp_millis())
        })
}

fn valid_year(ms: i64) -> Option<String> {
    let dt = Utc.timestamp_millis_opt(ms).single()?;
    if (2000..=2100).contains(&dt.year()) {
        Some(dt.to_rfc3339_opts(SecondsFormat::Millis, true))
    } else {
        None
    }
}

/// Port of v1 `parseTimeToIso`: accepts unix seconds/milliseconds and date strings.
pub fn parse_time_to_iso(value: Option<&serde_json::Value>) -> Option<String> {
    let v = value?;
    match v {
        serde_json::Value::Number(n) => {
            let num = n.as_f64()?;
            if !num.is_finite() || num <= 0.0 {
                return None;
            }
            let ms = if num > 1e12 { num } else { num * 1000.0 };
            valid_year(ms.round() as i64)
        }
        serde_json::Value::String(s) => {
            let raw = s.trim();
            if raw.is_empty() {
                return None;
            }
            if raw.chars().all(|c| c.is_ascii_digit() || c == '.') && raw.parse::<f64>().is_ok() {
                let num = raw.parse::<f64>().ok()?;
                if num <= 0.0 {
                    return None;
                }
                let ms = if num > 1e12 { num } else { num * 1000.0 };
                return valid_year(ms.round() as i64);
            }
            let dt = DateTime::parse_from_rfc3339(raw).ok()?;
            let dt = dt.with_timezone(&Utc);
            if (2000..=2100).contains(&dt.year()) {
                Some(dt.to_rfc3339_opts(SecondsFormat::Millis, true))
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn parse_time_str(value: Option<&str>) -> Option<String> {
    let v = serde_json::Value::String(value?.to_string());
    parse_time_to_iso(Some(&v))
}

pub fn all_windows(quota: &crate::model::QuotaSnapshot) -> Vec<&crate::model::QuotaWindow> {
    let mut list: Vec<&crate::model::QuotaWindow> = Vec::new();
    if let Some(w) = &quota.primary {
        list.push(w);
    }
    if let Some(w) = &quota.secondary {
        list.push(w);
    }
    if let Some(cr) = &quota.code_review {
        for w in &cr.windows {
            list.push(w);
        }
    }
    for extra in &quota.additional {
        for w in &extra.windows {
            list.push(w);
        }
    }
    list
}

pub fn lowest_remaining(quota: &crate::model::QuotaSnapshot) -> Option<f64> {
    let mut core: Vec<&crate::model::QuotaWindow> = Vec::new();
    if let Some(w) = &quota.primary {
        core.push(w);
    }
    if let Some(w) = &quota.secondary {
        core.push(w);
    }
    let pool: Vec<&crate::model::QuotaWindow> = if !core.is_empty() { core } else { all_windows(quota) };
    if pool.is_empty() {
        return None;
    }
    pool.iter().map(|w| w.remaining_percent).fold(None, |acc: Option<f64>, v| Some(acc.map(|a| a.min(v)).unwrap_or(v)))
}

pub fn is_low_quota(quota: Option<&crate::model::QuotaSnapshot>, threshold: f64) -> bool {
    let q = match quota {
        Some(q) => q,
        None => return false,
    };
    if q.limit_reached {
        return true;
    }
    match lowest_remaining(q) {
        Some(rem) => rem <= threshold,
        None => false,
    }
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn data_dir() -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("CodexVault");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".config").join("CodexVault");
    }
    PathBuf::from("CodexVault")
}

pub fn local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

pub fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex_encode(&h.finalize())
}

pub fn random_suffix(len: usize) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    raw.chars().take(len).collect()
}

pub fn atomic_write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let written = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    // rename replaces an existing file on Windows too. Never unlink the live
    // file to retry a failed replacement (e.g. sharing violation or disk full).
    let result = written.and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub fn read_json_file(path: &Path) -> Option<serde_json::Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn str_field<'a>(v: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str())
}

pub fn non_empty_string(v: Option<&serde_json::Value>) -> Option<String> {
    let s = v?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

pub fn pick_string(v: Option<&serde_json::Value>) -> Option<String> {
    let v = v?;
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    if let Some(n) = v.as_f64() {
        if n.is_finite() {
            return Some(if n.fract() == 0.0 { format!("{}", n as i64) } else { n.to_string() });
        }
    }
    None
}

pub fn pick_number(v: Option<&serde_json::Value>) -> Option<f64> {
    let v = v?;
    if let Some(n) = v.as_f64() {
        if n.is_finite() {
            return Some(n);
        }
    }
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if !t.is_empty() {
            if let Ok(n) = t.parse::<f64>() {
                if n.is_finite() {
                    return Some(n);
                }
            }
        }
    }
    None
}

pub fn pick_bool(v: Option<&serde_json::Value>) -> Option<bool> {
    let v = v?;
    match v {
        serde_json::Value::Bool(b) => Some(*b),
        serde_json::Value::Number(n) => {
            if n.as_f64() == Some(1.0) {
                Some(true)
            } else if n.as_f64() == Some(0.0) {
                Some(false)
            } else {
                None
            }
        }
        serde_json::Value::String(s) => match s.as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn date_from_ms(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|d| d.to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(now_iso)
}

pub fn valid_date_string(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true));
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.fZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d"] {
        if fmt.ends_with('Z') && fmt.contains('T') {
            if let Ok(nd) = NaiveDateTime::parse_from_str(trimmed, fmt) {
                return Some(Utc.from_utc_datetime(&nd).to_rfc3339_opts(SecondsFormat::Millis, true));
            }
        } else if let Ok(nd) = NaiveDate::parse_from_str(trimmed, fmt) {
            let dt = nd.and_hms_opt(0, 0, 0)?;
            return Some(Utc.from_utc_datetime(&dt).to_rfc3339_opts(SecondsFormat::Millis, true));
        }
    }
    None
}
