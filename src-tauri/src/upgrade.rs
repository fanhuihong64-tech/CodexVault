//! Request an idle shutdown. Pre-2.8 versions use Windows Restart Manager
//! for one verified PID and start time, without force or process-tree kills.
use std::{os::windows::ffi::OsStringExt, path::Path, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, WAIT_OBJECT_0},
    System::{RemoteDesktop::ProcessIdToSessionId, RestartManager::*, Threading::*},
};
fn event_name(pid: u32) -> Vec<u16> {
    format!("Local\\CodexVault.Upgrade.{pid}\0")
        .encode_utf16()
        .collect()
}
pub(crate) fn requested() -> bool {
    // SAFETY: a successful OpenEvent owns exactly one handle.
    unsafe {
        let event = OpenEventW(0x100000, 0, event_name(std::process::id()).as_ptr());
        if event.is_null() {
            return false;
        }
        CloseHandle(event);
        true
    }
}
fn legacy_idle() -> bool {
    let path = crate::util::data_dir().join("vault.json");
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes).is_ok_and(|v| {
            !matches!(
                v.pointer("/resumePoint/status").and_then(|s| s.as_str()),
                Some("queued" | "executing")
            )
        }),
        Err(err) => err.kind() == std::io::ErrorKind::NotFound,
    }
}
fn legacy_close(process: RM_UNIQUE_PROCESS) -> bool {
    if !legacy_idle() {
        return false;
    }
    let mut key = [0u16; 33];
    let mut session = 0;
    // SAFETY: register only the validated process, never a file or service.
    unsafe {
        if RmStartSession(&mut session, 0, key.as_mut_ptr()) != 0 {
            return false;
        }
        let ok = RmRegisterResources(session, 0, ptr::null(), 1, &process, 0, ptr::null()) == 0
            && RmShutdown(session, 0, None) == 0;
        RmEndSession(session);
        ok
    }
}
fn verified(pid: u32, expected: &Path, legacy: bool) -> Option<bool> {
    let mut image = vec![0u16; 32768];
    let mut n = image.len() as u32;
    // SAFETY: all buffers live through the calls. PID, creation time, session
    // and full path are checked before sending any shutdown request.
    unsafe {
        let (mut ours, mut theirs) = (0, 0);
        if ProcessIdToSessionId(std::process::id(), &mut ours) == 0
            || ProcessIdToSessionId(pid, &mut theirs) == 0
            || ours != theirs
        {
            return None;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | 0x100000, 0, pid);
        if h.is_null() {
            return None;
        }
        let result = (|| {
            if QueryFullProcessImageNameW(h, 0, image.as_mut_ptr(), &mut n) == 0 {
                return None;
            }
            let path = std::ffi::OsString::from_wide(&image[..n as usize]);
            if std::fs::canonicalize(&path).ok()? != expected {
                return None;
            }
            let mut t = [std::mem::zeroed::<FILETIME>(); 4];
            if GetProcessTimes(h, &mut t[0], &mut t[1], &mut t[2], &mut t[3]) == 0 {
                return None;
            }
            if legacy {
                if !legacy_close(RM_UNIQUE_PROCESS {
                    dwProcessId: pid,
                    ProcessStartTime: t[0],
                }) {
                    return Some(false);
                }
                return Some(WaitForSingleObject(h, 10000) == WAIT_OBJECT_0);
            }
            let event = CreateEventW(ptr::null(), 1, 1, event_name(pid).as_ptr());
            if event.is_null() {
                return Some(false);
            }
            let exited = WaitForSingleObject(h, 30000) == WAIT_OBJECT_0;
            CloseHandle(event);
            Some(exited)
        })();
        CloseHandle(h);
        result
    }
}
pub(crate) fn request(target: &Path, legacy: bool) -> bool {
    let Ok(path) = target.canonicalize() else {
        return false;
    };
    if !path
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("codex-vault.exe"))
    {
        return false;
    }
    let Ok(rows) = crate::process::tasklist_processes() else {
        return false;
    };
    rows.into_iter()
        .filter(|(name, pid)| {
            *pid != std::process::id() && name.eq_ignore_ascii_case("codex-vault.exe")
        })
        .find_map(|(_, pid)| verified(pid, &path, legacy))
        .unwrap_or(false)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn event_is_scoped_to_the_requesting_installer_lifetime() {
        let name = event_name(std::process::id());
        assert!(!requested());
        unsafe {
            let event = CreateEventW(ptr::null(), 1, 1, name.as_ptr());
            assert!(!event.is_null() && requested());
            CloseHandle(event);
        }
        assert!(!requested());
        assert!(!request(&std::env::current_exe().unwrap(), false));
    }
}
