//! Local openai-oauth process for the Codex (ChatGPT) BYOK provider.
//! Tokens stay on disk: commands report session state, never the token values.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

const DEFAULT_PORT: u16 = 10531;
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const PROXY_READY_TIMEOUT: Duration = Duration::from_secs(120);
const BAK_SUFFIX: &str = ".icoder-bak";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum SessionKind {
    Missing,
    Empty,
    Expired,
    Live,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexOAuthStatus {
    npx_available: bool,
    session: SessionKind,
    auth_path: String,
    proxy_ready: bool,
}

struct Runtime {
    login: Option<Child>,
    proxy: Option<Child>,
}

impl Runtime {
    fn reap(&mut self) {
        reap_child(&mut self.login);
        reap_child(&mut self.proxy);
    }
}

static RUNTIME: Mutex<Runtime> = Mutex::new(Runtime {
    login: None,
    proxy: None,
});

fn lock_runtime() -> std::sync::MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(|err| err.into_inner())
}

fn reap_child(slot: &mut Option<Child>) {
    if let Some(child) = slot.as_mut() {
        if matches!(child.try_wait(), Ok(Some(_))) {
            *slot = None;
        }
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn default_auth_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(codex_home) = std::env::var_os("CODEX_HOME") {
        if !codex_home.is_empty() {
            out.push(PathBuf::from(codex_home).join("auth.json"));
        }
    }
    if let Some(home) = home_dir() {
        out.push(home.join(".codex").join("auth.json"));
    }
    out
}

fn resolve_auth_path(oauth_file: Option<&str>) -> Result<PathBuf, String> {
    if let Some(raw) = oauth_file.map(str::trim).filter(|value| !value.is_empty()) {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err("oauth_path_invalid".into());
        }
        return Ok(path);
    }
    let candidates = default_auth_candidates();
    for path in &candidates {
        if path.is_file() {
            return Ok(path.clone());
        }
    }
    candidates
        .into_iter()
        .next()
        .ok_or_else(|| "oauth_path_invalid".into())
}

fn parse_base_url(base_url: &str) -> Result<(String, u16), String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .ok_or_else(|| "proxy_failed".to_string())?;
    let hostport = without_scheme.split('/').next().unwrap_or("");
    let (host, port) = if let Some((host, port)) = hostport.rsplit_once(':') {
        let port: u16 = port.parse().map_err(|_| "proxy_failed".to_string())?;
        (host.to_string(), port)
    } else {
        (hostport.to_string(), DEFAULT_PORT)
    };
    if host != "127.0.0.1" && host != "localhost" && host != "::1" {
        return Err("proxy_failed".into());
    }
    Ok((if host == "localhost" { "127.0.0.1".into() } else { host }, port))
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut padded = input.replace('-', "+").replace('_', "/");
    while padded.len() % 4 != 0 {
        padded.push('=');
    }
    base64::Engine::decode(&base64::engine::general_purpose::STANDARD, padded).ok()
}

fn jwt_exp(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let bytes = decode_base64url(payload)?;
    let json: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    json.get("exp")?.as_i64()
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn token_field<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

fn nested_tokens(root: &serde_json::Value) -> &serde_json::Value {
    root.get("tokens").unwrap_or(root)
}

fn expires_at(root: &serde_json::Value, access: Option<&str>) -> Option<i64> {
    if let Some(raw) = root.get("expires_at").or_else(|| nested_tokens(root).get("expires_at")) {
        if let Some(n) = raw.as_i64() {
            return Some(if n > 1_000_000_000_000 { n / 1000 } else { n });
        }
        if let Some(s) = raw.as_str() {
            if let Ok(n) = s.parse::<i64>() {
                return Some(if n > 1_000_000_000_000 { n / 1000 } else { n });
            }
        }
    }
    access.and_then(jwt_exp)
}

fn inspect_auth_file(path: &Path) -> SessionKind {
    if !path.is_file() {
        return SessionKind::Missing;
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return SessionKind::Empty;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
        return SessionKind::Empty;
    };
    let tokens = nested_tokens(&json);
    let access = token_field(tokens, "access_token").or_else(|| token_field(&json, "access_token"));
    let refresh = token_field(tokens, "refresh_token").or_else(|| token_field(&json, "refresh_token"));
    if access.is_none() && refresh.is_none() {
        return SessionKind::Empty;
    }
    if refresh.is_some() {
        return SessionKind::Live;
    }
    match expires_at(&json, access) {
        Some(exp) if exp <= unix_now() + 30 => SessionKind::Expired,
        _ => SessionKind::Live,
    }
}

fn needs_login(kind: SessionKind, force: bool) -> bool {
    force || matches!(kind, SessionKind::Missing | SessionKind::Empty | SessionKind::Expired)
}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    static CACHE: OnceLock<Option<String>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let output = Command::new(shell)
                .args(["-l", "-c", "printf %s \"$PATH\""])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()
                .ok()?;
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            (!path.is_empty()).then_some(path)
        })
        .clone()
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<String> {
    None
}

fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Some(path) = login_shell_path() {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Some(home) = home_dir() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
    }
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs.push(PathBuf::from("/usr/local/bin"));
    dirs.push(PathBuf::from("/usr/bin"));
    #[cfg(windows)]
    {
        dirs.push(PathBuf::from(r"C:\Program Files\nodejs"));
    }
    dirs
}

fn find_npx() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["npx.cmd", "npx.exe", "npx"]
    } else {
        &["npx"]
    };
    for dir in search_dirs() {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn apply_path(cmd: &mut Command) {
    let mut paths = search_dirs();
    if let Some(current) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&current));
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        cmd.env("PATH", joined);
    }
}

fn redact_oauth_log(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    if lower.contains("access_token")
        || lower.contains("refresh_token")
        || lower.contains("id_token")
        || lower.contains("authorization")
        || lower.contains("bearer ")
    {
        return "[redacted]".into();
    }
    line.to_string()
}

fn drain_oauth_pipe<R: Read + Send + 'static>(pipe: R, stream: &'static str) {
    thread::spawn(move || {
        let reader = BufReader::new(pipe);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            eprintln!("openai-oauth {stream}: {}", redact_oauth_log(trimmed));
        }
    });
}

fn attach_oauth_logs(child: &mut Child) {
    if let Some(stdout) = child.stdout.take() {
        drain_oauth_pipe::<ChildStdout>(stdout, "stdout");
    }
    if let Some(stderr) = child.stderr.take() {
        drain_oauth_pipe::<ChildStderr>(stderr, "stderr");
    }
}

fn spawn_npx(args: &[&str], log_requests: bool) -> Result<Child, String> {
    let npx = find_npx().ok_or_else(|| "node_missing".to_string())?;
    let mut cmd = Command::new(npx);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if log_requests {
        cmd.env("CODEX_OPENAI_SERVER_LOG_REQUESTS", "1");
    }
    apply_path(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|_| "node_missing".to_string())?;
    attach_oauth_logs(&mut child);
    Ok(child)
}

fn kill_child(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as i32;
        unsafe {
            libc::killpg(pid, libc::SIGTERM);
        }
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(2) {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        unsafe {
            libc::killpg(pid, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn proxy_ready(host: &str, port: u16) -> bool {
    let addr = format!("{host}:{port}");
    let Ok(mut addrs) = addr.to_socket_addrs() else {
        return false;
    };
    let Some(target) = addrs.next() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&target, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));
    let req = format!("GET /v1/models HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    match stream.read(&mut buf) {
        Ok(n) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.contains(" 200") || head.contains(" 401")
        }
        _ => false,
    }
}

fn wait_proxy(host: &str, port: u16, child: &mut Child) -> Result<(), String> {
    let started = Instant::now();
    while started.elapsed() < PROXY_READY_TIMEOUT {
        if proxy_ready(host, port) {
            return Ok(());
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return Err("proxy_failed".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err("proxy_failed".into())
}

fn wait_login() -> Result<(), String> {
    let started = Instant::now();
    loop {
        let mut runtime = lock_runtime();
        let Some(child) = runtime.login.as_mut() else {
            return Err("login_cancelled".into());
        };
        match child.try_wait() {
            Ok(Some(status)) => {
                runtime.login = None;
                if status.success() {
                    return Ok(());
                }
                return Err("login_failed".into());
            }
            Ok(None) => {
                if started.elapsed() >= LOGIN_TIMEOUT {
                    if let Some(mut child) = runtime.login.take() {
                        kill_child(&mut child);
                    }
                    return Err("login_timeout".into());
                }
            }
            Err(_) => {
                runtime.login = None;
                return Err("login_failed".into());
            }
        }
        drop(runtime);
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn backup_path(path: &Path) -> PathBuf {
    let mut raw = path.as_os_str().to_os_string();
    raw.push(BAK_SUFFIX);
    PathBuf::from(raw)
}

fn stash_auth_file(path: &Path) -> Result<Option<PathBuf>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let bak = backup_path(path);
    let _ = std::fs::remove_file(&bak);
    std::fs::rename(path, &bak).map_err(|_| "login_failed".to_string())?;
    Ok(Some(bak))
}

fn restore_auth_file(path: &Path, bak: Option<&Path>) {
    let Some(bak) = bak else {
        return;
    };
    if path.is_file() {
        let _ = std::fs::remove_file(bak);
        return;
    }
    let _ = std::fs::rename(bak, path);
}

fn run_login(oauth_file: Option<&str>, force: bool) -> Result<(), String> {
    let path = resolve_auth_path(oauth_file)?;
    let kind = inspect_auth_file(&path);
    if !needs_login(kind, force) {
        return Ok(());
    }
    {
        let mut runtime = lock_runtime();
        runtime.reap();
        if runtime.login.is_some() {
            return Err("login_failed".into());
        }
    }
    let bak = if path.is_file() {
        stash_auth_file(&path)?
    } else {
        None
    };
    let path_str = path.to_string_lossy().into_owned();
    let args = ["--yes", "openai-oauth", "login", "--oauth-file", path_str.as_str()];
    let child = match spawn_npx(&args, false) {
        Ok(child) => child,
        Err(err) => {
            restore_auth_file(&path, bak.as_deref());
            return Err(err);
        }
    };
    {
        let mut runtime = lock_runtime();
        runtime.login = Some(child);
    }
    let result = wait_login();
    match result {
        Ok(()) => {
            if inspect_auth_file(&path) == SessionKind::Live
                || inspect_auth_file(&path) == SessionKind::Expired
            {
                if let Some(bak) = bak {
                    let _ = std::fs::remove_file(bak);
                }
                Ok(())
            } else {
                restore_auth_file(&path, bak.as_deref());
                Err("login_failed".into())
            }
        }
        Err(err) => {
            restore_auth_file(&path, bak.as_deref());
            Err(err)
        }
    }
}

fn start_proxy(oauth_file: Option<&str>, host: &str, port: u16) -> Result<(), String> {
    if proxy_ready(host, port) {
        return Ok(());
    }
    {
        let mut runtime = lock_runtime();
        runtime.reap();
        if let Some(child) = runtime.proxy.as_mut() {
            if wait_proxy(host, port, child).is_ok() {
                return Ok(());
            }
        }
    }
    let port_str = port.to_string();
    let host_owned = host.to_string();
    let path = resolve_auth_path(oauth_file)?;
    let path_str = path.to_string_lossy().into_owned();
    let args = [
        "--yes",
        "openai-oauth",
        "--host",
        host_owned.as_str(),
        "--port",
        port_str.as_str(),
        "--oauth-file",
        path_str.as_str(),
    ];
    let mut child = spawn_npx(&args, true)?;
    if let Err(err) = wait_proxy(host, port, &mut child) {
        kill_child(&mut child);
        return Err(err);
    }
    let mut runtime = lock_runtime();
    if let Some(mut old) = runtime.proxy.take() {
        kill_child(&mut old);
    }
    runtime.proxy = Some(child);
    Ok(())
}

fn ensure_sync(oauth_file: Option<String>, base_url: String, force_login: bool) -> Result<(), String> {
    if find_npx().is_none() {
        return Err("node_missing".into());
    }
    let (host, port) = parse_base_url(&base_url)?;
    let path = resolve_auth_path(oauth_file.as_deref())?;
    let kind = inspect_auth_file(&path);
    if needs_login(kind, force_login) {
        run_login(oauth_file.as_deref(), force_login)?;
    }
    start_proxy(oauth_file.as_deref(), &host, port)
}

#[tauri::command]
pub async fn codex_oauth_status(
    oauth_file: Option<String>,
    base_url: String,
) -> Result<CodexOAuthStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_auth_path(oauth_file.as_deref())?;
        let (host, port) = parse_base_url(&base_url).unwrap_or_else(|_| ("127.0.0.1".into(), DEFAULT_PORT));
        Ok(CodexOAuthStatus {
            npx_available: find_npx().is_some(),
            session: inspect_auth_file(&path),
            auth_path: path.to_string_lossy().into_owned(),
            proxy_ready: proxy_ready(&host, port),
        })
    })
    .await
    .map_err(|_| "proxy_failed".to_string())?
}

#[tauri::command]
pub async fn codex_oauth_login(oauth_file: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_login(oauth_file.as_deref(), true))
        .await
        .map_err(|_| "login_failed".to_string())?
}

#[tauri::command]
pub async fn codex_oauth_ensure(
    oauth_file: Option<String>,
    base_url: String,
    force_login: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_sync(oauth_file, base_url, force_login.unwrap_or(false))
    })
    .await
    .map_err(|_| "proxy_failed".to_string())?
}

pub fn shutdown_all() {
    let mut runtime = lock_runtime();
    if let Some(mut child) = runtime.login.take() {
        kill_child(&mut child);
    }
    if let Some(mut child) = runtime.proxy.take() {
        kill_child(&mut child);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_live_refresh_session() {
        let dir = std::env::temp_dir().join(format!("icoder-codex-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("auth.json");
        fs::write(
            &path,
            r#"{"tokens":{"access_token":"aaa","refresh_token":"rrr"}}"#,
        )
        .unwrap();
        assert_eq!(inspect_auth_file(&path), SessionKind::Live);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_file_is_missing() {
        let path = std::env::temp_dir().join("icoder-codex-missing-auth.json");
        let _ = fs::remove_file(&path);
        assert_eq!(inspect_auth_file(&path), SessionKind::Missing);
    }

    #[test]
    fn rejects_relative_oauth_path() {
        assert_eq!(
            resolve_auth_path(Some("auth.json")).unwrap_err(),
            "oauth_path_invalid"
        );
    }

    #[test]
    fn redacts_token_lines_from_oauth_logs() {
        assert_eq!(redact_oauth_log("chat_request model=gpt-5.4"), "chat_request model=gpt-5.4");
        assert_eq!(redact_oauth_log("Authorization: Bearer abc"), "[redacted]");
        assert_eq!(redact_oauth_log("refresh_token=rrr"), "[redacted]");
    }

    #[test]
    fn parses_loopback_base_url() {
        assert_eq!(
            parse_base_url("http://127.0.0.1:10531/v1").unwrap(),
            ("127.0.0.1".into(), 10531)
        );
        assert!(parse_base_url("http://example.com:10531/v1").is_err());
    }

    #[test]
    fn default_auth_file_is_inspectable_when_present() {
        let path = resolve_auth_path(None).expect("default auth path");
        if !path.is_file() {
            return;
        }
        let kind = inspect_auth_file(&path);
        assert_ne!(kind, SessionKind::Missing);
    }

    #[test]
    #[ignore]
    fn live_ensure_starts_proxy_and_shutdown_stops_it() {
        if find_npx().is_none() {
            return;
        }
        let path = resolve_auth_path(None).expect("default auth path");
        if inspect_auth_file(&path) != SessionKind::Live {
            return;
        }
        if proxy_ready("127.0.0.1", DEFAULT_PORT) {
            return;
        }
        ensure_sync(None, "http://127.0.0.1:10531/v1".into(), false).expect("ensure");
        assert!(proxy_ready("127.0.0.1", DEFAULT_PORT));
        shutdown_all();
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(3) {
            if !proxy_ready("127.0.0.1", DEFAULT_PORT) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("openai-oauth still listening after shutdown");
    }
}
