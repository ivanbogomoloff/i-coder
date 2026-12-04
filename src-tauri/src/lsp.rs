//! Language servers for the desktop editor.
//!
//! The webview never names an executable to run. It sends a registry key (`go`, `runtime:node`)
//! and Rust resolves the path from its own registry, which is filled by one of three ways:
//! - `lsp_install`: downloads an artifact from the backend manifest into `app_data_dir()/lsp/`
//!   (sha256-checked, unpacked, chmod +x, quarantine removed on macOS);
//! - `lsp_detect` + `lsp_probe`: a binary found in PATH (or picked in a file dialog) that answers `initialize`;
//! - nothing else. Binaries are never bundled into the installer.
//!
//! A running server speaks JSON-RPC over stdio with `Content-Length` framing. Rust parses stdout
//! and emits one `lsp-message` event per body; `lsp_send` frames bodies going to stdin.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::http::HttpState;

const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_ARTIFACT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const VERSION_TIMEOUT: Duration = Duration::from_secs(2);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
const REGISTRY_FILE: &str = "registry.json";

/// Executables that can serve a registry key, preferred first. Used by `lsp_detect` and `lsp_probe`.
struct Candidate {
    name: &'static str,
    args: &'static [&'static str],
}

fn candidates(key: &str) -> &'static [Candidate] {
    match key {
        "go" => &[Candidate { name: "gopls", args: &[] }],
        "typescript" => &[Candidate { name: "typescript-language-server", args: &["--stdio"] }],
        "python" => &[
            Candidate { name: "pyright-langserver", args: &["--stdio"] },
            Candidate { name: "basedpyright-langserver", args: &["--stdio"] },
        ],
        "rust" => &[Candidate { name: "rust-analyzer", args: &[] }],
        "php" => &[Candidate { name: "intelephense", args: &["--stdio"] }],
        "laravel" => &[Candidate { name: "laravel-lsp", args: &[] }],
        "java" => &[Candidate { name: "jdtls", args: &[] }],
        "cpp" => &[Candidate { name: "clangd", args: &[] }],
        "csharp" => &[
            Candidate { name: "csharp-ls", args: &[] },
            Candidate { name: "OmniSharp", args: &["-lsp"] },
        ],
        "kotlin" => &[Candidate { name: "kotlin-language-server", args: &[] }],
        "dart" => &[Candidate { name: "dart", args: &["language-server", "--protocol=lsp"] }],
        "bsl" => &[Candidate { name: "bsl-language-server", args: &[] }],
        "ruby" => &[Candidate { name: "ruby-lsp", args: &[] }],
        "lua" => &[Candidate { name: "lua-language-server", args: &[] }],
        "scala" => &[Candidate { name: "metals", args: &[] }],
        "zig" => &[Candidate { name: "zls", args: &[] }],
        "shell" => &[Candidate { name: "bash-language-server", args: &["start"] }],
        "html" => &[Candidate { name: "vscode-html-language-server", args: &["--stdio"] }],
        "css" => &[Candidate { name: "vscode-css-language-server", args: &["--stdio"] }],
        "json" => &[Candidate { name: "vscode-json-language-server", args: &["--stdio"] }],
        "markdown" => &[Candidate { name: "marksman", args: &["server"] }],
        "vue" => &[Candidate { name: "vue-language-server", args: &["--stdio"] }],
        "svelte" => &[Candidate { name: "svelteserver", args: &["--stdio"] }],
        "sql" => &[Candidate { name: "sqls", args: &[] }],
        "xml" => &[Candidate { name: "lemminx", args: &[] }],
        "yaml" => &[Candidate { name: "yaml-language-server", args: &["--stdio"] }],
        "dockerfile" => &[Candidate { name: "docker-langserver", args: &["--stdio"] }],
        "runtime:node" => &[Candidate { name: "node", args: &[] }],
        "runtime:java" => &[Candidate { name: "java", args: &[] }],
        _ => &[],
    }
}

/// Extra directories searched after PATH. Covers GUI launches on macOS where PATH is minimal.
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

/// Environment passed to servers. Everything else is dropped so a server does not inherit secrets.
const ENV_ALLOW: &[&str] = &[
    "HOME",
    "USER",
    "USERNAME",
    "USERPROFILE",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "APPDATA",
    "LOCALAPPDATA",
    "GOPATH",
    "GOMODCACHE",
    "GOCACHE",
    "GOROOT",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "JAVA_HOME",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct RegistryEntry {
    pub key: String,
    pub path: String,
    pub version: String,
    /// Runtime key the executable runs through (`runtime:node`), or None for a native binary.
    #[serde(default)]
    pub runtime: Option<String>,
    /// Arguments placed before the LSP protocol flags, for example `--stdio`.
    #[serde(default)]
    pub args: Vec<String>,
}

pub struct Session {
    token: u64,
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct LspState {
    root: Mutex<Option<PathBuf>>,
    registry: Mutex<HashMap<String, RegistryEntry>>,
    sessions: Mutex<HashMap<String, Session>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Paths the user could have chosen: from `lsp_detect` and `lsp_pick_binary`. `lsp_probe` accepts only these.
    offered: Mutex<HashMap<String, Vec<PathBuf>>>,
    next_token: AtomicU64,
}

fn lock<T>(m: &Mutex<T>) -> Result<MutexGuard<'_, T>, String> {
    m.lock().map_err(|_| "Внутренняя ошибка LSP".to_string())
}

fn io_err(err: io::Error) -> String {
    format!("Ошибка файловой системы: {err}")
}

impl LspState {
    fn root(&self) -> Result<PathBuf, String> {
        lock(&self.root)?
            .clone()
            .ok_or_else(|| "LSP не инициализирован".to_string())
    }

    fn persist(&self) -> Result<(), String> {
        let root = self.root()?;
        let mut entries: Vec<RegistryEntry> = lock(&self.registry)?.values().cloned().collect();
        entries.sort_by(|a, b| a.key.cmp(&b.key));
        let text = serde_json::to_string_pretty(&entries).map_err(|e| e.to_string())?;
        let path = root.join(REGISTRY_FILE);
        let tmp = root.join(format!("{REGISTRY_FILE}.tmp"));
        fs::write(&tmp, text).map_err(io_err)?;
        fs::rename(&tmp, &path).map_err(io_err)
    }

    fn offer(&self, key: &str, paths: &[PathBuf]) -> Result<(), String> {
        let mut offered = lock(&self.offered)?;
        let list = offered.entry(key.to_string()).or_default();
        for path in paths {
            if !list.contains(path) {
                list.push(path.clone());
            }
        }
        Ok(())
    }
}

fn load_registry(path: &Path) -> HashMap<String, RegistryEntry> {
    let Ok(text) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    let entries: Vec<RegistryEntry> = serde_json::from_str(&text).unwrap_or_default();
    entries
        .into_iter()
        .filter(|e| valid_key(&e.key) && Path::new(&e.path).is_absolute())
        .map(|e| (e.key.clone(), e))
        .collect()
}

/// Called once from `setup`: creates `app_data_dir()/lsp/` and loads the registry.
pub fn init(app: &AppHandle) -> Result<(), String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("lsp");
    fs::create_dir_all(&root).map_err(io_err)?;
    let registry = load_registry(&root.join(REGISTRY_FILE));
    let state = app.state::<LspState>();
    *lock(&state.root)? = Some(root);
    *lock(&state.registry)? = registry;
    Ok(())
}

/// Stops every running server. Called on app exit.
pub fn shutdown_all(app: &AppHandle) {
    let state = app.state::<LspState>();
    let sessions: Vec<Session> = match state.sessions.lock() {
        Ok(mut map) => map.drain().map(|(_, s)| s).collect(),
        Err(_) => Vec::new(),
    };
    for session in sessions {
        shutdown_session(session);
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 40
        && key
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | ':'))
}

fn valid_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && !version.starts_with('.')
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
}

/// `runtime:node` -> `runtimes/node`; `go` -> `go`. The version directory sits below that.
fn install_base(root: &Path, key: &str) -> PathBuf {
    match key.strip_prefix("runtime:") {
        Some(name) => root.join("runtimes").join(name),
        None => root.join(key),
    }
}

fn install_dir(root: &Path, key: &str, version: &str) -> PathBuf {
    install_base(root, key).join(version)
}

/// Maps a relative path from the manifest onto `base`. Rejects absolute paths and `..`.
fn resolve_inside(base: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel.is_empty() || rel_path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err("Некорректный путь к файлу сервера".into());
    }
    Ok(base.join(rel_path))
}

fn platform_name(os: &str, arch: &str) -> String {
    let os = match os {
        "macos" => "darwin",
        "windows" => "windows",
        other => other,
    };
    let arch = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{os}-{arch}")
}

#[tauri::command]
pub fn lsp_platform() -> String {
    platform_name(std::env::consts::OS, std::env::consts::ARCH)
}

// ---------------------------------------------------------------------------
// Framing: `Content-Length: N\r\n\r\n<body>`
// ---------------------------------------------------------------------------

fn encode_frame(body: &str) -> Vec<u8> {
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend_from_slice(body.as_bytes());
    out
}

/// Reads one framed message. `Ok(None)` means clean EOF before a new header.
fn read_frame<R: BufRead>(reader: &mut R) -> Result<Option<Vec<u8>>, String> {
    let mut length: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if read == 0 {
            return if length.is_none() {
                Ok(None)
            } else {
                Err("Поток LSP оборван посреди заголовка".into())
            };
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                let parsed = value
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| "Некорректный Content-Length".to_string())?;
                length = Some(parsed);
            }
        }
    }
    let len = length.ok_or_else(|| "В сообщении LSP нет Content-Length".to_string())?;
    if len > MAX_FRAME_BYTES {
        return Err("Слишком большое сообщение LSP".into());
    }
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body).map_err(|e| e.to_string())?;
    Ok(Some(body))
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    static CACHE: OnceLock<Option<String>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let shell = std::env::var("SHELL")
                .ok()
                .filter(|s| Path::new(s).is_absolute())
                .unwrap_or_else(|| "/bin/sh".to_string());
            let child = Command::new(&shell)
                .args(["-l", "-c", "printf %s \"$PATH\""])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            let output = wait_output(child, Duration::from_secs(3))?;
            let path = output.stdout.trim().to_string();
            (!path.is_empty()).then_some(path)
        })
        .clone()
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<String> {
    None
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// PATH entries, then the login-shell PATH, then well-known install dirs. Duplicates removed.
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
    let mut seen = HashSet::new();
    dirs.retain(|d| !d.as_os_str().is_empty() && seen.insert(d.clone()));
    dirs
}

/// PATH string passed to servers: the same directories, so a server can find its own helpers.
fn server_path() -> String {
    static CACHE: OnceLock<String> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            std::env::join_paths(search_dirs())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default()
        })
        .clone()
}

fn server_command(program: &Path, args: &[String]) -> Command {
    let mut cmd = Command::new(program);
    cmd.args(args);
    cmd.env_clear();
    for name in ENV_ALLOW {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("PATH", server_path());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: do not open a console for the server.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Scrubbed environment used for LSP and MCP child processes. Callers may add env afterwards.
pub(crate) fn isolated_server_command(program: &str, args: &[String]) -> Command {
    server_command(Path::new(program), args)
}

struct Output {
    stdout: String,
    stderr: String,
}

/// Waits for a child with a deadline. Kills it on timeout.
fn wait_output(mut child: Child, timeout: Duration) -> Option<Output> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let out = child.wait_with_output().ok()?;
                return Some(Output {
                    stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
                    stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
                });
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return None,
        }
    }
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        .chars()
        .take(120)
        .collect()
}

/// Version string from `--version` (or the subcommand given). Empty string when the tool prints nothing.
fn version_of(program: &Path, args: &[&str]) -> Option<String> {
    let owned: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let child = server_command(program, &owned)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let output = wait_output(child, VERSION_TIMEOUT)?;
    let line = first_line(&output.stdout);
    Some(if line.is_empty() {
        first_line(&output.stderr)
    } else {
        line
    })
}

fn version_args(key: &str, name: &str) -> &'static [&'static str] {
    if key == "runtime:java" {
        &["-version"]
    } else if name == "gopls" {
        &["version"]
    } else {
        &["--version"]
    }
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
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

fn file_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
            name.to_string(),
        ]
    } else {
        vec![name.to_string()]
    }
}

/// Executables with the given name in the search dirs. Earlier dirs win.
fn find_named(name: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for dir in search_dirs() {
        for file in file_names(name) {
            let path = dir.join(&file);
            if is_executable(&path) && !found.contains(&path) {
                found.push(path);
            }
        }
    }
    found
}

fn stem_matches(path: &Path, name: &str) -> bool {
    path.file_stem()
        .map(|s| s.to_string_lossy().eq_ignore_ascii_case(name))
        .unwrap_or(false)
}

/// Arguments for a binary chosen by the user: the known candidate's args if the name matches, else none.
fn default_args_for(key: &str, path: &Path) -> Vec<String> {
    candidates(key)
        .iter()
        .find(|c| stem_matches(path, c.name))
        .map(|c| c.args.iter().map(|a| a.to_string()).collect())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Detect / probe / pick
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct DetectedBinary {
    pub path: String,
    /// Empty when the binary has no version flag or it did not answer within 2 seconds.
    pub version: String,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct ProbeResult {
    pub ok: bool,
    pub version: String,
    pub error: String,
}

impl ProbeResult {
    fn fail(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            version: String::new(),
            error: error.into(),
        }
    }
}

fn detect_blocking(key: &str) -> Vec<DetectedBinary> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for cand in candidates(key) {
        for path in find_named(cand.name) {
            let canon = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if !seen.insert(canon) {
                continue;
            }
            let version = version_of(&path, version_args(key, cand.name)).unwrap_or_default();
            out.push(DetectedBinary {
                path: path.to_string_lossy().into_owned(),
                version,
            });
        }
    }
    out
}

/// Searches PATH (and the login-shell PATH on macOS) for the key's servers.
#[tauri::command]
pub async fn lsp_detect(app: AppHandle, key: String) -> Result<Vec<DetectedBinary>, String> {
    if !valid_key(&key) {
        return Err("Неизвестный сервер".into());
    }
    let worker_key = key.clone();
    let found = tauri::async_runtime::spawn_blocking(move || detect_blocking(&worker_key))
        .await
        .map_err(|e| e.to_string())?;
    let offered: Vec<PathBuf> = found.iter().map(|d| PathBuf::from(&d.path)).collect();
    app.state::<LspState>().offer(&key, &offered)?;
    Ok(found)
}

/// Native file dialog. The picked path is remembered; `lsp_probe` accepts only remembered paths.
#[tauri::command]
pub async fn lsp_pick_binary(app: AppHandle, key: String) -> Result<Option<String>, String> {
    if !valid_key(&key) {
        return Err("Неизвестный сервер".into());
    }
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Выберите исполняемый файл LSP-сервера")
            .blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let state = app.state::<LspState>();
    state.offer(&key, std::slice::from_ref(&path))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Blocking handshake: `initialize` -> response -> `shutdown` -> `exit`. Returns the server's reported version.
fn handshake(program: &Path, args: &[String], root: &Path, timeout: Duration) -> Result<String, String> {
    let mut child = server_command(program, args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Не удалось запустить сервер: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("Нет stdin у сервера")?;
    let stdout = child.stdout.take().ok_or("Нет stdout у сервера")?;

    let root_uri = format!("file://{}", root.to_string_lossy());
    let initialize = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "processId": serde_json::Value::Null,
            "rootUri": root_uri,
            "capabilities": {},
            "clientInfo": { "name": "i-coder" }
        }
    });
    let (tx, rx) = mpsc::channel::<Result<serde_json::Value, String>>();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_frame(&mut reader) {
                Ok(Some(body)) => {
                    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&body) else {
                        continue;
                    };
                    if value.get("id") == Some(&serde_json::json!(1)) {
                        let _ = tx.send(Ok(value));
                        return;
                    }
                }
                Ok(None) | Err(_) => {
                    let _ = tx.send(Err("Сервер закрыл соединение без ответа".into()));
                    return;
                }
            }
        }
    });

    let sent = stdin
        .write_all(&encode_frame(&initialize.to_string()))
        .and_then(|_| stdin.flush());
    if let Err(err) = sent {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Сервер не принял запрос: {err}"));
    }

    let reply = rx.recv_timeout(timeout);
    let shutdown = serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "shutdown" });
    let exit = serde_json::json!({ "jsonrpc": "2.0", "method": "exit" });
    let _ = stdin.write_all(&encode_frame(&shutdown.to_string()));
    let _ = stdin.write_all(&encode_frame(&exit.to_string()));
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();

    let value = match reply {
        Ok(Ok(value)) => value,
        Ok(Err(message)) => return Err(message),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            return Err(format!(
                "Сервер не ответил на initialize за {} секунд",
                timeout.as_secs()
            ))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            return Err("Сервер завершился без ответа".into())
        }
    };
    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("неизвестная ошибка");
        return Err(format!("Сервер вернул ошибку: {message}"));
    }
    let version = value
        .pointer("/result/serverInfo/version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(120)
        .collect();
    Ok(version)
}

/// `lsp_probe` may run a binary only if the user picked it (or PATH detection offered it),
/// or if it is the path already stored for this key: that entry came from an install from the
/// manifest or from an earlier successful probe. Installed servers must stay checkable after a restart,
/// when the in-memory `offered` list is empty.
fn probe_allowed(offered: &[PathBuf], registered: Option<&str>, exe: &Path) -> bool {
    if offered.iter().any(|p| p == exe) {
        return true;
    }
    registered.is_some_and(|path| Path::new(path) == exe)
}

fn probe_blocking(app: &AppHandle, key: &str, path: &str) -> ProbeResult {
    let exe = PathBuf::from(path);
    let state = app.state::<LspState>();
    let registered = lock(&state.registry)
        .map(|reg| reg.get(key).map(|e| e.path.clone()))
        .unwrap_or(None);
    let offered = lock(&state.offered)
        .map(|offered| offered.get(key).cloned().unwrap_or_default())
        .unwrap_or_default();
    if !probe_allowed(&offered, registered.as_deref(), &exe) {
        return ProbeResult::fail("Сначала выберите файл через диалог или найдите его в PATH");
    }
    if !is_executable(&exe) {
        return ProbeResult::fail("Файл не найден или не является исполняемым");
    }
    let previous = lock(&state.registry)
        .ok()
        .and_then(|reg| reg.get(key).filter(|e| e.path == path).cloned());

    let version = if key.starts_with("runtime:") {
        let name = key.trim_start_matches("runtime:");
        match version_of(&exe, version_args(key, name)) {
            Some(v) => Ok(v),
            None => Err("Рантайм не ответил на --version".to_string()),
        }
    } else {
        let args = previous
            .as_ref()
            .map(|e| e.args.clone())
            .unwrap_or_else(|| default_args_for(key, &exe));
        // laravel-lsp answers initialize only when the root is a Laravel project.
        // The probe has no project, so a handshake in the temp directory always fails.
        if key == "laravel" {
            match version_of(&exe, &["--version"]) {
                Some(v) if !v.is_empty() => Ok(v),
                _ => Err("Сервер не ответил на --version".to_string()),
            }
        } else {
            handshake(&exe, &args, &std::env::temp_dir(), PROBE_TIMEOUT)
        }
    };

    match version {
        Ok(version) => {
            let entry = match previous {
                Some(prev) => RegistryEntry { version: version.clone(), ..prev },
                None => RegistryEntry {
                    key: key.to_string(),
                    path: path.to_string(),
                    version: version.clone(),
                    runtime: None,
                    args: default_args_for(key, &exe),
                },
            };
            let stored = lock(&state.registry).map(|mut reg| {
                reg.insert(key.to_string(), entry);
            });
            if let Err(err) = stored.and_then(|_| state.persist()) {
                return ProbeResult::fail(err);
            }
            ProbeResult {
                ok: true,
                version,
                error: String::new(),
            }
        }
        Err(err) => ProbeResult::fail(err),
    }
}

/// Starts the binary and runs the protocol handshake (or `--version` for runtimes). On success it becomes the registry entry.
#[tauri::command]
pub async fn lsp_probe(app: AppHandle, key: String, path: String) -> Result<ProbeResult, String> {
    if !valid_key(&key) {
        return Ok(ProbeResult::fail("Неизвестный сервер"));
    }
    let worker = app.clone();
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&worker, &key, &path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lsp_registry_get(
    app: AppHandle,
    key: String,
) -> Result<Option<RegistryEntry>, String> {
    if !valid_key(&key) {
        return Ok(None);
    }
    let state = app.state::<LspState>();
    let entry = lock(&state.registry)?.get(&key).cloned();
    Ok(entry.filter(|e| is_executable(Path::new(&e.path))))
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InstallArtifact {
    pub key: String,
    pub version: String,
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub runtime: Option<String>,
    /// `tar.gz`, `zip` or `file` from the manifest. The URL ends with the id, so the path alone is not enough.
    #[serde(default)]
    pub format: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct InstallResult {
    pub key: String,
    pub version: String,
    pub path: String,
}

#[derive(Serialize, Clone)]
struct InstallProgress {
    key: String,
    received: u64,
    total: u64,
}

fn validate_artifact(a: &InstallArtifact) -> Result<(), String> {
    if !valid_key(&a.key) {
        return Err("Неизвестный сервер".into());
    }
    if !valid_version(&a.version) {
        return Err("Некорректная версия артефакта".into());
    }
    if a.sha256.len() != 64 || !a.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Некорректная контрольная сумма".into());
    }
    if let Some(runtime) = &a.runtime {
        if !valid_key(runtime) || !runtime.starts_with("runtime:") {
            return Err("Некорректный рантайм".into());
        }
    }
    resolve_inside(Path::new("."), &a.command).map(|_| ())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn emit_progress(app: &AppHandle, key: &str, received: u64, total: u64) {
    let _ = app.emit(
        "lsp-install-progress",
        InstallProgress {
            key: key.to_string(),
            received,
            total,
        },
    );
}

/// Streams the artifact to `dest` and returns its sha256. Uses the desktop cookie session.
async fn download(
    app: &AppHandle,
    url: &str,
    dest: &Path,
    key: &str,
    expected: u64,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "Некорректная ссылка на сервер".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("Некорректная ссылка на сервер".into());
    }
    let (client, cookie) = {
        let http_state = app.state::<HttpState>();
        (http_state.follow_client(), http_state.cookie_header(&parsed))
    };
    let mut request = client.get(parsed.clone());
    if let Some(cookie) = cookie {
        request = request.header(reqwest::header::COOKIE, cookie);
    }
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("Не удалось скачать сервер: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Загрузка сервера отклонена: {}", response.status()));
    }
    let total = response.content_length().unwrap_or(expected);
    let mut file = fs::File::create(dest).map_err(io_err)?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut last_emit: Option<Instant> = None;
    emit_progress(app, key, 0, total);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("Загрузка отменена".into());
        }
        let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| format!("Обрыв загрузки: {e}"))?
        else {
            break;
        };
        received += chunk.len() as u64;
        if received > MAX_ARTIFACT_BYTES {
            return Err("Файл сервера слишком большой".into());
        }
        hasher.update(&chunk);
        file.write_all(&chunk).map_err(io_err)?;
        if last_emit.map_or(true, |t| t.elapsed() >= Duration::from_millis(150)) {
            emit_progress(app, key, received, total.max(received));
            last_emit = Some(Instant::now());
        }
    }
    file.flush().map_err(io_err)?;
    emit_progress(app, key, received, total.max(received));
    Ok(hex(hasher.finalize().as_slice()))
}

fn apply_mode(path: &Path, mode: u32) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
    }
}

fn extract_zip(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(archive).map_err(io_err)?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("Архив повреждён: {e}"))?;
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|e| format!("Архив повреждён: {e}"))?;
        let Some(rel) = entry.enclosed_name() else {
            return Err("Архив содержит небезопасный путь".into());
        };
        let out = dest.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(io_err)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(io_err)?;
        }
        let mut target = fs::File::create(&out).map_err(io_err)?;
        io::copy(&mut entry, &mut target).map_err(io_err)?;
        drop(target);
        if let Some(mode) = entry.unix_mode() {
            apply_mode(&out, mode & 0o777);
        }
    }
    Ok(())
}

fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(archive).map_err(io_err)?;
    let gz = flate2::read::GzDecoder::new(file);
    let mut tar = tar::Archive::new(gz);
    tar.set_preserve_permissions(true);
    tar.unpack(dest)
        .map_err(|e| format!("Архив повреждён: {e}"))
}

#[derive(Debug, PartialEq, Eq)]
enum ArchiveKind {
    Zip,
    TarGz,
    Single,
}

/// Unpack mode: the manifest `format` wins. Without it (older entries) the URL path extension decides.
fn archive_kind(format: Option<&str>, url_path: &str) -> ArchiveKind {
    let format = format.map(|f| f.to_ascii_lowercase());
    match format.as_deref() {
        Some("zip") => return ArchiveKind::Zip,
        Some("tar.gz") => return ArchiveKind::TarGz,
        Some("file") => return ArchiveKind::Single,
        _ => {}
    }
    if url_path.ends_with(".zip") {
        ArchiveKind::Zip
    } else if url_path.ends_with(".tar.gz") || url_path.ends_with(".tgz") {
        ArchiveKind::TarGz
    } else {
        ArchiveKind::Single
    }
}

/// A single downloaded file (no archive): it becomes the command at `command`.
fn place_single(archive: &Path, dest: &Path, command: &str) -> Result<(), String> {
    let target = resolve_inside(dest, command)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    fs::rename(archive, &target).map_err(io_err)
}

#[cfg(target_os = "macos")]
fn clear_quarantine(dir: &Path) {
    // Unsigned downloads get blocked by Gatekeeper otherwise.
    let _ = Command::new("xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(target_os = "macos"))]
fn clear_quarantine(_dir: &Path) {}

async fn install_inner(
    app: &AppHandle,
    a: &InstallArtifact,
    root: &Path,
    cancel: &AtomicBool,
) -> Result<InstallResult, String> {
    let final_dir = install_dir(root, &a.key, &a.version);
    let parent = final_dir
        .parent()
        .ok_or("Некорректный каталог установки")?
        .to_path_buf();
    fs::create_dir_all(&parent).map_err(io_err)?;
    let staging = parent.join(format!(".{}.partial", a.version));
    let _ = fs::remove_dir_all(&staging);
    let unpacked = staging.join("unpacked");
    fs::create_dir_all(&unpacked).map_err(io_err)?;
    let archive = staging.join("download");

    let outcome: Result<(), String> = async {
        let digest = download(app, &a.url, &archive, &a.key, a.size, cancel).await?;
        if !digest.eq_ignore_ascii_case(&a.sha256) {
            return Err("Контрольная сумма не совпала, файл отброшен".to_string());
        }
        let url_path = reqwest::Url::parse(&a.url)
            .map(|u| u.path().to_ascii_lowercase())
            .unwrap_or_default();
        match archive_kind(a.format.as_deref(), &url_path) {
            ArchiveKind::Zip => extract_zip(&archive, &unpacked)?,
            ArchiveKind::TarGz => extract_tar_gz(&archive, &unpacked)?,
            ArchiveKind::Single => place_single(&archive, &unpacked, &a.command)?,
        }
        let inside = resolve_inside(&unpacked, &a.command)?;
        if !inside.is_file() {
            return Err("В архиве нет файла сервера".to_string());
        }
        apply_mode(&inside, 0o755);
        clear_quarantine(&unpacked);
        Ok(())
    }
    .await;
    if let Err(err) = outcome {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    // Replace the version directory, then drop older versions of the same key.
    let _ = fs::remove_dir_all(&final_dir);
    if let Err(err) = fs::rename(&unpacked, &final_dir) {
        let _ = fs::remove_dir_all(&staging);
        return Err(io_err(err));
    }
    let _ = fs::remove_dir_all(&staging);
    if let Ok(read) = fs::read_dir(&parent) {
        for entry in read.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name != a.version.as_str() && !name.starts_with('.') && entry.path().is_dir() {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    let command_path = resolve_inside(&final_dir, &a.command)?;
    let state = app.state::<LspState>();
    let entry = RegistryEntry {
        key: a.key.clone(),
        path: command_path.to_string_lossy().into_owned(),
        version: a.version.clone(),
        runtime: a.runtime.clone(),
        args: a.args.clone(),
    };
    lock(&state.registry)?.insert(a.key.clone(), entry);
    state.persist()?;
    Ok(InstallResult {
        key: a.key.clone(),
        version: a.version.clone(),
        path: command_path.to_string_lossy().into_owned(),
    })
}

/// Downloads a server from the backend manifest into `app_data_dir()/lsp/<key>/<version>/`.
#[tauri::command]
pub async fn lsp_install(app: AppHandle, artifact: InstallArtifact) -> Result<InstallResult, String> {
    validate_artifact(&artifact)?;
    let root = app.state::<LspState>().root()?;
    if let Some(runtime) = &artifact.runtime {
        let installed = lock(&app.state::<LspState>().registry)?.contains_key(runtime);
        if !installed {
            return Err(format!("Сначала установите рантайм ({runtime})"));
        }
    }
    let cancel = Arc::new(AtomicBool::new(false));
    lock(&app.state::<LspState>().cancels)?.insert(artifact.key.clone(), cancel.clone());
    let outcome = install_inner(&app, &artifact, &root, &cancel).await;
    let _ = lock(&app.state::<LspState>().cancels).map(|mut m| m.remove(&artifact.key));
    outcome
}

#[tauri::command]
pub fn lsp_install_cancel(app: AppHandle, key: String) -> Result<(), String> {
    if !valid_key(&key) {
        return Ok(());
    }
    let state = app.state::<LspState>();
    if let Some(flag) = lock(&state.cancels)?.get(&key) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

/// Removes the installed artifact and its registry entry. Stops the server if it is running.
#[tauri::command]
pub async fn lsp_uninstall(app: AppHandle, key: String) -> Result<(), String> {
    if !valid_key(&key) {
        return Err("Неизвестный сервер".into());
    }
    stop_session(&app, &key);
    let state = app.state::<LspState>();
    let root = state.root()?;
    lock(&state.registry)?.remove(&key);
    state.persist()?;
    let base = install_base(&root, &key);
    if base.starts_with(&root) && base.exists() {
        fs::remove_dir_all(&base).map_err(io_err)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Run: start / send / stop
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
struct MessageEvent {
    id: String,
    body: String,
}

#[derive(Serialize, Clone)]
struct ExitEvent {
    id: String,
    code: Option<i32>,
}

fn spawn_reader(app: AppHandle, id: String, token: u64, stdout: ChildStdout) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_frame(&mut reader) {
                Ok(Some(body)) => {
                    let body = String::from_utf8_lossy(&body).into_owned();
                    let _ = app.emit(
                        "lsp-message",
                        MessageEvent {
                            id: id.clone(),
                            body,
                        },
                    );
                }
                Ok(None) => break,
                Err(err) => {
                    eprintln!("[lsp {id}] {err}");
                    break;
                }
            }
        }
        // Only the session that started this reader may be removed. A newer one may have replaced it.
        let taken = {
            let state = app.state::<LspState>();
            let mut map = match state.sessions.lock() {
                Ok(map) => map,
                Err(_) => return,
            };
            let ours = map.get(&id).map(|s| s.token == token).unwrap_or(false);
            if ours {
                map.remove(&id)
            } else {
                None
            }
        };
        let code = match taken {
            Some(session) => {
                let Session {
                    mut child, stdin, ..
                } = session;
                drop(stdin);
                child.wait().ok().and_then(|status| status.code())
            }
            None => None,
        };
        let _ = app.emit("lsp-exit", ExitEvent { id, code });
    });
}

fn spawn_stderr_logger(id: String, stderr: std::process::ChildStderr) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            eprintln!("[lsp {id}] {}", line.chars().take(2000).collect::<String>());
        }
    });
}

/// Sends `shutdown`/`exit` by closing stdin, waits up to 2 s, then kills.
fn shutdown_session(session: Session) {
    let Session {
        mut child, stdin, ..
    } = session;
    drop(stdin);
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) if started.elapsed() < STOP_TIMEOUT => thread::sleep(Duration::from_millis(30)),
            _ => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_session(app: &AppHandle, id: &str) {
    let state = app.state::<LspState>();
    let session = state.sessions.lock().ok().and_then(|mut m| m.remove(id));
    if let Some(session) = session {
        shutdown_session(session);
    }
}

/// Starts the registry server for `lang` with `root` as the working directory.
/// The session id is `lang`; `lsp-message` and `lsp-exit` events carry it.
#[tauri::command]
pub fn lsp_start(app: AppHandle, lang: String, root: String) -> Result<String, String> {
    if !valid_key(&lang) || lang.starts_with("runtime:") {
        return Err("Неизвестный язык".into());
    }
    let state = app.state::<LspState>();
    let entry = lock(&state.registry)?
        .get(&lang)
        .cloned()
        .ok_or("Сервер для языка не выбран")?;
    let program = PathBuf::from(&entry.path);
    if !is_executable(&program) {
        return Err("Файл сервера не найден, установите или выберите сервер заново".into());
    }
    let (exe, args) = match &entry.runtime {
        Some(runtime_key) => {
            let runtime = lock(&state.registry)?
                .get(runtime_key)
                .cloned()
                .ok_or("Рантайм для сервера не установлен")?;
            let mut args = vec![entry.path.clone()];
            args.extend(entry.args.iter().cloned());
            (PathBuf::from(runtime.path), args)
        }
        None => (program, entry.args.clone()),
    };

    let cwd = PathBuf::from(&root);
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Папка проекта не найдена".into());
    }

    let mut child = server_command(&exe, &args)
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Не удалось запустить сервер: {e}"))?;
    let stdin = child.stdin.take().ok_or("Нет stdin у сервера")?;
    let stdout = child.stdout.take().ok_or("Нет stdout у сервера")?;
    let stderr = child.stderr.take().ok_or("Нет stderr у сервера")?;

    let token = state.next_token.fetch_add(1, Ordering::Relaxed) + 1;
    let replaced = lock(&state.sessions)?.insert(
        lang.clone(),
        Session {
            token,
            child,
            stdin,
        },
    );
    if let Some(old) = replaced {
        shutdown_session(old);
    }
    spawn_reader(app.clone(), lang.clone(), token, stdout);
    spawn_stderr_logger(lang.clone(), stderr);
    Ok(lang)
}

const MAX_SEND_BYTES: usize = 16 * 1024 * 1024;

/// Frames `body` (a JSON-RPC message) and writes it to the server's stdin.
#[tauri::command]
pub fn lsp_send(app: AppHandle, id: String, body: String) -> Result<(), String> {
    if body.len() > MAX_SEND_BYTES {
        return Err("Слишком большое сообщение LSP".into());
    }
    let state = app.state::<LspState>();
    let mut sessions = lock(&state.sessions)?;
    let session = sessions
        .get_mut(&id)
        .ok_or("LSP-процесс не запущен")?;
    session
        .stdin
        .write_all(&encode_frame(&body))
        .and_then(|_| session.stdin.flush())
        .map_err(|e| format!("Сервер не принимает данные: {e}"))
}

#[tauri::command]
pub async fn lsp_stop(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || stop_session(&app, &id))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    struct Trickle {
        data: Vec<u8>,
        pos: usize,
    }

    impl Read for Trickle {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let n = (self.data.len() - self.pos).min(3).min(buf.len());
            buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    #[test]
    fn encodes_content_length_frame() {
        assert_eq!(encode_frame("{}"), b"Content-Length: 2\r\n\r\n{}".to_vec());
    }

    #[test]
    fn probe_allows_offered_or_registered_path_only() {
        let offered = vec![PathBuf::from("/usr/local/bin/gopls")];
        let registered = Some("/app/lsp/gopls/v1/bin/gopls");

        assert!(probe_allowed(&offered, None, Path::new("/usr/local/bin/gopls")));
        assert!(probe_allowed(&[], registered, Path::new("/app/lsp/gopls/v1/bin/gopls")));
        assert!(!probe_allowed(&[], None, Path::new("/app/lsp/gopls/v1/bin/gopls")));
        assert!(!probe_allowed(&offered, registered, Path::new("/tmp/evil")));
    }

    #[test]
    fn reads_two_frames_then_eof() {
        let mut data = encode_frame("{\"a\":1}");
        data.extend(encode_frame("{\"b\":2}"));
        let mut reader = BufReader::new(data.as_slice());
        assert_eq!(read_frame(&mut reader).unwrap().unwrap(), b"{\"a\":1}".to_vec());
        assert_eq!(read_frame(&mut reader).unwrap().unwrap(), b"{\"b\":2}".to_vec());
        assert!(read_frame(&mut reader).unwrap().is_none());
    }

    #[test]
    fn counts_bytes_not_chars_for_utf8_body() {
        let body = "{\"t\":\"привет\"}";
        let framed = encode_frame(body);
        let mut reader = BufReader::new(framed.as_slice());
        let got = read_frame(&mut reader).unwrap().unwrap();
        assert_eq!(String::from_utf8(got).unwrap(), body);
    }

    #[test]
    fn reassembles_frame_split_across_reads() {
        let mut data = encode_frame("{\"method\":\"initialized\"}");
        data.extend(encode_frame("{\"id\":1}"));
        let mut reader = BufReader::new(Trickle { data, pos: 0 });
        assert_eq!(
            read_frame(&mut reader).unwrap().unwrap(),
            b"{\"method\":\"initialized\"}".to_vec()
        );
        assert_eq!(read_frame(&mut reader).unwrap().unwrap(), b"{\"id\":1}".to_vec());
    }

    #[test]
    fn rejects_frame_without_content_length() {
        let mut reader = BufReader::new(&b"X-Other: 1\r\n\r\n{}"[..]);
        assert!(read_frame(&mut reader).is_err());
    }

    #[test]
    fn rejects_truncated_body() {
        let mut reader = BufReader::new(&b"Content-Length: 10\r\n\r\n{}"[..]);
        assert!(read_frame(&mut reader).is_err());
    }

    #[test]
    fn archive_kind_uses_format_before_url() {
        // Manifest URLs end with the id, so only `format` tells a tar.gz apart from a single binary.
        let url = "/api/v1/lsp/artifacts/gopls-v0.18.1-darwin-x64";
        assert_eq!(archive_kind(Some("tar.gz"), url), ArchiveKind::TarGz);
        assert_eq!(archive_kind(Some("ZIP"), url), ArchiveKind::Zip);
        assert_eq!(archive_kind(Some("file"), url), ArchiveKind::Single);
        // Without format, the old URL-extension rule still applies.
        assert_eq!(archive_kind(None, "/a/b.tar.gz"), ArchiveKind::TarGz);
        assert_eq!(archive_kind(None, "/a/b.tgz"), ArchiveKind::TarGz);
        assert_eq!(archive_kind(None, "/a/b.zip"), ArchiveKind::Zip);
        assert_eq!(archive_kind(None, url), ArchiveKind::Single);
    }

    #[test]
    fn platform_names() {
        assert_eq!(platform_name("macos", "aarch64"), "darwin-arm64");
        assert_eq!(platform_name("linux", "x86_64"), "linux-x64");
        assert_eq!(platform_name("windows", "x86_64"), "windows-x64");
    }

    #[test]
    fn validates_keys_and_versions() {
        assert!(valid_key("go"));
        assert!(valid_key("runtime:node"));
        assert!(!valid_key("../etc"));
        assert!(!valid_key("Go"));
        assert!(valid_version("1.22.3"));
        assert!(!valid_version("../1"));
        assert!(!valid_version(""));
    }

    #[test]
    fn install_paths_go_under_root() {
        let root = Path::new("/data/lsp");
        assert_eq!(install_dir(root, "go", "0.16.1"), Path::new("/data/lsp/go/0.16.1"));
        assert_eq!(
            install_dir(root, "runtime:node", "20.11.0"),
            Path::new("/data/lsp/runtimes/node/20.11.0")
        );
    }

    #[test]
    fn resolve_inside_rejects_escape() {
        let base = Path::new("/data/lsp/go/1");
        assert!(resolve_inside(base, "../x").is_err());
        assert!(resolve_inside(base, "/etc/passwd").is_err());
        assert!(resolve_inside(base, "").is_err());
        assert_eq!(
            resolve_inside(base, "bin/gopls").unwrap(),
            Path::new("/data/lsp/go/1/bin/gopls")
        );
    }

    #[test]
    fn sha256_known_vector() {
        let mut hasher = Sha256::new();
        hasher.update(b"abc");
        assert_eq!(
            hex(hasher.finalize().as_slice()),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lsp-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn extracts_tar_gz_with_executable() {
        let dir = scratch("tgz");
        let archive = dir.join("a.tar.gz");
        {
            let file = fs::File::create(&archive).unwrap();
            let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut builder = tar::Builder::new(gz);
            let payload = b"#!/bin/sh\necho ok\n";
            let mut header = tar::Header::new_gnu();
            header.set_size(payload.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder
                .append_data(&mut header, "bin/server", &payload[..])
                .unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }
        let out = dir.join("out");
        fs::create_dir_all(&out).unwrap();
        extract_tar_gz(&archive, &out).unwrap();
        assert!(out.join("bin/server").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extracts_zip_entries() {
        let dir = scratch("zip");
        let archive = dir.join("a.zip");
        {
            let file = fs::File::create(&archive).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file("node-v20/bin/node", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"binary").unwrap();
            zip.finish().unwrap();
        }
        let out = dir.join("out");
        fs::create_dir_all(&out).unwrap();
        extract_zip(&archive, &out).unwrap();
        assert_eq!(
            fs::read(out.join("node-v20/bin/node")).unwrap(),
            b"binary".to_vec()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stem_match_ignores_case_and_extension() {
        assert!(stem_matches(Path::new("/x/GoPls.exe"), "gopls"));
        assert!(!stem_matches(Path::new("/x/gopls-old"), "gopls"));
    }
}
