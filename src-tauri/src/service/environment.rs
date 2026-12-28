use super::AppState;
use crate::capabilities;
use crate::model::NetworkUserEnvState;
use crate::netutil;
use std::collections::BTreeMap;
use std::path::PathBuf;

pub(super) fn user_env_state_path(state: &AppState) -> PathBuf {
    state.data_dir.join("logs").join("user-proxy-env.json")
}

pub(super) fn sync_user_env_inner(state: &AppState) {
    let enabled = state.store.lock().unwrap().settings.codex_global_proxy_env;
    let path = user_env_state_path(state);
    if !enabled {
        let _ = netutil::clear_user_proxy_env(&path, false);
        return;
    }
    match netutil::detect_system_proxy() {
        Some(proxy) => {
            let _ = netutil::apply_user_proxy_env(&proxy.url, &path, &proxy.bypass);
        }
        None => {
            let _ = netutil::clear_user_proxy_env(&path, false);
        }
    }
}

pub(crate) fn child_env_for_proxy(
    proxy: Option<&netutil::SystemProxyInfo>,
) -> (BTreeMap<String, String>, bool) {
    match proxy {
        Some(info) => {
            let (env, applied, _) = capabilities::codex_child_env(Some(&info.url), &info.bypass);
            (env, applied)
        }
        None => (std::env::vars().collect(), false),
    }
}

pub(super) fn network_user_env(_state: &AppState) -> NetworkUserEnvState {
    if !cfg!(windows) {
        return NetworkUserEnvState::default();
    }
    let values = netutil::read_user_proxy_env();
    let selected: BTreeMap<String, String> = [
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NODE_USE_ENV_PROXY",
        "NO_PROXY",
    ]
    .iter()
    .filter_map(|k| values.get(*k).map(|v| (k.to_string(), v.clone())))
    .collect();
    NetworkUserEnvState {
        supported: true,
        applied: selected
            .get("NODE_USE_ENV_PROXY")
            .map(|s| s == "1")
            .unwrap_or(false)
            && selected
                .get("HTTPS_PROXY")
                .map(|s| !s.is_empty())
                .unwrap_or(false),
        values: selected,
    }
}
