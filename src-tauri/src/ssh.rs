//! SSH/SFTP sessions for the desktop remote file tree.
//! Password, passphrase, and key material stay in command args and the open session.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use russh::client::{self, Handle};
use russh::keys::{PrivateKeyWithHashAlg, PublicKey};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_READ_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    protocol: String,
    host: String,
    port: u16,
    user: String,
    auth: String,
    password: String,
    key_path: String,
    passphrase: String,
    remote_root: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConnectArgs {
    id: String,
    config: SshConfig,
    known_fingerprint: Option<String>,
    accept_fingerprint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListEntry {
    name: String,
    kind: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatOut {
    size: u64,
    mtime_ms: u64,
    kind: String,
}

pub struct SshState {
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
    mock: Mutex<MockWorld>,
}

struct Slot {
    _handle: Handle<ClientHandler>,
    sftp: SftpSession,
    remote_root: String,
}

struct ClientHandler {
    known: Option<String>,
    accept: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
    reject: Arc<Mutex<Option<String>>>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(&mut self, server_public_key: &PublicKey) -> Result<bool, Self::Error> {
        let fingerprint = fingerprint_of(server_public_key);
        *self.seen.lock().await = Some(fingerprint.clone());
        if self.known.as_deref() == Some(fingerprint.as_str()) {
            return Ok(true);
        }
        if self.accept.as_deref() == Some(fingerprint.as_str()) {
            return Ok(true);
        }
        if self.known.is_some() {
            *self.reject.lock().await = Some(format!("HOST_KEY_CHANGED:{fingerprint}"));
        } else {
            *self.reject.lock().await = Some(format!("UNKNOWN_HOST:{fingerprint}"));
        }
        Ok(false)
    }
}

impl SshState {
    pub fn new() -> Self {
        Self {
            slots: Mutex::new(HashMap::new()),
            mock: Mutex::new(MockWorld::default()),
        }
    }
}

fn mock_enabled() -> bool {
    matches!(
        std::env::var("ICODER_SSH_MOCK").ok().as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "on")
    )
}

fn require_mock() -> Result<(), String> {
    if mock_enabled() {
        Ok(())
    } else {
        Err("SSH mock is disabled".into())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn fingerprint_of(key: &PublicKey) -> String {
    key.fingerprint(russh::keys::HashAlg::Sha256).to_string()
}

fn hide_secret(secret: &str, msg: String) -> String {
    if secret.is_empty() {
        msg
    } else {
        msg.replace(secret, "••••")
    }
}

fn scrub(config: &SshConfig, msg: String) -> String {
    let mut out = hide_secret(&config.password, msg);
    out = hide_secret(&config.passphrase, out);
    out
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Invalid connection id".into());
    }
    Ok(())
}

fn validate_config(config: &SshConfig) -> Result<(), String> {
    if config.protocol != "ssh" && config.protocol != "sftp" {
        return Err("Protocol must be ssh or sftp".into());
    }
    if config.host.is_empty() || config.host.len() > 253 {
        return Err("Invalid host".into());
    }
    if config.host.chars().any(|c| c.is_whitespace() || c == '/' || c == '\\') {
        return Err("Invalid host".into());
    }
    if config.port == 0 {
        return Err("Invalid port".into());
    }
    if config.user.is_empty() || config.user.len() > 128 {
        return Err("Invalid user".into());
    }
    if config.password.len() > 1024 || config.password.contains('\0') {
        return Err("Invalid password".into());
    }
    if config.passphrase.len() > 1024 || config.passphrase.contains('\0') {
        return Err("Invalid passphrase".into());
    }
    if config.auth != "password" && config.auth != "key" {
        return Err("Auth must be password or key".into());
    }
    if config.auth == "key" && (config.key_path.is_empty() || config.key_path.len() > 4096) {
        return Err("Private key path is required".into());
    }
    if config.remote_root.is_empty() || config.remote_root.len() > 4096 {
        return Err("Remote root is required".into());
    }
    if config.remote_root.contains('\0') {
        return Err("Invalid remote root".into());
    }
    Ok(())
}

fn normalize_root(root: &str) -> String {
    let trimmed = root.trim().replace('\\', "/");
    if trimmed == "/" {
        return "/".into();
    }
    trimmed.trim_end_matches('/').to_string()
}

fn resolve_remote_path(root: &str, rel: &str) -> Result<String, String> {
    let root = normalize_root(root);
    let mut parts: Vec<&str> = Vec::new();
    let normalized = rel.replace('\\', "/");
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("Path must not contain \"..\"".into());
        }
        parts.push(seg);
    }
    if root == "/" {
        if parts.is_empty() {
            return Ok("/".into());
        }
        return Ok(format!("/{}", parts.join("/")));
    }
    if parts.is_empty() {
        return Ok(root);
    }
    Ok(format!("{}/{}", root, parts.join("/")))
}

async fn connect_session(args: &SshConnectArgs) -> Result<Slot, String> {
    validate_id(&args.id)?;
    validate_config(&args.config)?;
    let seen = Arc::new(Mutex::new(None));
    let reject = Arc::new(Mutex::new(None));
    let handler = ClientHandler {
        known: args.known_fingerprint.clone().filter(|s| !s.is_empty()),
        accept: args.accept_fingerprint.clone().filter(|s| !s.is_empty()),
        seen: seen.clone(),
        reject: reject.clone(),
    };
    let config = client::Config {
        inactivity_timeout: Some(CONNECT_TIMEOUT),
        ..Default::default()
    };
    let addr = (args.config.host.as_str(), args.config.port);
    let mut handle = tokio::time::timeout(CONNECT_TIMEOUT, client::connect(Arc::new(config), addr, handler))
        .await
        .map_err(|_| "Connection timed out".to_string())?
        .map_err(|err| {
            if let Some(reason) = reject.try_lock().ok().and_then(|g| g.clone()) {
                return reason;
            }
            scrub(&args.config, err.to_string())
        })?;

    let authed = if args.config.auth == "password" {
        handle
            .authenticate_password(args.config.user.clone(), args.config.password.clone())
            .await
            .map_err(|err| scrub(&args.config, err.to_string()))?
    } else {
        let passphrase = if args.config.passphrase.is_empty() {
            None
        } else {
            Some(args.config.passphrase.as_str())
        };
        let key = russh::keys::load_secret_key(&args.config.key_path, passphrase)
            .map_err(|err| scrub(&args.config, err.to_string()))?;
        let hash = handle
            .best_supported_rsa_hash()
            .await
            .map_err(|err| scrub(&args.config, err.to_string()))?
            .flatten();
        handle
            .authenticate_publickey(
                args.config.user.clone(),
                PrivateKeyWithHashAlg::new(Arc::new(key), hash),
            )
            .await
            .map_err(|err| scrub(&args.config, err.to_string()))?
    };
    if !authed.success() {
        return Err("Authentication failed".into());
    }

    let channel = handle
        .channel_open_session()
        .await
        .map_err(|err| scrub(&args.config, err.to_string()))?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|err| scrub(&args.config, err.to_string()))?;
    let sftp = SftpSession::new(channel.into_stream())
        .await
        .map_err(|err| scrub(&args.config, err.to_string()))?;
    Ok(Slot {
        _handle: handle,
        sftp,
        remote_root: normalize_root(&args.config.remote_root),
    })
}

async fn slot_of(state: &SshState, id: &str) -> Result<Arc<Mutex<Slot>>, String> {
    validate_id(id)?;
    state
        .slots
        .lock()
        .await
        .get(id)
        .cloned()
        .ok_or_else(|| "Not connected".into())
}

#[tauri::command]
pub async fn ssh_test(state: tauri::State<'_, SshState>, args: SshConnectArgs) -> Result<(), String> {
    if mock_enabled() {
        let mut mock = state.mock.lock().await;
        return mock.test(&args);
    }
    let slot = connect_session(&args).await?;
    let _ = slot.sftp.close().await;
    Ok(())
}

#[tauri::command]
pub async fn ssh_connect(state: tauri::State<'_, SshState>, args: SshConnectArgs) -> Result<(), String> {
    if mock_enabled() {
        let mut mock = state.mock.lock().await;
        return mock.connect(&args);
    }
    let slot = connect_session(&args).await?;
    let mut slots = state.slots.lock().await;
    slots.insert(args.id, Arc::new(Mutex::new(slot)));
    Ok(())
}

#[tauri::command]
pub async fn ssh_list(
    state: tauri::State<'_, SshState>,
    id: String,
    rel_path: String,
) -> Result<Vec<ListEntry>, String> {
    if mock_enabled() {
        let mock = state.mock.lock().await;
        return mock.list(&id, &rel_path);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    let entries = guard.sftp.read_dir(&path).await.map_err(|err| err.to_string())?;
    let mut out = Vec::new();
    for entry in entries {
        let name = entry.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let kind = if entry.file_type().is_dir() { "directory" } else { "file" };
        out.push(ListEntry {
            name,
            kind: kind.into(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn ssh_read(state: tauri::State<'_, SshState>, id: String, rel_path: String) -> Result<String, String> {
    if mock_enabled() {
        let mock = state.mock.lock().await;
        let bytes = mock.read(&id, &rel_path)?;
        return Ok(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes));
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    let meta = guard.sftp.metadata(&path).await.map_err(|err| err.to_string())?;
    if meta.size.unwrap_or(0) > MAX_READ_BYTES {
        return Err("File is too large to open in the editor".into());
    }
    let mut file = guard
        .sftp
        .open_with_flags(&path, OpenFlags::READ)
        .await
        .map_err(|err| err.to_string())?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).await.map_err(|err| err.to_string())?;
    if buf.len() as u64 > MAX_READ_BYTES {
        return Err("File is too large to open in the editor".into());
    }
    Ok(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, buf))
}

#[tauri::command]
pub async fn ssh_write(
    state: tauri::State<'_, SshState>,
    id: String,
    rel_path: String,
    data: String,
    create: bool,
) -> Result<(), String> {
    if mock_enabled() {
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data)
            .map_err(|_| "Invalid file payload".to_string())?;
        let mut mock = state.mock.lock().await;
        return mock.write(&id, &rel_path, bytes, create);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data)
        .map_err(|_| "Invalid file payload".to_string())?;
    if bytes.len() as u64 > MAX_READ_BYTES {
        return Err("File is too large to save".into());
    }
    if let Some(parent) = parent_of(&path) {
        ensure_dir(&guard.sftp, &parent).await?;
    }
    let mut flags = OpenFlags::WRITE | OpenFlags::TRUNCATE;
    if create {
        flags |= OpenFlags::CREATE;
    }
    let mut file = guard
        .sftp
        .open_with_flags(&path, flags)
        .await
        .map_err(|err| err.to_string())?;
    file.write_all(&bytes).await.map_err(|err| err.to_string())?;
    file.flush().await.map_err(|err| err.to_string())?;
    file.shutdown().await.map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn ssh_stat(state: tauri::State<'_, SshState>, id: String, rel_path: String) -> Result<StatOut, String> {
    if mock_enabled() {
        let mock = state.mock.lock().await;
        return mock.stat(&id, &rel_path);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    let meta = guard.sftp.metadata(&path).await.map_err(|err| err.to_string())?;
    let kind = if meta.file_type().is_dir() { "directory" } else { "file" };
    Ok(StatOut {
        size: meta.size.unwrap_or(0),
        mtime_ms: meta.mtime.unwrap_or(0) as u64 * 1000,
        kind: kind.into(),
    })
}

#[tauri::command]
pub async fn ssh_mkdir(state: tauri::State<'_, SshState>, id: String, rel_path: String) -> Result<(), String> {
    if mock_enabled() {
        let mut mock = state.mock.lock().await;
        return mock.mkdir(&id, &rel_path);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    ensure_dir(&guard.sftp, &path).await
}

#[tauri::command]
pub async fn ssh_rename(
    state: tauri::State<'_, SshState>,
    id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    if mock_enabled() {
        let mut mock = state.mock.lock().await;
        return mock.rename(&id, &from, &to);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let from_path = resolve_remote_path(&guard.remote_root, &from)?;
    let to_path = resolve_remote_path(&guard.remote_root, &to)?;
    guard
        .sftp
        .rename(&from_path, &to_path)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn ssh_remove(
    state: tauri::State<'_, SshState>,
    id: String,
    rel_path: String,
    recursive: bool,
) -> Result<(), String> {
    if mock_enabled() {
        let mut mock = state.mock.lock().await;
        return mock.remove(&id, &rel_path, recursive);
    }
    let slot = slot_of(&state, &id).await?;
    let guard = slot.lock().await;
    let path = resolve_remote_path(&guard.remote_root, &rel_path)?;
    remove_path(&guard.sftp, &path, recursive).await
}

#[tauri::command]
pub async fn ssh_close(state: tauri::State<'_, SshState>, id: String) -> Result<(), String> {
    validate_id(&id)?;
    if mock_enabled() {
        state.mock.lock().await.close(&id);
        return Ok(());
    }
    let slot = state.slots.lock().await.remove(&id);
    if let Some(slot) = slot {
        let guard = slot.lock().await;
        let _ = guard.sftp.close().await;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshMockSeedFile {
    path: String,
    content: Option<String>,
    kind: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshMockSeedArgs {
    host: String,
    port: u16,
    remote_root: Option<String>,
    fingerprint: Option<String>,
    files: Vec<SshMockSeedFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshMockReadArgs {
    host: String,
    port: u16,
    remote_root: Option<String>,
    rel_path: String,
}

#[tauri::command]
pub async fn ssh_mock_reset(state: tauri::State<'_, SshState>) -> Result<(), String> {
    require_mock()?;
    *state.mock.lock().await = MockWorld::default();
    Ok(())
}

#[tauri::command]
pub async fn ssh_mock_seed(state: tauri::State<'_, SshState>, args: SshMockSeedArgs) -> Result<(), String> {
    require_mock()?;
    state.mock.lock().await.seed(args)
}

#[tauri::command]
pub async fn ssh_mock_read(state: tauri::State<'_, SshState>, args: SshMockReadArgs) -> Result<String, String> {
    require_mock()?;
    let mock = state.mock.lock().await;
    let bytes = mock.read_host(&args)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn shutdown_all(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<SshState>() {
        if let Ok(mut slots) = state.slots.try_lock() {
            slots.clear();
        }
        if let Ok(mut mock) = state.mock.try_lock() {
            *mock = MockWorld::default();
        }
    }
}

const MOCK_FINGERPRINT: &str = "SHA256:icoder-ssh-mock";

#[derive(Clone)]
enum MockNode {
    Dir { mtime_ms: u64 },
    File { data: Vec<u8>, mtime_ms: u64 },
}

struct MockHost {
    fingerprint: String,
    nodes: HashMap<String, MockNode>,
}

struct MockSession {
    host_key: String,
    remote_root: String,
}

#[derive(Default)]
struct MockWorld {
    hosts: HashMap<String, MockHost>,
    sessions: HashMap<String, MockSession>,
}

fn mock_host_key(host: &str, port: u16) -> String {
    format!("{}:{port}", host.trim().to_ascii_lowercase())
}

fn mock_fingerprint_of(host: &MockHost) -> String {
    if host.fingerprint.is_empty() {
        MOCK_FINGERPRINT.into()
    } else {
        host.fingerprint.clone()
    }
}

fn mock_check_key(args: &SshConnectArgs, fingerprint: &str) -> Result<(), String> {
    let known = args.known_fingerprint.as_deref().filter(|s| !s.is_empty());
    let accept = args.accept_fingerprint.as_deref().filter(|s| !s.is_empty());
    if known == Some(fingerprint) || accept == Some(fingerprint) {
        return Ok(());
    }
    if known.is_some() {
        Err(format!("HOST_KEY_CHANGED:{fingerprint}"))
    } else {
        Err(format!("UNKNOWN_HOST:{fingerprint}"))
    }
}

impl MockHost {
    fn new() -> Self {
        let mut nodes = HashMap::new();
        nodes.insert("/".into(), MockNode::Dir { mtime_ms: now_ms() });
        Self {
            fingerprint: MOCK_FINGERPRINT.into(),
            nodes,
        }
    }

    fn ensure_dir(&mut self, path: &str) -> Result<(), String> {
        if path.is_empty() || path == "/" {
            self.nodes.entry("/".into()).or_insert(MockNode::Dir { mtime_ms: now_ms() });
            return Ok(());
        }
        if let Some(MockNode::File { .. }) = self.nodes.get(path) {
            return Err("Not a directory".into());
        }
        if let Some(parent) = parent_of(path) {
            self.ensure_dir(&parent)?;
        }
        self.nodes
            .entry(path.to_string())
            .or_insert(MockNode::Dir { mtime_ms: now_ms() });
        Ok(())
    }
}

impl MockWorld {
    fn host_mut(&mut self, host: &str, port: u16) -> &mut MockHost {
        self.hosts.entry(mock_host_key(host, port)).or_insert_with(MockHost::new)
    }

    fn session(&self, id: &str) -> Result<&MockSession, String> {
        validate_id(id)?;
        self.sessions.get(id).ok_or_else(|| "Not connected".into())
    }

    fn test(&mut self, args: &SshConnectArgs) -> Result<(), String> {
        validate_id(&args.id)?;
        validate_config(&args.config)?;
        let host = self.host_mut(&args.config.host, args.config.port);
        mock_check_key(args, &mock_fingerprint_of(host))?;
        host.ensure_dir(&normalize_root(&args.config.remote_root))?;
        Ok(())
    }

    fn connect(&mut self, args: &SshConnectArgs) -> Result<(), String> {
        self.test(args)?;
        self.sessions.insert(
            args.id.clone(),
            MockSession {
                host_key: mock_host_key(&args.config.host, args.config.port),
                remote_root: normalize_root(&args.config.remote_root),
            },
        );
        Ok(())
    }

    fn close(&mut self, id: &str) {
        self.sessions.remove(id);
    }

    fn resolve_session_path(&self, id: &str, rel: &str) -> Result<(String, String), String> {
        let session = self.session(id)?;
        let path = resolve_remote_path(&session.remote_root, rel)?;
        Ok((session.host_key.clone(), path))
    }

    fn list(&self, id: &str, rel_path: &str) -> Result<Vec<ListEntry>, String> {
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        let host = self.hosts.get(&host_key).ok_or_else(|| "Not connected".to_string())?;
        match host.nodes.get(&path) {
            Some(MockNode::Dir { .. }) => {}
            Some(MockNode::File { .. }) => return Err("Not a directory".into()),
            None => return Err("No such file".into()),
        }
        let prefix = if path == "/" { "/".to_string() } else { format!("{path}/") };
        let mut out = Vec::new();
        for (child, node) in &host.nodes {
            if child == &path || !child.starts_with(&prefix) {
                continue;
            }
            let rest = &child[prefix.len()..];
            if rest.is_empty() || rest.contains('/') {
                continue;
            }
            let kind = match node {
                MockNode::Dir { .. } => "directory",
                MockNode::File { .. } => "file",
            };
            out.push(ListEntry {
                name: rest.to_string(),
                kind: kind.into(),
            });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    fn read(&self, id: &str, rel_path: &str) -> Result<Vec<u8>, String> {
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        self.read_abs(&host_key, &path)
    }

    fn read_abs(&self, host_key: &str, path: &str) -> Result<Vec<u8>, String> {
        let host = self.hosts.get(host_key).ok_or_else(|| "No such file".to_string())?;
        match host.nodes.get(path) {
            Some(MockNode::File { data, .. }) => {
                if data.len() as u64 > MAX_READ_BYTES {
                    return Err("File is too large to open in the editor".into());
                }
                Ok(data.clone())
            }
            Some(MockNode::Dir { .. }) => Err("Is a directory".into()),
            None => Err("No such file".into()),
        }
    }

    fn write(&mut self, id: &str, rel_path: &str, bytes: Vec<u8>, create: bool) -> Result<(), String> {
        if bytes.len() as u64 > MAX_READ_BYTES {
            return Err("File is too large to save".into());
        }
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        let host = self.hosts.get_mut(&host_key).ok_or_else(|| "Not connected".to_string())?;
        if let Some(parent) = parent_of(&path) {
            host.ensure_dir(&parent)?;
        }
        match host.nodes.get(&path) {
            Some(MockNode::Dir { .. }) => return Err("Is a directory".into()),
            None if !create => return Err("No such file".into()),
            _ => {}
        }
        host.nodes.insert(path, MockNode::File { data: bytes, mtime_ms: now_ms() });
        Ok(())
    }

    fn stat(&self, id: &str, rel_path: &str) -> Result<StatOut, String> {
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        let host = self.hosts.get(&host_key).ok_or_else(|| "Not connected".to_string())?;
        match host.nodes.get(&path) {
            Some(MockNode::Dir { mtime_ms }) => Ok(StatOut {
                size: 0,
                mtime_ms: *mtime_ms,
                kind: "directory".into(),
            }),
            Some(MockNode::File { data, mtime_ms }) => Ok(StatOut {
                size: data.len() as u64,
                mtime_ms: *mtime_ms,
                kind: "file".into(),
            }),
            None => Err("No such file".into()),
        }
    }

    fn mkdir(&mut self, id: &str, rel_path: &str) -> Result<(), String> {
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        let host = self.hosts.get_mut(&host_key).ok_or_else(|| "Not connected".to_string())?;
        host.ensure_dir(&path)
    }

    fn rename(&mut self, id: &str, from: &str, to: &str) -> Result<(), String> {
        let (host_key, from_path) = self.resolve_session_path(id, from)?;
        let (_, to_path) = self.resolve_session_path(id, to)?;
        let host = self.hosts.get_mut(&host_key).ok_or_else(|| "Not connected".to_string())?;
        if !host.nodes.contains_key(&from_path) {
            return Err("No such file".into());
        }
        if let Some(parent) = parent_of(&to_path) {
            host.ensure_dir(&parent)?;
        }
        let moving: Vec<String> = host
            .nodes
            .keys()
            .filter(|path| *path == &from_path || path.starts_with(&format!("{from_path}/")))
            .cloned()
            .collect();
        let mut relocated = Vec::new();
        for path in moving {
            let node = host.nodes.remove(&path).unwrap();
            let next = if path == from_path {
                to_path.clone()
            } else {
                format!("{to_path}{}", &path[from_path.len()..])
            };
            relocated.push((next, node));
        }
        for (path, node) in relocated {
            host.nodes.insert(path, node);
        }
        Ok(())
    }

    fn remove(&mut self, id: &str, rel_path: &str, recursive: bool) -> Result<(), String> {
        let (host_key, path) = self.resolve_session_path(id, rel_path)?;
        let host = self.hosts.get_mut(&host_key).ok_or_else(|| "Not connected".to_string())?;
        match host.nodes.get(&path) {
            Some(MockNode::File { .. }) => {
                host.nodes.remove(&path);
                Ok(())
            }
            Some(MockNode::Dir { .. }) => {
                let prefix = format!("{path}/");
                let children: Vec<String> = host.nodes.keys().filter(|child| child.starts_with(&prefix)).cloned().collect();
                if !children.is_empty() && !recursive {
                    return Err("Directory not empty".into());
                }
                for child in children {
                    host.nodes.remove(&child);
                }
                host.nodes.remove(&path);
                Ok(())
            }
            None => Err("No such file".into()),
        }
    }

    fn seed(&mut self, args: SshMockSeedArgs) -> Result<(), String> {
        if args.host.trim().is_empty() || args.port == 0 {
            return Err("Invalid host".into());
        }
        let remote_root = normalize_root(args.remote_root.as_deref().unwrap_or("/"));
        let fingerprint = args
            .fingerprint
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| MOCK_FINGERPRINT.into());
        let host = self.host_mut(&args.host, args.port);
        host.fingerprint = fingerprint;
        host.ensure_dir(&remote_root)?;
        for file in args.files {
            let path = resolve_remote_path(&remote_root, &file.path)?;
            if file.kind.as_deref() == Some("directory") {
                host.ensure_dir(&path)?;
                continue;
            }
            if let Some(parent) = parent_of(&path) {
                host.ensure_dir(&parent)?;
            }
            host.nodes.insert(
                path,
                MockNode::File {
                    data: file.content.unwrap_or_default().into_bytes(),
                    mtime_ms: now_ms(),
                },
            );
        }
        Ok(())
    }

    fn read_host(&self, args: &SshMockReadArgs) -> Result<Vec<u8>, String> {
        let remote_root = normalize_root(args.remote_root.as_deref().unwrap_or("/"));
        let path = resolve_remote_path(&remote_root, &args.rel_path)?;
        self.read_abs(&mock_host_key(&args.host, args.port), &path)
    }
}

fn parent_of(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    let i = trimmed.rfind('/')?;
    if i == 0 {
        Some("/".into())
    } else {
        Some(trimmed[..i].to_string())
    }
}

async fn ensure_dir(sftp: &SftpSession, path: &str) -> Result<(), String> {
    if path.is_empty() || path == "/" {
        return Ok(());
    }
    if sftp.metadata(path).await.is_ok() {
        return Ok(());
    }
    if let Some(parent) = parent_of(path) {
        Box::pin(ensure_dir(sftp, &parent)).await?;
    }
    sftp.create_dir(path).await.map_err(|err| err.to_string())
}

async fn remove_path(sftp: &SftpSession, path: &str, recursive: bool) -> Result<(), String> {
    let meta = sftp.metadata(path).await.map_err(|err| err.to_string())?;
    if meta.file_type().is_dir() {
        if recursive {
            let entries = sftp.read_dir(path).await.map_err(|err| err.to_string())?;
            for entry in entries {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let child = if path == "/" {
                    format!("/{name}")
                } else {
                    format!("{path}/{name}")
                };
                Box::pin(remove_path(sftp, &child, true)).await?;
            }
        }
        sftp.remove_dir(path).await.map_err(|err| err.to_string())
    } else {
        sftp.remove_file(path).await.map_err(|err| err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> SshConfig {
        SshConfig {
            protocol: "sftp".into(),
            host: "example.test".into(),
            port: 22,
            user: "deploy".into(),
            auth: "password".into(),
            password: "s3cret".into(),
            key_path: String::new(),
            passphrase: String::new(),
            remote_root: "/var/www".into(),
        }
    }

    #[test]
    fn rejects_bad_host_and_id() {
        assert!(validate_id("ok-1").is_ok());
        assert!(validate_id("bad id").is_err());
        let mut cfg = config();
        cfg.host = "bad host".into();
        assert!(validate_config(&cfg).is_err());
    }

    #[test]
    fn resolves_paths_inside_root() {
        assert_eq!(resolve_remote_path("/var/www", "src/a.ts").unwrap(), "/var/www/src/a.ts");
        assert_eq!(resolve_remote_path("/var/www", "").unwrap(), "/var/www");
        assert!(resolve_remote_path("/var/www", "../etc/passwd").is_err());
    }

    #[test]
    fn scrubs_password() {
        let cfg = config();
        assert_eq!(scrub(&cfg, "login s3cret failed".into()), "login •••• failed");
    }

    fn connect_args(id: &str, host: &str, port: u16, root: &str) -> SshConnectArgs {
        SshConnectArgs {
            id: id.into(),
            config: SshConfig {
                protocol: "sftp".into(),
                host: host.into(),
                port,
                user: "deploy".into(),
                auth: "password".into(),
                password: "s3cret".into(),
                key_path: String::new(),
                passphrase: String::new(),
                remote_root: root.into(),
            },
            known_fingerprint: None,
            accept_fingerprint: None,
        }
    }

    #[test]
    fn mock_tofu_and_changed_key() {
        let mut world = MockWorld::default();
        let mut args = connect_args("c1", "mock-a.test", 22, "/var/www");
        let err = world.connect(&args).unwrap_err();
        assert!(err.starts_with("UNKNOWN_HOST:"));
        let fp = err.trim_start_matches("UNKNOWN_HOST:").to_string();
        args.accept_fingerprint = Some(fp.clone());
        world.connect(&args).unwrap();
        world.close("c1");
        args.accept_fingerprint = None;
        args.known_fingerprint = Some("SHA256:other".into());
        let changed = world.connect(&args).unwrap_err();
        assert_eq!(changed, format!("HOST_KEY_CHANGED:{fp}"));
    }

    #[test]
    fn mock_seed_list_read_write_and_rejects_dotdot() {
        let mut world = MockWorld::default();
        world
            .seed(SshMockSeedArgs {
                host: "mock-a.test".into(),
                port: 22,
                remote_root: Some("/var/www".into()),
                fingerprint: None,
                files: vec![SshMockSeedFile {
                    path: "src/a.ts".into(),
                    content: Some("hello".into()),
                    kind: None,
                }],
            })
            .unwrap();
        world
            .seed(SshMockSeedArgs {
                host: "mock-b.test".into(),
                port: 22,
                remote_root: Some("/srv".into()),
                fingerprint: None,
                files: vec![SshMockSeedFile {
                    path: "b.txt".into(),
                    content: Some("other".into()),
                    kind: None,
                }],
            })
            .unwrap();

        let mut args = connect_args("c1", "mock-a.test", 22, "/var/www");
        args.accept_fingerprint = Some(MOCK_FINGERPRINT.into());
        world.connect(&args).unwrap();
        let listed = world.list("c1", "").unwrap();
        assert!(listed.iter().any(|e| e.name == "src" && e.kind == "directory"));
        assert_eq!(world.read("c1", "src/a.ts").unwrap(), b"hello");
        world.write("c1", "src/a.ts", b"saved".to_vec(), false).unwrap();
        assert_eq!(
            world
                .read_host(&SshMockReadArgs {
                    host: "mock-a.test".into(),
                    port: 22,
                    remote_root: Some("/var/www".into()),
                    rel_path: "src/a.ts".into(),
                })
                .unwrap(),
            b"saved"
        );
        assert!(world.read("c1", "../etc/passwd").is_err());
        assert_eq!(
            world
                .read_host(&SshMockReadArgs {
                    host: "mock-b.test".into(),
                    port: 22,
                    remote_root: Some("/srv".into()),
                    rel_path: "b.txt".into(),
                })
                .unwrap(),
            b"other"
        );
        assert!(world.read("c1", "b.txt").is_err());
    }
}
