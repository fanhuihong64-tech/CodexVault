use super::*;
use std::fs;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("CodexVault 图标 {}", crate::util::new_uuid()));
        fs::create_dir_all(root.join("icons")).unwrap();
        Self(root)
    }
    fn exe(&self) -> PathBuf {
        self.0.join(EXE)
    }
    fn icon(&self) -> PathBuf {
        self.0.join(ICON.replace('/', "\\"))
    }
    fn path(&self) -> PathBuf {
        self.0.join(LINK)
    }
    fn repair(&self) -> bool {
        repair(&self.path(), &self.exe(), &self.icon()).unwrap()
    }
    fn create(&self, target: &Path, icon: Option<&Path>) {
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(&HSTRING::from(target.as_os_str())).unwrap();
            link.SetArguments(w!("--autostart")).unwrap();
            link.SetDescription(w!("保留原有说明")).unwrap();
            if let Some(path) = icon {
                link.SetIconLocation(&HSTRING::from(path.as_os_str()), 0)
                    .unwrap();
            }
            let file: IPersistFile = link.cast().unwrap();
            file.Save(&HSTRING::from(self.path().as_os_str()), true)
                .unwrap();
        }
    }
    fn verify(&self) {
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let file: IPersistFile = link.cast().unwrap();
            file.Load(&HSTRING::from(self.path().as_os_str()), STGM_READWRITE)
                .unwrap();
            let mut buf = [0; 1024];
            let mut index = -1;
            link.GetPath(&mut buf, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
                .unwrap();
            assert!(same(&from_buffer(&buf), &self.exe()));
            link.GetIconLocation(&mut buf, &mut index).unwrap();
            assert!(same(&from_buffer(&buf), &self.icon()));
            assert_eq!(index, 0);
            link.GetArguments(&mut buf).unwrap();
            assert_eq!(from_buffer(&buf), Path::new("--autostart"));
            link.GetDescription(&mut buf).unwrap();
            assert_eq!(from_buffer(&buf), Path::new("保留原有说明"));
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn upgrades_real_shell_links_and_is_idempotent() {
    let _apartment = Apartment::open().unwrap();
    let f = Fixture::new();
    assert!(!f.repair());
    assert!(!f.path().exists());
    for (target, icon) in [
        (f.exe(), None),
        (f.exe(), Some(f.exe())),
        (
            f.exe(),
            Some(f.0.join("icons").join("CodexVault-2.5.1.ico")),
        ),
        (f.0.join("CodexVault.exe"), None),
    ] {
        f.create(&target, icon.as_deref());
        assert!(f.repair(), "{target:?} {icon:?}");
        f.verify();
        let first = fs::read(f.path()).unwrap();
        assert!(!f.repair());
        assert_eq!(first, fs::read(f.path()).unwrap());
    }
}

#[test]
fn never_claims_foreign_links_or_custom_artwork() {
    let _apartment = Apartment::open().unwrap();
    let f = Fixture::new();
    for (target, icon) in [
        (f.0.join("other.exe"), None),
        (f.0.join("other").join(EXE), None),
        (
            f.exe(),
            Some(f.0.join("icons").join("CodexVault-custom.ico")),
        ),
        (f.exe(), Some(f.0.join("mine.ico"))),
    ] {
        f.create(&target, icon.as_deref());
        let before = fs::read(f.path()).unwrap();
        assert!(!f.repair());
        assert_eq!(before, fs::read(f.path()).unwrap());
    }
}

#[test]
fn only_installed_build_with_matching_icon_is_eligible() {
    let f = Fixture::new();
    fs::write(f.icon(), include_bytes!("../icons/icon.ico")).unwrap();
    assert_eq!(installed_icon(&f.exe()), None);
    fs::write(f.0.join("uninstall.exe"), []).unwrap();
    assert_eq!(installed_icon(&f.exe()), Some(f.icon()));
    assert_eq!(installed_icon(&f.0.join("other.exe")), None);
    fs::write(f.icon(), b"truncated").unwrap();
    assert_eq!(installed_icon(&f.exe()), None);
}

#[test]
fn real_window_has_a_taskbar_icon_from_the_exe() {
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, WM_GETICON, WS_POPUP,
    };
    // Exercise the production code on an invisible native window. No vault or
    // already-running CodexVault process is opened by this test.
    unsafe {
        let hwnd = CreateWindowExW(
            Default::default(),
            w!("STATIC"),
            w!("Vault icon test"),
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let big_icon = || SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_BIG as usize)), None).0;
        let before = big_icon();
        set_taskbar_icon(hwnd);
        let after = big_icon();
        DestroyWindow(hwnd).unwrap();
        assert_eq!(before, 0);
        assert_ne!(after, 0);
    }
}
