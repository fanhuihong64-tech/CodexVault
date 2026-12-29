use crate::model::TotpCodeResult;
use crate::util::percent_decode;
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use url::Url;

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

#[derive(Debug, Clone)]
pub struct ParsedTotpInput {
    pub secret: String,
    pub digits: u32,
    pub period: u64,
    pub algorithm: String,
    pub issuer: Option<String>,
    pub label: Option<String>,
}

pub fn base32_decode(secret: &str) -> Result<Vec<u8>, String> {
    let clean = secret.trim().to_uppercase();
    let clean = clean.trim_end_matches('=');
    let mut bits: u32 = 0;
    let mut value: u32 = 0;
    let mut bytes = Vec::new();
    for ch in clean.bytes() {
        let index = BASE32_ALPHABET
            .iter()
            .position(|&c| c == ch)
            .ok_or_else(|| "2FA 密钥包含无效字符。".to_string())? as u32;
        value = (value << 5) | index;
        bits += 5;
        if bits >= 8 {
            bytes.push(((value >> (bits - 8)) & 0xff) as u8);
            bits -= 8;
        }
    }
    Ok(bytes)
}

fn normalize_base32(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_uppercase();
    let cleaned = cleaned.trim_end_matches('=').to_string();
    if cleaned.is_empty() {
        return Err("2FA 密钥为空。".into());
    }
    if !cleaned
        .bytes()
        .all(|b| b.is_ascii_uppercase() || (b'2'..=b'7').contains(&b))
    {
        return Err("2FA 密钥格式无效，应为 Base32 字符（A–Z、2–7）。".into());
    }
    let rem = cleaned.len() % 8;
    if rem == 1 || rem == 3 || rem == 6 {
        return Err("2FA 密钥长度无效。".into());
    }
    if base32_decode(&cleaned)?.len() < 10 {
        return Err("2FA 密钥过短。".into());
    }
    Ok(cleaned)
}

fn clamp_int(value: Option<f64>, min: u32, max: u32, fallback: u32) -> u32 {
    match value {
        Some(v) if v.is_finite() => {
            let rounded = v.round() as i64;
            if rounded < min as i64 || rounded > max as i64 {
                fallback
            } else {
                rounded as u32
            }
        }
        _ => fallback,
    }
}

fn parse_algorithm(value: Option<&str>) -> String {
    let key: String = value
        .unwrap_or("sha1")
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    match key.as_str() {
        "sha256" => "sha256".into(),
        "sha512" => "sha512".into(),
        _ => "sha1".into(),
    }
}

pub fn parse_totp_input(raw: &str) -> Result<ParsedTotpInput, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("2FA 密钥为空。".into());
    }
    if text.len() > 4096 {
        return Err("2FA 内容过长。".into());
    }
    if text.starts_with("https://") {
        let url = Url::parse(text).map_err(|_| "2FA 链接格式无效。")?;
        if url.host_str() != Some("2fa.fun")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            return Err("请使用 Base32 密钥或 otpauth 链接。".into());
        }
        let mut parts = url
            .query_pairs()
            .filter(|(k, _)| k == "secret" || k == "key")
            .map(|(_, v)| v.into_owned())
            .collect::<Vec<_>>();
        if let Some(value) = url
            .path()
            .strip_prefix("/otp/")
            .or_else(|| url.path().strip_prefix("/2fa/"))
        {
            parts.push(value.to_owned());
        }
        if parts.len() != 1 {
            return Err("链接中未找到唯一的本地密钥，请直接粘贴 Base32。".into());
        }
        return Ok(ParsedTotpInput {
            secret: normalize_base32(&parts[0])?,
            digits: 6,
            period: 30,
            algorithm: "sha1".into(),
            issuer: None,
            label: None,
        });
    }
    if text.to_lowercase().starts_with("otpauth://") {
        let url = Url::parse(text).map_err(|_| "otpauth 链接无效。".to_string())?;
        let host = url.host_str().unwrap_or("").to_lowercase();
        if host != "totp" {
            return Err("仅支持 otpauth://totp 链接。".into());
        }
        let mut secret_param: Option<String> = None;
        let mut digits_param: Option<String> = None;
        let mut period_param: Option<String> = None;
        let mut algorithm_param: Option<String> = None;
        let mut issuer: Option<String> = None;
        for (k, v) in url.query_pairs() {
            match k.as_ref() {
                "secret" => secret_param = Some(v.to_string()),
                "digits" => digits_param = Some(v.to_string()),
                "period" => period_param = Some(v.to_string()),
                "algorithm" => algorithm_param = Some(v.to_string()),
                "issuer" => issuer = Some(v.to_string()),
                _ => {}
            }
        }
        let secret = normalize_base32(secret_param.as_deref().unwrap_or(""))?;
        let digits_num = digits_param.as_deref().and_then(|s| {
            if s.trim().is_empty() {
                None
            } else {
                s.trim().parse::<f64>().ok()
            }
        });
        let period_num = period_param.as_deref().and_then(|s| {
            if s.trim().is_empty() {
                None
            } else {
                s.trim().parse::<f64>().ok()
            }
        });
        let digits = clamp_int(digits_num, 6, 8, 6);
        let period = clamp_int(period_num, 15, 120, 30) as u64;
        let algorithm = parse_algorithm(algorithm_param.as_deref());
        let path = url.path().trim_start_matches('/');
        let label = {
            let d = percent_decode(path);
            if d.is_empty() {
                None
            } else {
                Some(d)
            }
        };
        let issuer = issuer.filter(|s| !s.is_empty());
        return Ok(ParsedTotpInput {
            secret,
            digits,
            period,
            algorithm,
            issuer,
            label,
        });
    }
    Ok(ParsedTotpInput {
        secret: normalize_base32(text)?,
        digits: 6,
        period: 30,
        algorithm: "sha1".into(),
        issuer: None,
        label: None,
    })
}

fn hmac_digest(algorithm: &str, key: &[u8], message: &[u8]) -> Vec<u8> {
    match algorithm {
        "sha256" => {
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac key");
            mac.update(message);
            mac.finalize().into_bytes().to_vec()
        }
        "sha512" => {
            let mut mac = <Hmac<Sha512> as Mac>::new_from_slice(key).expect("hmac key");
            mac.update(message);
            mac.finalize().into_bytes().to_vec()
        }
        _ => {
            let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(key).expect("hmac key");
            mac.update(message);
            mac.finalize().into_bytes().to_vec()
        }
    }
}

fn hotp(key: &[u8], counter: u64, digits: u32, algorithm: &str) -> String {
    let msg = counter.to_be_bytes();
    let digest = hmac_digest(algorithm, key, &msg);
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let binary: u32 = (((digest[offset] & 0x7f) as u32) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);
    let modulo = 10u64.pow(digits);
    format!(
        "{:0width$}",
        (binary as u64) % modulo,
        width = digits as usize
    )
}

pub fn generate_totp(
    secret_or_uri: &str,
    digits_override: Option<u32>,
    period_override: Option<u64>,
    algorithm_override: Option<&str>,
    now_ms: i64,
) -> Result<TotpCodeResult, String> {
    let parsed = parse_totp_input(secret_or_uri)?;
    let digits = digits_override.unwrap_or(parsed.digits);
    let period = period_override.unwrap_or(parsed.period);
    let algorithm = match algorithm_override {
        Some(a) if ["sha1", "sha256", "sha512"].contains(&a) => a.to_string(),
        _ => parsed.algorithm.clone(),
    };
    let epoch_secs = (now_ms as f64 / 1000.0).floor() as i64;
    let epoch = epoch_secs.max(0) as u64;
    let counter = epoch / period;
    let key = base32_decode(&parsed.secret)?;
    let code = hotp(&key, counter, digits, &algorithm);
    let elapsed = epoch % period;
    Ok(TotpCodeResult {
        code,
        remaining_seconds: period - elapsed,
        period,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn parse_link_locally_with_strict_origin() {
        assert_eq!(
            super::parse_totp_input("https://2fa.fun/?secret=JBSWY3DPEHPK3PXP")
                .unwrap()
                .secret,
            "JBSWY3DPEHPK3PXP"
        );
        assert!(
            super::parse_totp_input("https://2fa.fun.invalid/?secret=JBSWY3DPEHPK3PXP").is_err()
        );
    }
    use super::*;

    #[test]
    fn rfc_vector() {
        // RFC 6238 SHA1 test secret "12345678901234567890"
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let out = generate_totp(secret, Some(8), Some(30), Some("sha1"), 59_000).unwrap();
        assert_eq!(out.code, "94287082");
        assert_eq!(out.remaining_seconds, 1);
    }

    #[test]
    fn parses_otpauth() {
        let p = parse_totp_input("otpauth://totp/ACME%20Co:alice@example.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME&digits=8&period=60&algorithm=SHA256").unwrap();
        assert_eq!(p.digits, 8);
        assert_eq!(p.period, 60);
        assert_eq!(p.algorithm, "sha256");
        assert_eq!(p.issuer.as_deref(), Some("ACME"));
        assert_eq!(p.label.as_deref(), Some("ACME Co:alice@example.com"));
    }
}
