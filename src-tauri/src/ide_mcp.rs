//! Local MCP server that lets an agent drive the desktop IDE.
//! Streamable HTTP on 127.0.0.1, Bearer token, no Origin.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const DEFAULT_PORT: u16 = 18790;
const SETTINGS_KEY: &str = "ai-coder:ide-mcp";
const PROTOCOL_FALLBACK: &str = "2024-11-05";
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(30);
const READY_WAIT: Duration = Duration::from_secs(20);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeMcpStatus {
    pub enabled: bool,
    pub env_forced: bool,
    pub port: u16,
    pub bound_port: Option<u16>,
    pub token: String,
    pub url: String,
    pub webview_ready: bool,
}

struct Pending {
    tx: oneshot::Sender<Result<Value, String>>,
}

struct Inner {
    enabled: bool,
    env_forced: bool,
    port: u16,
    token: String,
    bound_port: Option<u16>,
    webview_ready: bool,
    pending: HashMap<String, Pending>,
    stop: Option<oneshot::Sender<()>>,
}

pub struct IdeMcpState {
    inner: Mutex<Inner>,
}

impl IdeMcpState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                enabled: false,
                env_forced: false,
                port: DEFAULT_PORT,
                token: String::new(),
                bound_port: None,
                webview_ready: false,
                pending: HashMap::new(),
                stop: None,
            }),
        }
    }
}

#[derive(Clone)]
struct ServerShared {
    app: AppHandle,
    token: String,
}

pub fn init(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let env_forced = env_flag("ICODER_MCP");
    let stored = read_stored(app);
    let mut port = stored.port;
    if let Some(raw) = std::env::var("ICODER_MCP_PORT").ok().and_then(|v| v.parse().ok()) {
        port = raw;
    }
    let mut token = stored.token;
    if let Ok(env_token) = std::env::var("ICODER_MCP_TOKEN") {
        if !env_token.trim().is_empty() {
            token = env_token;
        }
    }
    if token.trim().is_empty() {
        token = new_token();
    }
    let enabled = env_forced || stored.enabled;
    {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.env_forced = env_forced;
        inner.port = port;
        inner.token = token;
        inner.enabled = enabled;
    }
    if enabled {
        start_server(app)?;
    }
    Ok(())
}

pub fn shutdown(app: &AppHandle) {
    let _ = stop_server(app);
}

fn env_flag(name: &str) -> bool {
    matches!(
        std::env::var(name).ok().as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "on")
    )
}

struct Stored {
    enabled: bool,
    port: u16,
    token: String,
}

fn read_stored(app: &AppHandle) -> Stored {
    let raw = crate::local_kv::read_key(app, SETTINGS_KEY).ok().flatten();
    parse_stored(raw.as_deref())
}

fn parse_stored(raw: Option<&str>) -> Stored {
    let mut stored = Stored {
        enabled: false,
        port: DEFAULT_PORT,
        token: String::new(),
    };
    let Some(raw) = raw else {
        return stored;
    };
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return stored;
    };
    stored.enabled = value.get("enabled").and_then(Value::as_bool) == Some(true);
    if let Some(port) = value.get("port").and_then(Value::as_u64) {
        if port > 0 && port <= u16::MAX as u64 {
            stored.port = port as u16;
        }
    }
    if let Some(token) = value.get("token").and_then(Value::as_str) {
        stored.token = token.to_string();
    }
    stored
}

fn new_token() -> String {
    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes).expect("getrandom");
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
}

fn discovery_path() -> PathBuf {
    std::env::temp_dir().join("i-coder-ide-mcp.json")
}

fn write_discovery(port: u16, token: &str) {
    let body = json!({
        "pid": std::process::id(),
        "port": port,
        "token": token,
        "startedAt": unix_ms(),
        "cwd": std::env::current_dir().ok().map(|p| p.to_string_lossy().into_owned()),
    });
    let path = discovery_path();
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, body.to_string()).is_err() {
        return;
    }
    restrict_file(&tmp);
    let _ = std::fs::rename(&tmp, &path);
    restrict_file(&path);
}

fn clear_discovery() {
    let _ = std::fs::remove_file(discovery_path());
}

fn restrict_file(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn start_server(app: &AppHandle) -> Result<(), String> {
    stop_server(app)?;
    let (port, token) = {
        let state = app.state::<IdeMcpState>();
        let inner = state.inner.lock().map_err(|err| err.to_string())?;
        (inner.port, inner.token.clone())
    };
    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
    let (stop_tx, stop_rx) = oneshot::channel();
    let app_thread = app.clone();
    std::thread::Builder::new()
        .name("ide-mcp".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("ide mcp runtime");
            rt.block_on(async move {
                let listener = match TcpListener::bind(("127.0.0.1", port)).await {
                    Ok(listener) => listener,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.to_string()));
                        return;
                    }
                };
                let bound = match listener.local_addr() {
                    Ok(addr) => addr.port(),
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.to_string()));
                        return;
                    }
                };
                if ready_tx.send(Ok(bound)).is_err() {
                    return;
                }
                let shared = Arc::new(ServerShared {
                    app: app_thread.clone(),
                    token,
                });
                let mut stop_rx = stop_rx;
                loop {
                    tokio::select! {
                        _ = &mut stop_rx => break,
                        accepted = listener.accept() => {
                            let Ok((socket, addr)) = accepted else { break };
                            if !addr.ip().is_loopback() {
                                continue;
                            }
                            let shared = shared.clone();
                            tokio::spawn(async move {
                                if let Err(err) = handle_socket(socket, shared).await {
                                    eprintln!("ide-mcp: {err}");
                                }
                            });
                        }
                    }
                }
            });
        })
        .map_err(|err| err.to_string())?;
    let bound = ready_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "MCP-сервер не поднялся".to_string())??;
    {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.enabled = true;
        inner.bound_port = Some(bound);
        inner.stop = Some(stop_tx);
        write_discovery(bound, &inner.token);
    }
    Ok(())
}

fn stop_server(app: &AppHandle) -> Result<(), String> {
    let stop = {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.bound_port = None;
        inner.pending.clear();
        inner.stop.take()
    };
    if let Some(stop) = stop {
        let _ = stop.send(());
    }
    clear_discovery();
    Ok(())
}

fn status_of(app: &AppHandle) -> Result<IdeMcpStatus, String> {
    let state = app.state::<IdeMcpState>();
    let inner = state.inner.lock().map_err(|err| err.to_string())?;
    let port = inner.bound_port.unwrap_or(inner.port);
    Ok(IdeMcpStatus {
        enabled: inner.enabled && inner.bound_port.is_some(),
        env_forced: inner.env_forced,
        port: inner.port,
        bound_port: inner.bound_port,
        token: inner.token.clone(),
        url: format!("http://127.0.0.1:{port}/mcp"),
        webview_ready: inner.webview_ready,
    })
}

#[tauri::command]
pub fn ide_mcp_status(app: AppHandle) -> Result<IdeMcpStatus, String> {
    status_of(&app)
}

#[tauri::command]
pub fn ide_mcp_set_enabled(app: AppHandle, enabled: bool, port: Option<u16>) -> Result<IdeMcpStatus, String> {
    {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        if let Some(port) = port {
            if port == 0 {
                return Err("Порт должен быть от 1 до 65535".into());
            }
            inner.port = port;
        }
        if inner.token.trim().is_empty() {
            inner.token = new_token();
        }
        inner.enabled = enabled;
    }
    if enabled {
        start_server(&app)?;
    } else {
        stop_server(&app)?;
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.enabled = false;
    }
    status_of(&app)
}

#[tauri::command]
pub fn ide_mcp_ready(app: AppHandle, ready: Option<bool>) -> Result<(), String> {
    let state = app.state::<IdeMcpState>();
    let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
    inner.webview_ready = ready.unwrap_or(true);
    Ok(())
}

#[tauri::command]
pub fn ide_mcp_respond(app: AppHandle, id: String, ok: bool, result: Option<Value>, error: Option<String>) -> Result<(), String> {
    let pending = {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.pending.remove(&id)
    };
    let Some(pending) = pending else {
        return Ok(());
    };
    let payload = if ok {
        Ok(result.unwrap_or(Value::Null))
    } else {
        Err(error.unwrap_or_else(|| "ошибка IDE".into()))
    };
    let _ = pending.tx.send(payload);
    Ok(())
}

#[tauri::command]
pub fn ide_mcp_ensure_dir(path: String) -> Result<(), String> {
    let raw = PathBuf::from(&path);
    if !raw.is_absolute() {
        return Err("Нужен абсолютный путь".into());
    }
    std::fs::create_dir_all(&raw).map_err(|err| err.to_string())
}

async fn handle_socket(mut socket: TcpStream, shared: Arc<ServerShared>) -> Result<(), String> {
    let _ = socket.set_nodelay(true);
    let req = match read_http(&mut socket).await {
        Ok(req) => req,
        Err(err) => {
            let _ = write_http(&mut socket, 400, "text/plain", err.as_bytes()).await;
            return Err(err);
        }
    };
    if origin_blocked(&req.headers) {
        write_http(&mut socket, 403, "text/plain", b"origin forbidden").await?;
        return Ok(());
    }
    if !bearer_ok(&req.headers, &shared.token) {
        write_http(&mut socket, 401, "text/plain", b"unauthorized").await?;
        return Ok(());
    }
    if req.method.eq_ignore_ascii_case("GET") && req.path == "/health" {
        let body = health_json(&shared.app)?;
        write_http(&mut socket, 200, "application/json", body.as_bytes()).await?;
        return Ok(());
    }
    if req.method.eq_ignore_ascii_case("POST") && req.path == "/mcp" {
        let response = handle_mcp(&shared, &req.body).await;
        match response {
            McpHttp::Accepted => {
                write_http(&mut socket, 202, "application/json", b"").await?;
            }
            McpHttp::Json(value) => {
                let body = value.to_string();
                write_http(&mut socket, 200, "application/json", body.as_bytes()).await?;
            }
            McpHttp::Error(status, message) => {
                write_http(&mut socket, status, "text/plain", message.as_bytes()).await?;
            }
        }
        return Ok(());
    }
    write_http(&mut socket, 404, "text/plain", b"not found").await?;
    Ok(())
}

fn health_json(app: &AppHandle) -> Result<String, String> {
    let status = status_of(app)?;
    Ok(json!({
        "ready": status.enabled,
        "port": status.bound_port,
        "webviewReady": status.webview_ready,
        "pid": std::process::id(),
    })
    .to_string())
}

enum McpHttp {
    Accepted,
    Json(Value),
    Error(u16, String),
}

async fn handle_mcp(shared: &ServerShared, body: &[u8]) -> McpHttp {
    let value: Value = match serde_json::from_slice(body) {
        Ok(value) => value,
        Err(_) => return McpHttp::Error(400, "invalid json".into()),
    };
    if value.get("method").and_then(Value::as_str).is_none() {
        return McpHttp::Error(400, "missing method".into());
    }
    let method = value.get("method").and_then(Value::as_str).unwrap_or("");
    let id = value.get("id").cloned();
    if id.is_none() {
        return McpHttp::Accepted;
    }
    let result = match method {
        "initialize" => Ok(initialize_result(&value)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_catalog() })),
        "tools/call" => call_tool(shared, value.get("params").cloned().unwrap_or(Value::Null)).await,
        other => Err(format!("unknown method {other}")),
    };
    match result {
        Ok(result) => McpHttp::Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        })),
        Err(message) => McpHttp::Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32000, "message": message },
        })),
    }
}

fn initialize_result(req: &Value) -> Value {
    let requested = req
        .pointer("/params/protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(PROTOCOL_FALLBACK);
    let version = match requested {
        "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" => requested,
        _ => PROTOCOL_FALLBACK,
    };
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "i-coder-ide", "version": "0.1.0" }
    })
}

async fn call_tool(shared: &ServerShared, params: Value) -> Result<Value, String> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing tool name".to_string())?;
    let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
    if name == "ide_screenshot" {
        let shot = capture_screenshot(&shared.app).await?;
        return Ok(json!({
            "content": [{
                "type": "image",
                "data": shot.png_base64,
                "mimeType": "image/png"
            }],
            "structuredContent": {
                "width": shot.width,
                "height": shot.height
            }
        }));
    }
    wait_webview_ready(&shared.app).await?;
    let timeout = tool_timeout(name, &arguments);
    let result = dispatch_webview(&shared.app, name, arguments, timeout).await?;
    Ok(tool_text_result(result))
}

fn tool_text_result(result: Value) -> Value {
    let text = match &result {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": result
    })
}

fn tool_timeout(name: &str, arguments: &Value) -> Duration {
    if let Some(ms) = arguments.get("timeoutMs").and_then(Value::as_u64) {
        return Duration::from_millis(ms.max(1));
    }
    match name {
        "ide_chat_send" | "ide_chat_wait_idle" | "ui_wait_for" | "ide_ssh_sidebar" => Duration::from_secs(120),
        _ => DEFAULT_RPC_TIMEOUT,
    }
}

async fn wait_webview_ready(app: &AppHandle) -> Result<(), String> {
    let start = std::time::Instant::now();
    loop {
        {
            let state = app.state::<IdeMcpState>();
            let inner = state.inner.lock().map_err(|err| err.to_string())?;
            if inner.webview_ready {
                return Ok(());
            }
        }
        if start.elapsed() > READY_WAIT {
            return Err("WebView ещё не готов".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn dispatch_webview(app: &AppHandle, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
    let id = new_token();
    let (tx, rx) = oneshot::channel();
    {
        let state = app.state::<IdeMcpState>();
        let mut inner = state.inner.lock().map_err(|err| err.to_string())?;
        inner.pending.insert(id.clone(), Pending { tx });
    }
    app.emit(
        "ide-mcp:request",
        json!({ "id": id, "method": method, "params": params }),
    )
    .map_err(|err| err.to_string())?;
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("IDE не ответила".into()),
        Err(_) => {
            let state = app.state::<IdeMcpState>();
            if let Ok(mut inner) = state.inner.lock() {
                inner.pending.remove(&id);
            }
            Err("таймаут команды IDE".into())
        }
    }
}

struct Shot {
    png_base64: String,
    width: u32,
    height: u32,
}

async fn capture_screenshot(app: &AppHandle) -> Result<Shot, String> {
    #[cfg(target_os = "macos")]
    {
        capture_screenshot_macos(app).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("снимок окна на этой платформе не поддерживается".into())
    }
}

#[cfg(target_os = "macos")]
async fn capture_screenshot_macos(app: &AppHandle) -> Result<Shot, String> {
    use block2::RcBlock;
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSError;
    use objc2_web_kit::WKWebView;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "окно main не найдено".to_string())?;
    let (tx, rx) = oneshot::channel::<Result<Shot, String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    window
        .with_webview({
            let tx = tx.clone();
            move |platform| {
                let ptr = platform.inner() as *mut WKWebView;
                if ptr.is_null() {
                    if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) {
                        let _ = tx.send(Err("WKWebView недоступен".into()));
                    }
                    return;
                }
                let tx_block = tx.clone();
                let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                    let result = unsafe { png_from_nsimage(image, error) };
                    if let Some(tx) = tx_block.lock().ok().and_then(|mut slot| slot.take()) {
                        let _ = tx.send(result);
                    }
                });
                unsafe {
                    let wk = &*ptr;
                    wk.takeSnapshotWithConfiguration_completionHandler(None, &block);
                }
            }
        })
        .map_err(|err| err.to_string())?;
    rx.await.map_err(|_| "снимок не получен".to_string())?
}

#[cfg(target_os = "macos")]
unsafe fn png_from_nsimage(
    image: *mut objc2_app_kit::NSImage,
    error: *mut objc2_foundation::NSError,
) -> Result<Shot, String> {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImageRep};
    use objc2_foundation::NSDictionary;

    if image.is_null() {
        let message = if error.is_null() {
            "снимок пуст".to_string()
        } else {
            Retained::retain(error)
                .map(|err| err.localizedDescription().to_string())
                .unwrap_or_else(|| "снимок пуст".into())
        };
        return Err(message);
    }
    let image = Retained::retain(image).ok_or_else(|| "снимок пуст".to_string())?;
    let tiff = image
        .TIFFRepresentation()
        .ok_or_else(|| "не удалось получить TIFF".to_string())?;
    let rep = NSBitmapImageRep::imageRepWithData(&tiff).ok_or_else(|| "не удалось разобрать снимок".to_string())?;
    let props: Retained<NSDictionary<objc2_app_kit::NSBitmapImageRepPropertyKey, AnyObject>> = NSDictionary::new();
    let png = rep
        .representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
        .ok_or_else(|| "не удалось закодировать PNG".to_string())?;
    let bytes = png.to_vec();
    let width = NSImageRep::pixelsWide(&rep) as u32;
    let height = NSImageRep::pixelsHigh(&rep) as u32;
    Ok(Shot {
        png_base64: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes),
        width,
        height,
    })
}

struct HttpRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

async fn read_http(socket: &mut TcpStream) -> Result<HttpRequest, String> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err("headers too large".into());
        }
        let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
        if n == 0 {
            return Err("connection closed".into());
        }
        buf.extend_from_slice(&tmp[..n]);
    };
    let head = std::str::from_utf8(&buf[..header_end]).map_err(|_| "headers not utf-8".to_string())?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("/").split('?').next().unwrap_or("/").to_string();
    if method.is_empty() {
        return Err("empty request".into());
    }
    let mut headers = Vec::new();
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        headers.push((name.trim().to_string(), value.trim().to_string()));
    }
    let mut body = buf[header_end + 4..].to_vec();
    let expects_continue = header_value(&headers, "expect")
        .unwrap_or("")
        .to_ascii_lowercase()
        .contains("100-continue");
    if expects_continue && body.is_empty() {
        socket
            .write_all(b"HTTP/1.1 100 Continue\r\n\r\n")
            .await
            .map_err(|err| err.to_string())?;
        socket.flush().await.map_err(|err| err.to_string())?;
    }
    let length = header_value(&headers, "content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if length > MAX_BODY_BYTES {
        return Err("body too large".into());
    }
    while body.len() < length {
        let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(length);
    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

async fn write_http(socket: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) -> Result<(), String> {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    socket
        .write_all(header.as_bytes())
        .await
        .map_err(|err| err.to_string())?;
    if !body.is_empty() {
        socket.write_all(body).await.map_err(|err| err.to_string())?;
    }
    socket.flush().await.map_err(|err| err.to_string())?;
    Ok(())
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

fn origin_blocked(headers: &[(String, String)]) -> bool {
    header_value(headers, "origin").is_some()
}

fn bearer_ok(headers: &[(String, String)], token: &str) -> bool {
    let Some(value) = header_value(headers, "authorization") else {
        return false;
    };
    let Some(got) = value.strip_prefix("Bearer ").or_else(|| value.strip_prefix("bearer ")) else {
        return false;
    };
    got == token
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn tool_catalog() -> Vec<Value> {
    vec![
        tool("ide_get_state", "Snapshot of the IDE: screen, project, panels, open files, active chat.", json!({"type":"object","properties":{}})),
        tool("ide_screenshot", "Capture the main window as PNG.", json!({"type":"object","properties":{}})),
        tool("ide_create_project", "Create a project. kind=memory|local. path is required for local.", json!({"type":"object","properties":{"kind":{"type":"string"},"path":{"type":"string"},"name":{"type":"string"}}})),
        tool("ide_open_project", "Open a local folder by absolute path.", json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]})),
        tool("ide_set_panel", "Collapse or expand left, center, or right panel.", json!({"type":"object","properties":{"panel":{"type":"string"},"collapsed":{"type":"boolean"}},"required":["panel","collapsed"]})),
        tool("ide_settings_open", "Open the settings tab.", json!({"type":"object","properties":{"section":{"type":"string"},"subsection":{"type":"string"},"projectSection":{"type":"string"}}})),
        tool("ide_ssh_connections_list", "List saved SSH/SFTP connections for the open project.", json!({"type":"object","properties":{}})),
        tool("ide_ssh_connections_upsert", "Create or update an SSH/SFTP connection.", json!({"type":"object","properties":{"connection":{"type":"object"}},"required":["connection"]})),
        tool("ide_ssh_connections_delete", "Delete an SSH/SFTP connection by id.", json!({"type":"object","properties":{"id":{"type":"string"}},"required":["id"]})),
        tool("ide_ssh_sidebar", "Open or close the remote connections tree.", json!({"type":"object","properties":{"open":{"type":"boolean"},"connectionId":{"type":"string"}}})),
        tool("ide_ssh_tree", "Read the current remote file tree.", json!({"type":"object","properties":{}})),
        tool("ide_ssh_host_trust", "Accept or reject the pending SSH host key prompt.", json!({"type":"object","properties":{"accept":{"type":"boolean"}},"required":["accept"]})),
        tool("ide_ssh_remote_create", "Create a remote file or directory.", json!({"type":"object","properties":{"connectionId":{"type":"string"},"path":{"type":"string"},"kind":{"type":"string"},"content":{"type":"string"}},"required":["path"]})),
        tool("ide_ssh_remote_delete", "Delete a remote file or directory.", json!({"type":"object","properties":{"connectionId":{"type":"string"},"path":{"type":"string"}},"required":["path"]})),
        tool("ide_ssh_mock_seed", "Seed the in-memory SSH mock filesystem.", json!({"type":"object","properties":{"reset":{"type":"boolean"},"host":{"type":"string"},"port":{"type":"number"},"remoteRoot":{"type":"string"},"fingerprint":{"type":"string"},"files":{"type":"array"}}})),
        tool("ide_ssh_mock_read", "Read a file from the in-memory SSH mock filesystem.", json!({"type":"object","properties":{"host":{"type":"string"},"port":{"type":"number"},"remoteRoot":{"type":"string"},"relPath":{"type":"string"},"path":{"type":"string"}},"required":["host"]})),
        tool("ide_models_list", "List configured AI models.", json!({"type":"object","properties":{}})),
        tool("ide_models_upsert", "Create or update an AI model.", json!({"type":"object","properties":{"model":{"type":"object"}},"required":["model"]})),
        tool("ide_models_delete", "Delete an AI model by id.", json!({"type":"object","properties":{"id":{"type":"string"}},"required":["id"]})),
        tool("ide_automation_get", "Read project automation scripts.", json!({"type":"object","properties":{}})),
        tool("ide_automation_save", "Save project automation prefs.", json!({"type":"object","properties":{"prefs":{"type":"object"}},"required":["prefs"]})),
        tool("ide_file_create", "Create a file in the open project.", json!({"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path"]})),
        tool("ide_file_open", "Open a file tab.", json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]})),
        tool("ide_file_save", "Save a file tab.", json!({"type":"object","properties":{"path":{"type":"string"}}})),
        tool("ide_file_read", "Read an open or project file.", json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]})),
        tool("ide_file_close", "Close a file tab.", json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]})),
        tool("ide_editor_insert", "Insert or replace text in the active editor.", json!({"type":"object","properties":{"text":{"type":"string"},"from":{"type":"number"},"to":{"type":"number"},"clear":{"type":"boolean"}},"required":["text"]})),
        tool("ide_editor_select", "Select a range in the active editor.", json!({"type":"object","properties":{"from":{"type":"number"},"to":{"type":"number"},"startLine":{"type":"number"},"startColumn":{"type":"number"},"endLine":{"type":"number"},"endColumn":{"type":"number"}}})),
        tool("ide_editor_selection", "Read the current editor selection.", json!({"type":"object","properties":{}})),
        tool("ide_editor_context_menu", "Select text, open the editor context menu, optionally click an item.", json!({"type":"object","properties":{"from":{"type":"number"},"to":{"type":"number"},"itemId":{"type":"string"},"itemLabel":{"type":"string"}}})),
        tool("ide_chat_new", "Create a new agent chat tab.", json!({"type":"object","properties":{}})),
        tool("ide_chat_set_mode", "Set chat mode: ask, plan, agent, general, terminal, browser.", json!({"type":"object","properties":{"mode":{"type":"string"},"sessionId":{"type":"string"}},"required":["mode"]})),
        tool("ide_chat_set_model", "Select the model for a chat session.", json!({"type":"object","properties":{"modelId":{"type":"string"},"sessionId":{"type":"string"}},"required":["modelId"]})),
        tool("ide_chat_set_request", "Set chat sampling settings.", json!({"type":"object","properties":{"request":{"type":"object"},"sessionId":{"type":"string"}},"required":["request"]})),
        tool("ide_chat_send", "Send a message in the agent chat. This calls the selected model.", json!({"type":"object","properties":{"text":{"type":"string"},"sessionId":{"type":"string"},"timeoutMs":{"type":"number"}},"required":["text"]})),
        tool("ide_chat_messages", "Read chat messages.", json!({"type":"object","properties":{"sessionId":{"type":"string"}}})),
        tool("ide_chat_copy_history", "Return the same JSON dump as Copy history.", json!({"type":"object","properties":{"sessionId":{"type":"string"}}})),
        tool("ide_chat_wait_idle", "Wait until the chat session is idle.", json!({"type":"object","properties":{"sessionId":{"type":"string"},"timeoutMs":{"type":"number"}}})),
        tool("ui_snapshot", "List visible interactive elements.", json!({"type":"object","properties":{"rootSelector":{"type":"string"},"limit":{"type":"number"}}})),
        tool("ui_query", "Find elements by selector, text, role, or label.", json!({"type":"object","properties":{"selector":{"type":"string"},"text":{"type":"string"},"role":{"type":"string"},"label":{"type":"string"}}})),
        tool("ui_click", "Click, double-click, or right-click an element.", json!({"type":"object","properties":{"ref":{"type":"string"},"selector":{"type":"string"},"text":{"type":"string"},"button":{"type":"string"},"double":{"type":"boolean"}}})),
        tool("ui_type", "Type into an input, contenteditable, or CodeMirror.", json!({"type":"object","properties":{"ref":{"type":"string"},"selector":{"type":"string"},"text":{"type":"string"},"clear":{"type":"boolean"}},"required":["text"]})),
        tool("ui_press_key", "Press a key or shortcut.", json!({"type":"object","properties":{"key":{"type":"string"}},"required":["key"]})),
        tool("ui_wait_for", "Wait for a selector, text, or IDE condition.", json!({"type":"object","properties":{"selector":{"type":"string"},"text":{"type":"string"},"state":{"type":"string"},"condition":{"type":"string"},"timeoutMs":{"type":"number"}}})),
    ]
}

fn tool(name: &str, description: &str, schema: Value) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": schema
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn parse_stored_reads_flag_port_token() {
        let stored = parse_stored(Some(r#"{"enabled":true,"port":19001,"token":"abc"}"#));
        assert!(stored.enabled);
        assert_eq!(stored.port, 19001);
        assert_eq!(stored.token, "abc");
    }

    #[test]
    fn origin_and_bearer_checks() {
        assert!(origin_blocked(&[("Origin".into(), "http://evil".into())]));
        assert!(!origin_blocked(&[]));
        assert!(bearer_ok(&[("Authorization".into(), "Bearer secret".into())], "secret"));
        assert!(!bearer_ok(&[("Authorization".into(), "Bearer other".into())], "secret"));
        assert!(!bearer_ok(&[], "secret"));
    }

    #[test]
    fn env_flag_accepts_one() {
        std::env::set_var("ICODER_MCP_TEST_FLAG", "1");
        assert!(env_flag("ICODER_MCP_TEST_FLAG"));
        std::env::remove_var("ICODER_MCP_TEST_FLAG");
        assert!(!env_flag("ICODER_MCP_TEST_FLAG"));
    }

    #[tokio::test]
    async fn rejects_missing_bearer_and_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let _ = handle_socket_auth_only(socket, "secret").await;
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        client
            .write_all(b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\n{}")
            .await
            .unwrap();
        let mut buf = vec![0u8; 256];
        let n = client.read(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf[..n]);
        assert!(text.contains("401"), "{text}");
    }

    #[tokio::test]
    async fn initialize_with_token() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let req = {
                let mut socket = socket;
                let req = read_http(&mut socket).await.unwrap();
                assert!(!origin_blocked(&req.headers));
                assert!(bearer_ok(&req.headers, "secret"));
                let body = handle_mcp_initialize_only(&req.body).await;
                write_http(&mut socket, 200, "application/json", body.as_bytes())
                    .await
                    .unwrap();
            };
            let _ = req;
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let payload = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#;
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
            payload.len()
        );
        client.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        client.read_to_end(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf);
        assert!(text.contains("i-coder-ide"), "{text}");
        assert!(text.contains("2025-03-26"), "{text}");
    }

    async fn handle_mcp_initialize_only(body: &[u8]) -> String {
        let value: Value = serde_json::from_slice(body).unwrap();
        json!({
            "jsonrpc": "2.0",
            "id": value.get("id"),
            "result": initialize_result(&value),
        })
        .to_string()
    }

    async fn handle_socket_auth_only(mut socket: TcpStream, token: &str) -> Result<(), String> {
        let req = read_http(&mut socket).await?;
        if origin_blocked(&req.headers) {
            write_http(&mut socket, 403, "text/plain", b"origin forbidden").await?;
            return Ok(());
        }
        if !bearer_ok(&req.headers, token) {
            write_http(&mut socket, 401, "text/plain", b"unauthorized").await?;
            return Ok(());
        }
        write_http(&mut socket, 200, "text/plain", b"ok").await?;
        Ok(())
    }
}
