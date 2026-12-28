//! "开机启动" via the per-user Windows `Run` registry key. Other platforms are
//! a no-op so the setting stays portable.

#[cfg(windows)]
pub fn apply(enabled: bool) -> Result<(), String> {
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if enabled {
        let exe = std::env::current_exe().map_err(|err| format!("无法定位程序路径：{err}"))?;
        let value = format!("\"{}\" --autostart", exe.display());
        crate::netutil::run_reg(&["add", KEY, "/v", "CodexVault", "/t", "REG_SZ", "/d", &value, "/f"])
            .map(|_| ())
            .map_err(|err| format!("写入开机启动项失败：{err}"))
    } else {
        // Deleting a missing value exits non-zero; removing an absent entry is success.
        let _ = crate::netutil::run_reg(&["delete", KEY, "/v", "CodexVault", "/f"]);
        Ok(())
    }
}

#[cfg(not(windows))]
pub fn apply(_enabled: bool) -> Result<(), String> {
    Ok(())
}
