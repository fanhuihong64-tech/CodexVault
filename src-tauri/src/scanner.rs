use crate::credential::{describe_payload, parse_auth_json};
use crate::model::{LocalCandidate, ScanPathInfo, ScanResult, StoredAccount};
use crate::util::{date_from_ms, home_dir, now_iso, sha256_hex};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_AUTH_FILE_BYTES: u64 = 1_000_000;

#[derive(Debug, Clone)]
pub struct CandidatePayload {
    pub path: String,
    pub origin: String,
    pub raw: String,
    pub modified_at: Option<String>,
}

fn absolute_path(path: &Path) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())
}

pub fn resolve_codex_locations() -> Vec<(String, String)> {
    let mut locations: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let case_insensitive = cfg!(any(windows, target_os = "macos"));
    let home = home_dir();
    let mut add_file = |file_path: PathBuf, origin: &str| {
        let absolute = absolute_path(&file_path);
        let text = absolute.to_string_lossy().to_string();
        let key = if case_insensitive { text.to_lowercase() } else { text.clone() };
        if seen.insert(key) {
            locations.push((text, origin.to_string()));
        }
    };

    if let Ok(codex_home) = std::env::var("CODEX_HOME") {
        let trimmed = codex_home.trim();
        if !trimmed.is_empty() {
            add_file(PathBuf::from(trimmed).join("auth.json"), "CODEX_HOME");
        }
    }
    add_file(home.join(".codex").join("auth.json"), "用户目录 · Codex CLI");
    add_file(home.join(".config").join("codex").join("auth.json"), "XDG 配置目录");

    if cfg!(windows) {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                add_file(PathBuf::from(&appdata).join("Codex").join("auth.json"), "Codex 桌面应用");
                add_file(PathBuf::from(&appdata).join("OpenAI").join("Codex").join("auth.json"), "Codex 桌面应用");
            }
        }
    } else if cfg!(target_os = "macos") {
        add_file(home.join("Library").join("Application Support").join("Codex").join("auth.json"), "Codex 桌面应用");
        add_file(home.join("Library").join("Application Support").join("OpenAI").join("Codex").join("auth.json"), "Codex 桌面应用");
        locations.push(("钥匙串 · Codex Auth".into(), "macOS 钥匙串".into()));
    }
    locations
}

pub fn codex_scan_paths() -> Vec<String> {
    resolve_codex_locations().into_iter().map(|(p, _)| p).collect()
}

#[derive(Default)]
pub struct LocalScanner {
    pending: HashMap<String, CandidatePayload>,
}

impl LocalScanner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_candidate(&self, id: &str) -> Option<CandidatePayload> {
        self.pending.get(id).cloned()
    }

    fn build_candidate(
        &mut self,
        raw: &str,
        id: &str,
        path: &str,
        origin: &str,
        modified_at: Option<&str>,
        size_bytes: Option<u64>,
        existing: &[StoredAccount],
    ) -> LocalCandidate {
        let mut candidate = LocalCandidate {
            id: id.to_string(),
            path: path.to_string(),
            origin: origin.to_string(),
            modified_at: modified_at.map(|s| s.to_string()),
            size_bytes,
            auth_mode: "oauth".into(),
            status: "invalid".into(),
            ..Default::default()
        };
        let parsed = match parse_auth_json(raw) {
            Ok(p) => p,
            Err(err) => {
                candidate.error = Some(err);
                return candidate;
            }
        };
        let info = describe_payload(&parsed.payload, &parsed.auth_mode);
        let account_id_lower = info.account_id.as_ref().map(|s| s.to_lowercase());
        let email_lower = info.email.as_ref().map(|s| s.to_lowercase());

        let matched: Option<&StoredAccount> = if parsed.auth_mode == "api_key" {
            existing.iter().find(|a| {
                a.auth_mode == "api_key"
                    && a.source_path
                        .as_deref()
                        .map(|sp| sp.eq_ignore_ascii_case(path))
                        .unwrap_or(false)
            })
        } else {
            let by_id = account_id_lower.as_ref().and_then(|needle| {
                existing.iter().find(|a| {
                    a.auth_mode == "oauth"
                        && a.account_id.as_deref().map(|s| s.to_lowercase() == *needle).unwrap_or(false)
                })
            });
            by_id.or_else(|| {
                email_lower.as_ref().and_then(|needle| {
                    existing.iter().find(|a| {
                        a.auth_mode == "oauth"
                            && a.email.as_deref().map(|s| s.to_lowercase() == *needle).unwrap_or(false)
                            && (account_id_lower.is_none() || a.account_id.is_none())
                    })
                })
            })
        };

        candidate.auth_mode = parsed.auth_mode.clone();
        candidate.status = if matched.is_some() { "update".into() } else { "new".into() };
        candidate.email = info.email.clone();
        candidate.name = info.name.clone();
        candidate.account_id = info.account_id.clone();
        candidate.plan_type = info.plan_type.clone();
        candidate.token_expires_at = info.token_expires_at.clone();
        candidate.existing_account_id = matched.map(|a| a.id.clone());

        self.pending.insert(
            id.to_string(),
            CandidatePayload {
                path: path.to_string(),
                origin: origin.to_string(),
                raw: raw.to_string(),
                modified_at: modified_at.map(|s| s.to_string()),
            },
        );
        candidate
    }

    pub fn scan(&mut self, existing: &[StoredAccount]) -> ScanResult {
        self.pending.clear();
        let mut paths: Vec<ScanPathInfo> = Vec::new();
        let mut candidates: Vec<LocalCandidate> = Vec::new();

        for (path, origin) in resolve_codex_locations() {
            let meta = match fs::metadata(&path) {
                Ok(m) => m,
                Err(err) => {
                    let not_found = err.kind() == std::io::ErrorKind::NotFound;
                    if not_found {
                        paths.push(ScanPathInfo {
                            path,
                            origin,
                            exists: false,
                            ..Default::default()
                        });
                    } else {
                        paths.push(ScanPathInfo {
                            path,
                            origin,
                            exists: true,
                            readable: Some(false),
                            note: Some("无法读取文件信息".into()),
                        });
                    }
                    continue;
                }
            };
            if !meta.is_file() {
                paths.push(ScanPathInfo {
                    path,
                    origin,
                    exists: true,
                    readable: Some(false),
                    note: Some("目标不是文件".into()),
                });
                continue;
            }
            if meta.len() > MAX_AUTH_FILE_BYTES {
                paths.push(ScanPathInfo {
                    path,
                    origin,
                    exists: true,
                    readable: Some(false),
                    note: Some("文件超过 1 MB，已跳过".into()),
                });
                continue;
            }
            let raw = match fs::read_to_string(&path) {
                Ok(r) => r,
                Err(_) => {
                    paths.push(ScanPathInfo {
                        path,
                        origin,
                        exists: true,
                        readable: Some(false),
                        note: Some("读取失败，请检查文件权限".into()),
                    });
                    continue;
                }
            };
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| date_from_ms(d.as_millis() as i64));
            paths.push(ScanPathInfo {
                path: path.clone(),
                origin: origin.clone(),
                exists: true,
                readable: Some(true),
                note: None,
            });
            let id = sha256_hex(format!("{}|{}", path, raw).as_bytes())[..24].to_string();
            let candidate = self.build_candidate(
                &raw,
                &id,
                &path,
                &origin,
                modified_at.as_deref(),
                Some(meta.len()),
                existing,
            );
            candidates.push(candidate);
        }

        ScanResult {
            candidates,
            paths,
            scanned_at: now_iso(),
        }
    }
}
