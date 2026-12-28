//! Single-instance guard and "bring the existing window to front" helper.
//!
//! Two CodexVault processes must never share one `auth.json`: the switch flow
//! closes/relaunches Codex and rewrites the login file atomically, and a second
//! instance would race it.

#[cfg(windows)]
fn acquire_named(name: &str) -> bool {
    use std::ptr;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let handle = CreateMutexW(ptr::null(), 0, wide.as_ptr());
        if handle.is_null() {
            // Cannot create the mutex: do not block startup on a broken API call.
            return true;
        }
        // Keep the handle open for the whole process lifetime (never CloseHandle).
        GetLastError() != ERROR_ALREADY_EXISTS
    }
}

#[cfg(windows)]
pub fn acquire() -> bool {
    acquire_named("Local\\CodexVault.SingleInstance")
}

#[cfg(windows)]
pub fn focus_existing() {
    use std::ptr;
    use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow, ShowWindow, SW_SHOW};

    let title: Vec<u16> = "CodexVault\0".encode_utf16().collect();
    unsafe {
        let hwnd = FindWindowW(ptr::null(), title.as_ptr());
        if !hwnd.is_null() {
            ShowWindow(hwnd, SW_SHOW);
            SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(not(windows))]
pub fn acquire() -> bool {
    true
}

#[cfg(not(windows))]
pub fn focus_existing() {}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn a_second_instance_detects_the_existing_mutex() {
        let name = format!("Local\\CodexVault.Test-{}", crate::util::new_uuid());
        assert!(super::acquire_named(&name));
        assert!(!super::acquire_named(&name));
    }
}
