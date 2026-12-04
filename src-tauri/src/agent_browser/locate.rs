use std::path::{Component, Path, PathBuf};

const CHROME_INDEX: &str =
    "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";

const LINUX_NAMES: &[&str] = &[
    "google-chrome-stable",
    "google-chrome",
    "microsoft-edge-stable",
    "microsoft-edge",
    "brave-browser",
    "chromium",
    "chromium-browser",
];

pub fn chrome_platform_key(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("macos", "aarch64") => Some("mac-arm64"),
        ("macos", "x86_64") => Some("mac-x64"),
        ("windows", "x86_64") => Some("win64"),
        ("linux", "x86_64") => Some("linux64"),
        _ => None,
    }
}

pub fn current_platform() -> Option<&'static str> {
    chrome_platform_key(std::env::consts::OS, std::env::consts::ARCH)
}

pub fn testing_binary_rel(platform: &str) -> Option<&'static str> {
    match platform {
        "mac-arm64" => Some(
            "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        ),
        "mac-x64" => Some(
            "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        ),
        "win64" => Some("chrome-win64/chrome.exe"),
        "linux64" => Some("chrome-linux64/chrome"),
        _ => None,
    }
}

pub fn installed_testing(dir: &Path) -> Option<PathBuf> {
    let rel = testing_binary_rel(current_platform()?)?;
    let path = dir.join(rel);
    path.is_file().then_some(path)
}

pub fn chrome_index_url() -> &'static str {
    CHROME_INDEX
}

/// Ссылка на zip только из официального JSON и только с storage.googleapis.com.
pub fn chrome_zip_url(body: &str, platform: &str) -> Result<String, String> {
    let json: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "не удалось разобрать список сборок Chrome".to_string())?;
    let list = json
        .get("channels")
        .and_then(|v| v.get("Stable"))
        .and_then(|v| v.get("downloads"))
        .and_then(|v| v.get("chrome"))
        .and_then(|v| v.as_array())
        .ok_or("нет сборки Chrome для этой системы")?;
    let raw = list
        .iter()
        .find(|item| item.get("platform").and_then(|v| v.as_str()) == Some(platform))
        .and_then(|item| item.get("url").and_then(|v| v.as_str()))
        .ok_or("нет сборки Chrome для этой системы")?;
    let url = tauri::Url::parse(raw).map_err(|_| "некорректная ссылка на Chrome".to_string())?;
    if url.scheme() != "https"
        || url.host_str() != Some("storage.googleapis.com")
        || !url.path().ends_with(".zip")
    {
        return Err("неожиданный адрес сборки Chrome".into());
    }
    Ok(url.to_string())
}

pub fn first_existing(paths: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|path| path.is_file())
}

pub fn macos_candidates(app_dirs: &[PathBuf]) -> Vec<PathBuf> {
    const RELS: &[&str] = &[
        "Google Chrome.app/Contents/MacOS/Google Chrome",
        "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "Brave Browser.app/Contents/MacOS/Brave Browser",
        "Chromium.app/Contents/MacOS/Chromium",
        "Arc.app/Contents/MacOS/Arc",
    ];
    let mut out = Vec::new();
    for rel in RELS {
        for dir in app_dirs {
            out.push(dir.join(rel));
        }
    }
    out
}

pub fn windows_groups(
    program_files: &[PathBuf],
    program_files_x86: &[PathBuf],
    local_app_data: &[PathBuf],
) -> Vec<Vec<PathBuf>> {
    let sets = [program_files, program_files_x86, local_app_data];
    let group = |rel: &str| {
        let mut paths = Vec::new();
        for roots in sets {
            for root in roots {
                paths.push(root.join(rel));
            }
        }
        paths
    };
    vec![
        group("Google/Chrome/Application/chrome.exe"),
        group("Microsoft/Edge/Application/msedge.exe"),
        group("BraveSoftware/Brave-Browser/Application/brave.exe"),
        group("Chromium/Application/chrome.exe"),
        group("Arc/Application/Arc.exe"),
    ]
}

pub fn is_rejected_browser_path(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Normal(name) => {
            let name = name.to_string_lossy();
            name == "snap" || name == "flatpak"
        }
        _ => false,
    })
}

pub fn linux_candidates(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for name in LINUX_NAMES {
        for dir in dirs {
            if is_rejected_browser_path(dir) {
                continue;
            }
            let path = dir.join(name);
            if is_rejected_browser_path(&path) {
                continue;
            }
            out.push(path);
        }
    }
    out
}

pub fn system_browser() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let mut dirs = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join("Applications"));
        }
        return first_existing(macos_candidates(&dirs));
    }
    #[cfg(target_os = "linux")]
    {
        let mut dirs = Vec::new();
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        dirs.push(PathBuf::from("/usr/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/google/chrome"));
        dirs.push(PathBuf::from("/opt/brave.com/brave"));
        return first_existing(linux_candidates(&dirs));
    }
    #[cfg(target_os = "windows")]
    {
        let program_files = env_dirs(&["ProgramFiles", "ProgramW6432"]);
        let program_files_x86 = env_dirs(&["ProgramFiles(x86)"]);
        let local_app_data = env_dirs(&["LOCALAPPDATA"]);
        let groups = windows_groups(&program_files, &program_files_x86, &local_app_data);
        let registry = ["chrome.exe", "msedge.exe", "brave.exe", "", ""];
        for (group, exe) in groups.iter().zip(registry) {
            if let Some(path) = first_existing(group.iter().cloned()) {
                return Some(path);
            }
            if !exe.is_empty() {
                if let Some(path) = registry_app_path(exe) {
                    return Some(path);
                }
            }
        }
        return None;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        None
    }
}

#[cfg(target_os = "windows")]
fn env_dirs(keys: &[&str]) -> Vec<PathBuf> {
    keys.iter()
        .filter_map(|key| std::env::var_os(key).map(PathBuf::from))
        .collect()
}

#[cfg(target_os = "windows")]
fn registry_app_path(exe: &str) -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as i32 as isize;
    const RRF_RT_REG_SZ: u32 = 2;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            hkey: isize,
            sub: *const u16,
            value: *const u16,
            flags: u32,
            typ: *mut u32,
            data: *mut u16,
            len: *mut u32,
        ) -> i32;
    }

    let subkey = format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe}");
    let sub: Vec<u16> = std::ffi::OsStr::new(&subkey)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut buf = vec![0u16; 1024];
        let mut len = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                root,
                sub.as_ptr(),
                std::ptr::null(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                &mut len,
            )
        };
        if status != 0 {
            continue;
        }
        let chars = (len as usize / 2).saturating_sub(1);
        let text = OsString::from_wide(&buf[..chars]);
        let path = PathBuf::from(text);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{
        chrome_platform_key, chrome_zip_url, first_existing, linux_candidates, macos_candidates,
        testing_binary_rel, windows_groups,
    };
    use std::path::{Path, PathBuf};

    fn scratch(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("icoder-browser-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn platform_keys_cover_three_desktops() {
        assert_eq!(chrome_platform_key("macos", "aarch64"), Some("mac-arm64"));
        assert_eq!(chrome_platform_key("macos", "x86_64"), Some("mac-x64"));
        assert_eq!(chrome_platform_key("windows", "x86_64"), Some("win64"));
        assert_eq!(chrome_platform_key("linux", "x86_64"), Some("linux64"));
        assert_eq!(chrome_platform_key("linux", "aarch64"), None);
        assert_eq!(testing_binary_rel("linux64"), Some("chrome-linux64/chrome"));
        assert!(testing_binary_rel("mac-arm64")
            .unwrap()
            .ends_with("Google Chrome for Testing"));
        assert_eq!(testing_binary_rel("win64"), Some("chrome-win64/chrome.exe"));
    }

    #[test]
    fn zip_url_only_from_google_storage() {
        let body = r#"{"channels":{"Stable":{"downloads":{"chrome":[
            {"platform":"linux64","url":"https://storage.googleapis.com/chrome-for-testing-public/1/linux64/chrome-linux64.zip"},
            {"platform":"win64","url":"https://evil.example/chrome.zip"}
        ]}}}}"#;
        let linux = chrome_zip_url(body, "linux64").unwrap();
        assert!(linux.contains("storage.googleapis.com"));
        assert!(chrome_zip_url(body, "win64").is_err());
        assert!(chrome_zip_url(body, "mac-arm64").is_err());
    }

    #[test]
    fn macos_prefers_chrome_in_either_applications_dir() {
        let root = scratch("mac");
        let system = root.join("Applications");
        let home = root.join("Home");
        touch(&home.join("Google Chrome.app/Contents/MacOS/Google Chrome"));
        touch(&system.join("Microsoft Edge.app/Contents/MacOS/Microsoft Edge"));
        let found = first_existing(macos_candidates(&[system, home])).unwrap();
        assert!(found.ends_with("Google Chrome"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn windows_prefers_chrome_over_edge() {
        let root = scratch("win");
        touch(&root.join("Microsoft/Edge/Application/msedge.exe"));
        touch(&root.join("Google/Chrome/Application/chrome.exe"));
        let groups = windows_groups(std::slice::from_ref(&root), &[], &[]);
        let found = first_existing(groups.into_iter().flatten()).unwrap();
        assert_eq!(found.file_name().unwrap(), "chrome.exe");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn linux_skips_snap_and_keeps_product_order() {
        let root = scratch("linux");
        let snap = root.join("snap/bin");
        let usr = root.join("usr/bin");
        let local = root.join("usr/local/bin");
        touch(&snap.join("google-chrome-stable"));
        touch(&usr.join("chromium"));
        touch(&local.join("google-chrome-stable"));
        let found = first_existing(linux_candidates(&[snap, usr, local])).unwrap();
        assert_eq!(found.file_name().unwrap(), "google-chrome-stable");
        assert!(!found.components().any(|c| c.as_os_str() == "snap"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
