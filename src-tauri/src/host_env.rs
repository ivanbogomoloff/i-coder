//! Host facts for the desktop system prompt. Collected once per project open.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;

/// Closed list, in the order the prompt prints installed names.
const CLI_TOOLS: &[&str] = &[
    "rg", "grep", "find", "fd", "curl", "wget", "git", "gh", "docker", "jq", "tar", "unzip",
    "python3", "node", "npm", "pnpm", "yarn", "go", "cargo", "make",
];

const HOME_DIRS: &[&str] = &[
    "go/bin",
    ".cargo/bin",
    ".local/bin",
    ".npm-global/bin",
    ".yarn/bin",
    ".bun/bin",
    ".deno/bin",
    ".pub-cache/bin",
    ".dotnet/tools",
    ".composer/vendor/bin",
    ".config/composer/vendor/bin",
];

const SYSTEM_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/go/bin",
    "/usr/local/bin",
    "/snap/bin",
    "/usr/bin",
    "/bin",
];

#[cfg(windows)]
const WINDOWS_SYSTEM_DIRS: &[&str] = &[
    "C:\\Program Files\\Git\\cmd",
    "C:\\Program Files\\nodejs",
    "C:\\Program Files\\Go\\bin",
    "C:\\Program Files\\Docker\\Docker\\resources\\bin",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostEnvironment {
    pub os: String,
    pub arch: String,
    pub shell: String,
    pub installed_cli: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gid: Option<u32>,
}

#[tauri::command]
pub fn host_environment() -> HostEnvironment {
    collect()
}

fn collect() -> HostEnvironment {
    let dirs = search_dirs();
    HostEnvironment {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        shell: crate::terminal::default_shell(),
        installed_cli: installed_cli(&dirs),
        uid: linux_id(true),
        gid: linux_id(false),
    }
}

fn linux_id(user: bool) -> Option<u32> {
    #[cfg(target_os = "linux")]
    {
        Some(if user {
            unsafe { libc::getuid() }
        } else {
            unsafe { libc::getgid() }
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = user;
        None
    }
}

fn installed_cli(dirs: &[PathBuf]) -> Vec<String> {
    CLI_TOOLS
        .iter()
        .filter(|name| tool_present(name, dirs))
        .map(|name| (*name).to_string())
        .collect()
}

fn tool_present(name: &str, dirs: &[PathBuf]) -> bool {
    if find_binary(name, dirs) {
        return true;
    }
    name == "python3" && find_binary("python", dirs)
}

fn find_binary(name: &str, dirs: &[PathBuf]) -> bool {
    candidate_names(name)
        .iter()
        .any(|candidate| dirs.iter().any(|dir| is_executable(&dir.join(candidate))))
}

fn candidate_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![
            name.to_string(),
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
        ]
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// PATH entries, then the login-shell PATH, then well-known install dirs.
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Some(path) = login_shell_path() {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Some(home) = home_dir() {
        dirs.extend(HOME_DIRS.iter().map(|rel| home.join(rel)));
    }
    dirs.extend(SYSTEM_DIRS.iter().map(PathBuf::from));
    #[cfg(windows)]
    {
        dirs.extend(WINDOWS_SYSTEM_DIRS.iter().map(PathBuf::from));
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            let root = PathBuf::from(&program_files);
            dirs.push(root.join("Docker").join("Docker").join("resources").join("bin"));
            dirs.push(root.join("Git").join("cmd"));
            dirs.push(root.join("nodejs"));
            dirs.push(root.join("Go").join("bin"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let root = PathBuf::from(local);
            dirs.push(root.join("Programs").join("Python"));
            dirs.push(root.join("Microsoft").join("WindowsApps"));
        }
        if let Some(home) = home_dir() {
            dirs.push(home.join("AppData").join("Local").join("Programs").join("Python"));
            dirs.push(home.join("scoop").join("shims"));
        }
    }
    let mut seen = HashSet::new();
    dirs.retain(|dir| !dir.as_os_str().is_empty() && seen.insert(dir.clone()));
    dirs
}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    static CACHE: OnceLock<Option<String>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let shell = crate::terminal::default_shell();
            let child = Command::new(&shell)
                .args(["-l", "-c", "printf %s \"$PATH\""])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            let output = wait_output(child, Duration::from_secs(3))?;
            let path = output.trim().to_string();
            (!path.is_empty()).then_some(path)
        })
        .clone()
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<String> {
    None
}

fn wait_output(mut child: std::process::Child, timeout: Duration) -> Option<String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let out = child.wait_with_output().ok()?;
                return Some(String::from_utf8_lossy(&out.stdout).into_owned());
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    fn write_bin(dir: &Path, name: &str) {
        let path = dir.join(name);
        let mut file = fs::File::create(&path).unwrap();
        file.write_all(b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&path).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&path, perms).unwrap();
        }
    }

    #[test]
    fn finds_binary_in_search_dir() {
        let dir = std::env::temp_dir().join(format!("icoder-host-env-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        write_bin(&dir, "rg");
        assert!(find_binary("rg", &[dir.clone()]));
        assert!(!find_binary("docker", &[dir.clone()]));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn python_counts_as_python3() {
        let dir = std::env::temp_dir().join(format!("icoder-host-env-py-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        write_bin(&dir, "python");
        assert!(tool_present("python3", &[dir.clone()]));
        let found = installed_cli(&[dir.clone()]);
        assert!(found.iter().any(|name| name == "python3"));
        assert!(!found.iter().any(|name| name == "python"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cli_list_keeps_closed_order() {
        let dir = std::env::temp_dir().join(format!("icoder-host-env-ord-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        write_bin(&dir, "git");
        write_bin(&dir, "rg");
        let found = installed_cli(&[dir.clone()]);
        assert_eq!(found, vec!["rg".to_string(), "git".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }
}
