//! The Windows shell caches icons by path. Keep the installed EXE and AppUserModelID
//! stable, but use an installer-owned, versioned ICO for every existing shortcut.
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use windows::core::{w, Interface, Result, GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_UserPinned, IShellLinkW, SHChangeNotify,
    SHGetKnownFolderPath, SetCurrentProcessExplicitAppUserModelID, ShellLink, KF_FLAG_DEFAULT,
    SHCNE_UPDATEITEM, SHCNF_FLUSHNOWAIT, SHCNF_PATHW, SLGP_RAWPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, LoadImageW, SendMessageW, ICON_BIG, IMAGE_ICON, LR_SHARED, SM_CXICON,
    SM_CYICON, WM_SETICON,
};

const ICON: &str = concat!("icons/CodexVault-", env!("CARGO_PKG_VERSION"), ".ico");
const EXE: &str = "codex-vault.exe";
const LINK: &str = "CodexVault.lnk";

pub fn identify() {
    // Must match the ID written by Tauri's NSIS template.
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(w!("com.codexvault.desktop"));
    }
}

pub fn set_taskbar_icon(hwnd: HWND) {
    // Tao sets ICON_SMALL from the window icon. Supply ICON_BIG separately, using
    // the same resource group embedded in the EXE. Windows owns LR_SHARED handles.
    unsafe {
        let Ok(module) = GetModuleHandleW(None) else {
            return;
        };
        let id = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;
        if let Ok(icon) = LoadImageW(
            Some(module.into()),
            PCWSTR(id as usize as *const u16),
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            LR_SHARED,
        ) {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(icon.0 as isize)),
            );
        }
    }
}

struct Apartment;
impl Apartment {
    fn open() -> Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn known_folder(id: &GUID) -> Result<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None)?;
        let path = OsString::from_wide(raw.as_wide());
        CoTaskMemFree(Some(raw.0.cast()));
        Ok(path.into())
    }
}

fn notify(path: &Path) {
    let wide = HSTRING::from(path.as_os_str());
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
            Some(wide.as_ptr().cast()),
            None,
        );
    }
}

fn from_buffer(buf: &[u16]) -> PathBuf {
    let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    OsString::from_wide(&buf[..len]).into()
}

fn same(a: &Path, b: &Path) -> bool {
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

fn installed_icon(exe: &Path) -> Option<PathBuf> {
    let root = exe.parent()?;
    if !exe.file_name()?.eq_ignore_ascii_case(EXE) || !root.join("uninstall.exe").is_file() {
        return None;
    }
    let icon = root.join(ICON.replace('/', "\\"));
    use sha2::{Digest, Sha256};
    let bytes = std::fs::metadata(&icon).ok()?.len();
    if bytes > 2 * 1024 * 1024 {
        return None;
    }
    let hash = Sha256::digest(std::fs::read(&icon).ok()?);
    (format!("{hash:x}") == env!("VAULT_ICON_SHA256")).then_some(icon)
}

fn managed_icon(current: &Path, target: &Path, root: &Path) -> bool {
    if current.as_os_str().is_empty() || same(current, target) {
        return true;
    }
    let in_icons = current
        .parent()
        .is_some_and(|dir| same(dir, &root.join("icons")));
    let Some(name) = current.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let name = name.to_ascii_lowercase();
    let versioned = name
        .strip_prefix("codexvault-")
        .and_then(|s| s.strip_suffix(".ico"))
        .is_some_and(|version| {
            let mut numbers = version.split('.');
            (0..3).all(|_| {
                numbers
                    .next()
                    .is_some_and(|part| part.parse::<u32>().is_ok())
            }) && numbers.next().is_none()
        });
    (in_icons && (name == "icon.ico" || versioned))
        || (current.parent().is_some_and(|dir| same(dir, root))
            && matches!(name.as_str(), "codexvault.ico" | "icon.ico"))
}

fn repair(path: &Path, exe: &Path, icon: &Path) -> Result<bool> {
    if !path.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return Ok(false);
    }
    let root = exe.parent().expect("installed exe has a directory");
    let filename = HSTRING::from(path.as_os_str());
    // Edit the existing ShellLink in place. Recreating it would discard arguments,
    // hotkeys and extended properties such as System.AppUserModel.ID.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        file.Load(&filename, STGM_READWRITE)?;
        let mut buf = vec![0u16; 32768];
        link.GetPath(&mut buf, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
        let target = from_buffer(&buf);
        let legacy = same(&target, &root.join("CodexVault.exe")) && !target.exists();
        if !same(&target, exe) && !legacy {
            return Ok(false);
        }
        let mut index = 0;
        buf.fill(0);
        link.GetIconLocation(&mut buf, &mut index)?;
        let old_icon = from_buffer(&buf);
        let replace =
            managed_icon(&old_icon, &target, root) && (!same(&old_icon, icon) || index != 0);
        if !legacy && !replace {
            return Ok(false);
        }
        if legacy {
            link.SetPath(&HSTRING::from(exe.as_os_str()))?;
        }
        if replace {
            link.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
        }
        file.Save(&filename, true)?;
    }
    notify(path);
    Ok(true)
}

pub fn refresh(install: bool) -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    // A portable download or dev build must never claim installed shortcuts.
    let Some(icon) = installed_icon(&exe) else {
        return !install;
    };
    let Ok(_apartment) = Apartment::open() else {
        return false;
    };
    let mut success = true;
    for (id, subdir) in [
        (FOLDERID_Desktop, ""),
        (FOLDERID_Programs, ""),
        (FOLDERID_Programs, "CodexVault"),
        (FOLDERID_UserPinned, "TaskBar"),
    ] {
        let Ok(dir) = known_folder(&id) else { continue };
        let path = dir.join(subdir).join(LINK);
        if let Err(error) = repair(&path, &exe, &icon) {
            eprintln!("CodexVault: shortcut refresh failed: {error}");
            success = false;
        }
    }
    if install {
        notify(&icon);
        notify(&exe);
    }
    success
}
#[cfg(test)]
#[path = "shell_icons_tests.rs"]
mod tests;
