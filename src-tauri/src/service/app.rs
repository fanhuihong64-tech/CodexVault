use super::{environment::sync_user_env_inner, history::load_history};
use crate::fusion::FusionCache;
use crate::maintenance::Maintenance;
use crate::model::CodexCapabilities;
use crate::model::NetworkHistoryEntry;
use crate::scanner::LocalScanner;
use crate::store::VaultStore;
use crate::util;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct AppState {
    pub maintenance: Maintenance,
    pub fusion: Mutex<FusionCache>,
    pub store: Mutex<VaultStore>,
    pub scanner: Mutex<LocalScanner>,
    pub data_dir: PathBuf,
    pub capabilities: Mutex<CodexCapabilities>,
    pub network_history: Mutex<Vec<NetworkHistoryEntry>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        let data_dir = util::data_dir();
        let _ = fs::create_dir_all(data_dir.join("logs"));
        let mut store = VaultStore::new(&data_dir);
        store.load();
        if let Some(mut point) = store
            .resume_point
            .clone()
            .filter(|p| p.status == "executing")
        {
            point.status = "uncertain".into();
            let _ = store.set_resume_point(Some(point));
        }
        let capabilities = CodexCapabilities {
            env_proxy_required: true,
            source: "pending".into(),
            ..Default::default()
        };
        let history = load_history(&data_dir);
        let state = Self {
            maintenance: Maintenance::new(),
            fusion: Mutex::new(FusionCache::load(&data_dir)),
            store: Mutex::new(store),
            scanner: Mutex::new(LocalScanner::new()),
            data_dir,
            capabilities: Mutex::new(capabilities),
            network_history: Mutex::new(history),
        };
        // Keep Start Menu / Store launches of Codex on the same proxy env.
        sync_user_env_inner(&state);
        // Re-apply the autostart entry so it follows the current executable.
        let launch_at_login = state.store.lock().unwrap().settings.launch_at_login;
        let _ = crate::autostart::apply(launch_at_login);
        state
    }
}
