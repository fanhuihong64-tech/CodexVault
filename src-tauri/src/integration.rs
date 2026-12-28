//! Local Codex adapters. Only explicitly selected config and model metadata
//! crosses IPC. Never forward TOML, auth, environment, prompts or tool arguments.
use crate::{capabilities, codex_home, model::CodexConfigProfile};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    config: CodexConfigProfile,
    features: Vec<String>,
    plugins: Vec<String>,
    skills: Vec<String>,
    models: Vec<ModelInfo>,
    model_updated: Option<String>,
    cli: Option<String>,
    requests: Vec<String>,
    notifications: Vec<String>,
    databases: Vec<String>,
    storage: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelInfo {
    slug: String,
    context: Option<u64>,
    reasoning: Vec<String>,
    inputs: Vec<String>,
    search: bool,
}

pub fn config(home: &Path) -> CodexConfigProfile {
    read_config(home).config
}

fn read_config(home: &Path) -> Inventory {
    let path = home.join("config.toml");
    let mut inv = Inventory::default();
    let profile = &mut inv.config;
    profile.path = path.display().to_string();
    let Ok(text) = fs::read_to_string(&path) else {
        profile.warnings.push("未读取到 config.toml".into());
        return inv;
    };
    profile.present = true;
    let Ok(table) = toml::from_str::<toml::Table>(&text) else {
        profile
            .warnings
            .push("配置格式有误，请在 Codex 中检查。".into());
        return inv;
    };
    let string = |key: &str| table.get(key)?.as_str().map(str::to_owned);
    profile.model = string("model");
    profile.reasoning_effort = string("model_reasoning_effort");
    profile.sandbox_mode = string("sandbox_mode");
    profile.approval_policy = string("approval_policy");
    profile.model_provider = string("model_provider");
    profile.service_tier = string("service_tier");
    profile.model_verbosity = string("model_verbosity");
    inv.storage = string("cli_auth_credentials_store");
    let section = |key: &str| {
        table
            .get(key)
            .and_then(toml::Value::as_table)
            .into_iter()
            .flatten()
    };
    profile.mcp_servers = section("mcp_servers").map(|(k, _)| k.clone()).collect();
    inv.plugins = section("plugins")
        .filter(|(_, v)| v.get("enabled").and_then(toml::Value::as_bool) == Some(true))
        .map(|(k, _)| k.clone())
        .collect();
    inv.features = section("features")
        .filter(|(_, v)| v.as_bool() == Some(true))
        .map(|(k, _)| k.clone())
        .collect();
    profile.plugin_count = inv.plugins.len() as u32;
    profile.marketplace_count = section("marketplaces").count() as u32;
    if profile.approval_policy.as_deref() == Some("never")
        && profile.sandbox_mode.as_deref() == Some("danger-full-access")
    {
        profile
            .warnings
            .push("完全访问且免审批，请仅使用可信工作目录。".into());
    }
    if profile
        .model_provider
        .as_deref()
        .is_some_and(|v| !v.eq_ignore_ascii_case("openai"))
    {
        profile
            .warnings
            .push("自定义提供方可能使用独立额度。".into());
    }
    if matches!(
        inv.storage.as_deref(),
        Some("keyring" | "auto" | "ephemeral")
    ) {
        profile
            .warnings
            .push("凭证可能保存在系统钥匙串或内存中，文件切换可能无效。".into());
    }
    inv
}

fn json_file(path: &Path) -> Option<Value> {
    if fs::metadata(path).ok()?.len() > 32 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
fn strings(v: &Value, key: &str) -> Vec<String> {
    v[key]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            item.as_str()
                .or_else(|| item["effort"].as_str())
                .map(str::to_owned)
        })
        .collect()
}
fn local_inventory(home: &Path) -> Inventory {
    let mut inv = read_config(home);
    if let Some(cache) = json_file(&home.join("models_cache.json")) {
        inv.model_updated = cache["fetched_at"].as_str().map(str::to_owned);
        inv.models = cache["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                if m["visibility"] == "hide" {
                    return None;
                }
                Some(ModelInfo {
                    slug: m["slug"].as_str()?.to_string(),
                    context: m["context_window"].as_u64(),
                    reasoning: strings(m, "supported_reasoning_levels"),
                    inputs: strings(m, "input_modalities"),
                    search: m["supports_search_tool"].as_bool().unwrap_or(false),
                })
            })
            .take(128)
            .collect();
    }
    for folder in ["skills", "skills/.system"] {
        for entry in fs::read_dir(home.join(folder))
            .into_iter()
            .flatten()
            .flatten()
        {
            if entry.path().join("SKILL.md").is_file() {
                inv.skills
                    .push(entry.file_name().to_string_lossy().to_string());
            }
        }
    }
    inv.skills.sort();
    for prefix in [
        "state",
        "logs",
        "thread_history",
        "goals",
        "queue",
        "turn_metadata",
        "memories_v2",
    ] {
        if let Some(db) = codex_home::database(home, prefix) {
            inv.databases
                .push(db.file_name().unwrap().to_string_lossy().to_string());
        }
    }
    inv
}

fn methods(schema: &Value) -> Vec<String> {
    let mut names: Vec<_> = ["oneOf", "anyOf"]
        .iter()
        .flat_map(|k| schema[*k].as_array().into_iter().flatten())
        .filter_map(|item| {
            let method = &item["properties"]["method"];
            method["enum"]
                .get(0)
                .or_else(|| method.get("const"))?
                .as_str()
                .map(str::to_owned)
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

struct SchemaDir(PathBuf);
impl Drop for SchemaDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// Run the bundled CLI only, with fixed arguments. Generate its protocol without
// starting an agent, opening a port, or accessing the user's account.
async fn probe(inv: &mut Inventory, core: &Path) {
    let run = |args: Vec<String>| async move {
        let mut cmd = tokio::process::Command::new(core);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let output = tokio::time::timeout(
            Duration::from_secs(10),
            cmd.args(args)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .ok()?
        .ok()?;
        output.status.success().then_some(output.stdout)
    };
    let Some(version) = run(vec!["--version".into()]).await else {
        return;
    };
    inv.cli = Some(String::from_utf8_lossy(&version).trim().to_string());
    let path = std::env::temp_dir().join(format!("cv-schema-{}", uuid::Uuid::new_v4()));
    if fs::create_dir(&path).is_err() {
        return;
    }
    let dir = SchemaDir(path);
    if run(vec![
        "app-server".into(),
        "generate-json-schema".into(),
        "--out".into(),
        dir.0.display().to_string(),
    ])
    .await
    .is_none()
    {
        return;
    }
    for (file, out) in [
        ("ClientRequest.json", &mut inv.requests),
        ("ServerNotification.json", &mut inv.notifications),
    ] {
        if let Some(schema) = json_file(&dir.0.join(file)) {
            *out = methods(&schema)
        }
    }
}

#[tauri::command]
pub async fn codex_inventory() -> Result<Inventory, String> {
    let (mut inventory, core) = tauri::async_runtime::spawn_blocking(|| {
        let home = codex_home::resolve_shared_codex_home();
        (local_inventory(&home), capabilities::installed_core())
    })
    .await
    .map_err(|_| "无法读取本机配置".to_string())?;
    if let Some(core) = core {
        probe(&mut inventory, &core).await;
    }
    Ok(inventory)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inventory_projects_safe_fields_only() {
        let root = SchemaDir(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir_all(root.0.join("skills/example")).unwrap();
        fs::write(root.0.join("skills/example/SKILL.md"), "sensitive").unwrap();
        fs::write(root.0.join("config.toml"),"model='alpha'\n[features]\nx=true\ny=false\n[mcp_servers.'a.b'.env]\nKEY='sensitive'\n[plugins.p]\nenabled=true # note").unwrap();
        fs::write(root.0.join("models_cache.json"),r#"{"models":[{"slug":"m","description":"sensitive","supported_reasoning_levels":[{"effort":"high"}]}]}"#).unwrap();
        let inv = local_inventory(&root.0);
        assert_eq!(inv.config.mcp_servers, ["a.b"]);
        assert_eq!(inv.models[0].reasoning, ["high"]);
        assert_eq!(inv.features, ["x"]);
        assert_eq!(inv.plugins, ["p"]);
        assert_eq!(inv.skills, ["example"]);
        assert!(!serde_json::to_string(&inv).unwrap().contains("sensitive"));
    }
    #[test]
    fn supports_both_schema_shapes() {
        assert_eq!(
            methods(
                &serde_json::json!({"oneOf":[{"properties":{"method":{"enum":["model/list"]}}}],"anyOf":[{"properties":{"method":{"const":"skills/list"}}}]})
            ),
            ["model/list", "skills/list"]
        );
    }
    #[tokio::test]
    #[ignore = "requires installed desktop Codex"]
    async fn installed_protocol() {
        let inventory = codex_inventory().await.unwrap();
        println!(
            "{:?} requests={} events={} models={}",
            inventory.cli,
            inventory.requests.len(),
            inventory.notifications.len(),
            inventory.models.len()
        );
        assert!(inventory
            .requests
            .iter()
            .any(|m| m == "account/rateLimits/read"));
        assert!(inventory
            .notifications
            .iter()
            .any(|m| m == "turn/completed"));
    }
}
