use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct StoredCookie {
    host: String,
    name: String,
    value: String,
    secure: bool,
    path: String,
    #[serde(default)]
    expires_unix: Option<i64>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct CookieFile {
    cookies: Vec<StoredCookie>,
}

struct CookieJar {
    cookies: Vec<StoredCookie>,
}

fn restrict_cookie_file(path: &std::path::Path) {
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

impl CookieJar {
    fn load(path: &std::path::Path) -> Self {
        let Ok(text) = std::fs::read_to_string(path) else {
            return Self { cookies: Vec::new() };
        };
        let file: CookieFile = serde_json::from_str(&text).unwrap_or_default();
        Self { cookies: file.cookies }
    }

    fn save(&self, path: &std::path::Path) {
        let file = CookieFile {
            cookies: self.cookies.clone(),
        };
        let Ok(text) = serde_json::to_string(&file) else {
            return;
        };
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_err() {
            return;
        }
        restrict_cookie_file(&tmp);
        #[cfg(windows)]
        {
            let _ = std::fs::remove_file(path);
        }
        if std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return;
        }
        restrict_cookie_file(path);
    }

    fn header_for(&mut self, url: &reqwest::Url) -> Option<String> {
        let now = unix_now();
        self.cookies.retain(|cookie| match cookie.expires_unix {
            Some(exp) => exp > now,
            None => true,
        });
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        let https = url.scheme() == "https";
        let path = url.path();
        let pairs: Vec<String> = self
            .cookies
            .iter()
            .filter(|cookie| cookie_matches(cookie, &host, https, path))
            .map(|cookie| format!("{}={}", cookie.name, cookie.value))
            .collect();
        if pairs.is_empty() {
            None
        } else {
            Some(pairs.join("; "))
        }
    }

    fn store_response(&mut self, url: &reqwest::Url, headers: &reqwest::header::HeaderMap) -> bool {
        let mut changed = false;
        for value in headers.get_all(reqwest::header::SET_COOKIE) {
            let Ok(text) = value.to_str() else { continue };
            if apply_set_cookie(&mut self.cookies, url, text) {
                changed = true;
            }
        }
        changed
    }
}

fn cookie_matches(cookie: &StoredCookie, host: &str, https: bool, path: &str) -> bool {
    if cookie.secure && !https {
        return false;
    }
    let domain = cookie.host.to_ascii_lowercase();
    let host_ok = host == domain || host.ends_with(&format!(".{domain}"));
    if !host_ok {
        return false;
    }
    path == cookie.path || path.starts_with(&cookie.path)
}

fn apply_set_cookie(cookies: &mut Vec<StoredCookie>, url: &reqwest::Url, header: &str) -> bool {
    let Some(cookie) = parse_set_cookie(url, header) else {
        return false;
    };
    cookies.retain(|item| !(item.host == cookie.host && item.name == cookie.name));
    let drop_cookie = cookie.value.is_empty()
        || cookie.expires_unix.is_some_and(|exp| exp <= unix_now());
    if drop_cookie {
        return true;
    }
    cookies.push(cookie);
    true
}

fn parse_set_cookie(url: &reqwest::Url, header: &str) -> Option<StoredCookie> {
    let mut parts = header.split(';');
    let pair = parts.next()?.trim();
    let (name, value) = pair.split_once('=')?;
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let mut cookie = StoredCookie {
        host: url.host_str().unwrap_or("").to_ascii_lowercase(),
        name: name.to_string(),
        value: value.trim().to_string(),
        secure: false,
        path: "/".into(),
        expires_unix: None,
    };
    for attr in parts {
        let attr = attr.trim();
        if attr.is_empty() {
            continue;
        }
        let (key, raw) = attr
            .split_once('=')
            .map(|(key, value)| (key.trim(), value.trim()))
            .unwrap_or((attr, ""));
        match key.to_ascii_lowercase().as_str() {
            "domain" => {
                let domain = raw.trim_start_matches('.').to_ascii_lowercase();
                if !domain.is_empty() {
                    cookie.host = domain;
                }
            }
            "path" => {
                if !raw.is_empty() {
                    cookie.path = raw.to_string();
                }
            }
            "secure" => cookie.secure = true,
            "max-age" => {
                if let Ok(seconds) = raw.parse::<i64>() {
                    cookie.expires_unix = Some(if seconds <= 0 { 0 } else { unix_now() + seconds });
                }
            }
            _ => {}
        }
    }
    Some(cookie)
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Desktop calls the user's own providers directly (BYOK), not only the product hosts.
/// Other schemes stay closed: this client is for http(s) requests.
pub(crate) fn url_allowed(url: &reqwest::Url) -> bool {
    if url.host_str().is_none() {
        return false;
    }
    matches!(url.scheme(), "http" | "https")
}

struct Shared {
    follow: reqwest::Client,
    manual: reqwest::Client,
    jar: Mutex<CookieJar>,
    jar_path: Mutex<Option<PathBuf>>,
}

pub struct HttpState {
    shared: Arc<Shared>,
    port: Mutex<u16>,
}

impl HttpState {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Shared {
                follow: build_client(false),
                manual: build_client(true),
                jar: Mutex::new(CookieJar { cookies: Vec::new() }),
                jar_path: Mutex::new(None),
            }),
            port: Mutex::new(0),
        }
    }

    /// Client for requests the desktop makes itself (LSP artifact downloads), without the webview.
    pub fn follow_client(&self) -> reqwest::Client {
        self.shared.follow.clone()
    }

    /// `Cookie` header for a request to `url`, from the same session the webview uses.
    pub fn cookie_header(&self, url: &reqwest::Url) -> Option<String> {
        let mut jar = self.shared.jar.lock().ok()?;
        jar.header_for(url)
    }
}

fn build_client(manual: bool) -> reqwest::Client {
    build_client_with_proxy(manual, None).expect("http client")
}

fn build_client_with_proxy(
    manual: bool,
    proxy_url: Option<&str>,
) -> Result<reqwest::Client, String> {
    let redirect = if manual {
        reqwest::redirect::Policy::custom(|attempt| attempt.stop())
    } else {
        reqwest::redirect::Policy::limited(10)
    };
    let mut builder = reqwest::Client::builder()
        .redirect(redirect)
        .user_agent("i-coder-desktop")
        .connect_timeout(Duration::from_secs(15))
        // gzip/br would buffer an SSE body until the stream ends.
        .gzip(false)
        .brotli(false)
        .deflate(false);
    if let Some(raw) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        let proxy = reqwest::Proxy::all(raw).map_err(|err| format!("Некорректный proxy: {err}"))?;
        builder = builder.proxy(proxy);
    }
    builder.build().map_err(|err| err.to_string())
}

fn error_chain(err: &impl std::error::Error) -> String {
    let mut out = err.to_string();
    let mut src = err.source();
    while let Some(next) = src {
        out.push_str(": ");
        out.push_str(&next.to_string());
        src = next.source();
    }
    out
}

fn describe_url(url: &reqwest::Url) -> String {
    let host = url.host_str().unwrap_or("");
    let port = match url.port() {
        Some(port) => format!(":{port}"),
        None => String::new(),
    };
    let path = url.path();
    let path = if let Some(pos) = path.find("/storage-proxy/u/") {
        format!("{}…", &path[..pos + "/storage-proxy/u".len()])
    } else if path.len() > 96 {
        format!("{}…", &path[..96])
    } else {
        path.to_string()
    };
    format!("{}://{host}{port}{path}", url.scheme())
}

pub fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("http-cookies.json");
    let loaded = CookieJar::load(&path);
    let state = app.state::<HttpState>();
    *state
        .shared
        .jar
        .lock()
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))? = loaded;
    *state
        .shared
        .jar_path
        .lock()
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))? = Some(path);
    let port = spawn_loopback(state.shared.clone())?;
    *state
        .port
        .lock()
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))? = port;
    eprintln!("desktop-http loopback 127.0.0.1:{port}");
    Ok(())
}

#[tauri::command]
pub fn http_loopback(state: tauri::State<'_, HttpState>) -> Result<u16, String> {
    let port = *state.port.lock().map_err(|err| err.to_string())?;
    if port == 0 {
        return Err("Локальный HTTP-прокси не запущен".into());
    }
    Ok(port)
}

fn spawn_loopback(shared: Arc<Shared>) -> Result<u16, String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("desktop-http".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("desktop http runtime");
            rt.block_on(async move {
                let listener = match TcpListener::bind("127.0.0.1:0").await {
                    Ok(listener) => listener,
                    Err(err) => {
                        let _ = tx.send(Err(err.to_string()));
                        return;
                    }
                };
                let port = match listener.local_addr() {
                    Ok(addr) => addr.port(),
                    Err(err) => {
                        let _ = tx.send(Err(err.to_string()));
                        return;
                    }
                };
                if tx.send(Ok(port)).is_err() {
                    return;
                }
                loop {
                    let Ok((socket, _)) = listener.accept().await else {
                        break;
                    };
                    let shared = shared.clone();
                    tokio::spawn(async move {
                        if let Err(err) = handle_socket(socket, shared).await {
                            eprintln!("desktop-http loopback: {err}");
                        }
                    });
                }
            });
        })
        .map_err(|err| err.to_string())?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Локальный HTTP-прокси не поднялся".to_string())?
}

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;

async fn handle_socket(mut socket: TcpStream, shared: Arc<Shared>) -> Result<(), String> {
    let _ = socket.set_nodelay(true);
    let (method, headers, body) = match read_request(&mut socket).await {
        Ok(parts) => parts,
        Err(err) => {
            let _ = write_plain(&mut socket, 400, &err).await;
            return Err(err);
        }
    };
    if method.eq_ignore_ascii_case("OPTIONS") {
        write_preflight(&mut socket, &headers).await?;
        return Ok(());
    }
    if let Err(err) = proxy_request(&mut socket, &shared, &method, &headers, body).await {
        let _ = write_plain(&mut socket, 502, &err).await;
        return Err(err);
    }
    Ok(())
}

async fn read_request(socket: &mut TcpStream) -> Result<(String, Vec<(String, String)>, Vec<u8>), String> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err("Слишком большие заголовки".into());
        }
        let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
        if n == 0 {
            return Err("Соединение закрыто".into());
        }
        buf.extend_from_slice(&tmp[..n]);
    };
    let head = std::str::from_utf8(&buf[..header_end]).map_err(|_| "Заголовки не UTF-8".to_string())?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    if method.is_empty() {
        return Err("Пустой запрос".into());
    }
    let mut headers = Vec::new();
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        headers.push((name.trim().to_string(), value.trim().to_string()));
    }
    let mut body = buf[header_end + 4..].to_vec();
    if method.eq_ignore_ascii_case("OPTIONS") {
        return Ok((method, headers, Vec::new()));
    }
    // WKWebView sends Expect: 100-continue on a POST body and will not transmit
    // the body until the interim response arrives. Without it the load dies as
    // TypeError "Load failed" and the request never reaches the upstream.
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
    if header_value(&headers, "transfer-encoding")
        .unwrap_or("")
        .to_ascii_lowercase()
        .contains("chunked")
    {
        body = read_chunked(socket, body).await?;
    } else if let Some(len) = header_value(&headers, "content-length").and_then(|v| v.parse::<usize>().ok()) {
        if len > MAX_BODY_BYTES {
            return Err("Тело запроса слишком большое".into());
        }
        while body.len() < len {
            let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
            if n == 0 {
                return Err("Тело запроса оборвалось".into());
            }
            body.extend_from_slice(&tmp[..n]);
        }
        body.truncate(len);
    } else {
        body.clear();
    }
    Ok((method, headers, body))
}

async fn read_chunked(socket: &mut TcpStream, mut pending: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut tmp = [0u8; 8192];
    let mut out = Vec::new();
    loop {
        let line_end = loop {
            if let Some(pos) = find_subsequence(&pending, b"\r\n") {
                break pos;
            }
            let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
            if n == 0 {
                return Err("Оборвался chunked body".into());
            }
            pending.extend_from_slice(&tmp[..n]);
        };
        let line = std::str::from_utf8(&pending[..line_end]).map_err(|_| "chunk size".to_string())?;
        let size = usize::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16)
            .map_err(|_| "chunk size".to_string())?;
        pending.drain(..line_end + 2);
        if size == 0 {
            return Ok(out);
        }
        if out.len() + size > MAX_BODY_BYTES {
            return Err("Тело запроса слишком большое".into());
        }
        while pending.len() < size + 2 {
            let n = socket.read(&mut tmp).await.map_err(|err| err.to_string())?;
            if n == 0 {
                return Err("Оборвался chunked body".into());
            }
            pending.extend_from_slice(&tmp[..n]);
        }
        out.extend_from_slice(&pending[..size]);
        pending.drain(..size + 2);
    }
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .rev()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

fn hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
            | "host"
            | "content-length"
            | "expect"
            | "accept-encoding"
            | "cookie"
            | "origin"
            | "referer"
            | "content-encoding"
    ) || name.to_ascii_lowercase().starts_with("x-desktop-")
        || name.to_ascii_lowercase().starts_with("access-control-")
}

fn null_body_status(status: u16) -> bool {
    matches!(status, 204 | 205 | 304)
}

async fn proxy_request(
    socket: &mut TcpStream,
    shared: &Shared,
    method: &str,
    headers: &[(String, String)],
    body: Vec<u8>,
) -> Result<(), String> {
    let target = header_value(headers, "x-desktop-target").unwrap_or("").trim();
    let url = reqwest::Url::parse(target).map_err(|_| format!("Некорректный URL: {target}"))?;
    if !url_allowed(&url) {
        return Err(format!("URL не разрешён: {target}"));
    }
    let credentials = header_value(headers, "x-desktop-credentials").unwrap_or("same-origin");
    let redirect = header_value(headers, "x-desktop-redirect").unwrap_or("follow");
    let proxy_url = header_value(headers, "x-desktop-proxy").map(str::trim).filter(|s| !s.is_empty());
    let req_method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|err| err.to_string())?;
    let mut builder = reqwest::Request::new(req_method, url.clone());
    let out_headers = builder.headers_mut();
    for (key, value) in headers {
        if hop_by_hop(key) {
            continue;
        }
        let Ok(name) = reqwest::header::HeaderName::from_bytes(key.as_bytes()) else {
            continue;
        };
        let Ok(header_value) = reqwest::header::HeaderValue::from_str(value) else {
            continue;
        };
        out_headers.append(name, header_value);
    }
    if credentials == "include" {
        let cookie = shared
            .jar
            .lock()
            .map_err(|err| err.to_string())?
            .header_for(&url);
        if let Some(cookie) = cookie {
            if let Ok(value) = reqwest::header::HeaderValue::from_str(&cookie) {
                builder.headers_mut().insert(reqwest::header::COOKIE, value);
            }
        }
    }
    if !body.is_empty() {
        *builder.body_mut() = Some(body.into());
    }
    let owned_client = if let Some(proxy) = proxy_url {
        Some(build_client_with_proxy(redirect == "manual", Some(proxy))?)
    } else {
        None
    };
    let client = match owned_client.as_ref() {
        Some(c) => c,
        None if redirect == "manual" => &shared.manual,
        None => &shared.follow,
    };
    let described = describe_url(&url);
    eprintln!("desktop-http {method} {described}");
    let started = Instant::now();
    let mut response = match client.execute(builder).await {
        Ok(response) => response,
        Err(err) => {
            let message = error_chain(&err);
            eprintln!("desktop-http {method} {described} error: {message}");
            return Err(message);
        }
    };
    if credentials == "include" {
        let changed = shared
            .jar
            .lock()
            .map_err(|err| err.to_string())?
            .store_response(&url, response.headers());
        if changed {
            let path = shared.jar_path.lock().map_err(|err| err.to_string())?.clone();
            if let Some(path) = path {
                shared.jar.lock().map_err(|err| err.to_string())?.save(&path);
            }
        }
    }
    let status = response.status().as_u16();
    eprintln!(
        "desktop-http {method} {described} -> {status} {}ms",
        started.elapsed().as_millis()
    );
    let mut copied = Vec::new();
    for (key, value) in response.headers().iter() {
        let name = key.as_str();
        if hop_by_hop(name) || name.eq_ignore_ascii_case("set-cookie") {
            continue;
        }
        let Ok(text) = value.to_str() else { continue };
        if text.bytes().any(|b| b == b'\r' || b == b'\n') {
            continue;
        }
        copied.push((name.to_string(), text.to_string()));
    }
    write_head(socket, status, &copied, null_body_status(status) || method.eq_ignore_ascii_case("HEAD")).await?;
    if null_body_status(status) || method.eq_ignore_ascii_case("HEAD") {
        eprintln!("desktop-http {method} {described} stream end 0B 0 chunks {}ms", started.elapsed().as_millis());
        return Ok(());
    }
    let content_type = copied
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("content-type"))
        .map(|(_, value)| value.as_str())
        .unwrap_or("-");
    let mut body_bytes: u64 = 0;
    let mut body_chunks: u64 = 0;
    loop {
        let chunk = response.chunk().await;
        match chunk {
            Ok(Some(bytes)) => {
                body_bytes += bytes.len() as u64;
                body_chunks += 1;
                if body_chunks == 1 {
                    eprintln!(
                        "desktop-http {method} {described} stream start {}ms",
                        started.elapsed().as_millis()
                    );
                }
                if write_chunk(socket, &bytes).await.is_err() {
                    eprintln!("desktop-http {method} {described} stream aborted {body_bytes}B {body_chunks} chunks");
                    return Ok(());
                }
            }
            Ok(None) => {
                let _ = write_chunk_end(socket).await;
                eprintln!(
                    "desktop-http {method} {described} stream end {body_bytes}B {body_chunks} chunks {}ms",
                    started.elapsed().as_millis()
                );
                return Ok(());
            }
            Err(err) => {
                let message = error_chain(&err);
                eprintln!(
                    "desktop-http {method} {described} stream error: {message} {body_bytes}B {body_chunks} chunks {content_type} {}ms",
                    started.elapsed().as_millis()
                );
                // Close mid-chunk so the webview sees a failed body read, not an empty 200.
                let _ = socket.shutdown().await;
                return Ok(());
            }
        }
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        304 => "Not Modified",
        400 => "Bad Request",
        403 => "Forbidden",
        502 => "Bad Gateway",
        _ => "OK",
    }
}

async fn write_preflight(socket: &mut TcpStream, headers: &[(String, String)]) -> Result<(), String> {
    let allow = header_value(headers, "access-control-request-headers").unwrap_or("*");
    let allow = if allow.bytes().any(|b| b == b'\r' || b == b'\n') {
        "*"
    } else {
        allow
    };
    let head = format!(
        "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: {allow}\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Max-Age: 600\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    socket.write_all(head.as_bytes()).await.map_err(|err| err.to_string())?;
    socket.flush().await.map_err(|err| err.to_string())
}

async fn write_plain(socket: &mut TcpStream, status: u16, message: &str) -> Result<(), String> {
    let body = message.as_bytes();
    let head = format!(
        "HTTP/1.1 {status} {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: content-type\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reason(status),
        body.len()
    );
    socket.write_all(head.as_bytes()).await.map_err(|err| err.to_string())?;
    socket.write_all(body).await.map_err(|err| err.to_string())?;
    socket.flush().await.map_err(|err| err.to_string())
}

async fn write_head(socket: &mut TcpStream, status: u16, headers: &[(String, String)], empty: bool) -> Result<(), String> {
    let mut names = Vec::new();
    let mut head = format!(
        "HTTP/1.1 {status} {}\r\nAccess-Control-Allow-Origin: *\r\n",
        reason(status)
    );
    for (name, value) in headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
        names.push(name.as_str());
    }
    let expose = if names.is_empty() {
        "content-type".to_string()
    } else {
        names.join(", ")
    };
    head.push_str("Access-Control-Expose-Headers: ");
    head.push_str(&expose);
    head.push_str("\r\n");
    if empty {
        head.push_str("Content-Length: 0\r\n");
    } else {
        head.push_str("Transfer-Encoding: chunked\r\n");
    }
    head.push_str("Connection: close\r\n\r\n");
    socket.write_all(head.as_bytes()).await.map_err(|err| err.to_string())?;
    socket.flush().await.map_err(|err| err.to_string())
}

async fn write_chunk(socket: &mut TcpStream, bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Ok(());
    }
    let head = format!("{:x}\r\n", bytes.len());
    socket.write_all(head.as_bytes()).await.map_err(|err| err.to_string())?;
    socket.write_all(bytes).await.map_err(|err| err.to_string())?;
    socket.write_all(b"\r\n").await.map_err(|err| err.to_string())?;
    socket.flush().await.map_err(|err| err.to_string())
}

async fn write_chunk_end(socket: &mut TcpStream) -> Result<(), String> {
    socket.write_all(b"0\r\n\r\n").await.map_err(|err| err.to_string())?;
    socket.flush().await.map_err(|err| err.to_string())
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_any_http_url() {
        assert!(url_allowed(&reqwest::Url::parse("http://localhost:8787/api/auth/me").unwrap()));
        assert!(url_allowed(&reqwest::Url::parse("http://127.0.0.1:11434/v1/chat/completions").unwrap()));
        assert!(url_allowed(&reqwest::Url::parse("https://i-coder.ru/proxy").unwrap()));
        assert!(url_allowed(&reqwest::Url::parse("https://storage.i-coder.ru/ticket").unwrap()));
        assert!(url_allowed(
            &reqwest::Url::parse("https://foundation-models.api.cloud.ru/v1/chat/completions").unwrap()
        ));
        assert!(url_allowed(&reqwest::Url::parse("http://i-coder.ru").unwrap()));
        assert!(!url_allowed(&reqwest::Url::parse("file:///etc/passwd").unwrap()));
        assert!(!url_allowed(&reqwest::Url::parse("data:text/plain,hi").unwrap()));
    }

    #[test]
    fn describe_url_hides_storage_ticket() {
        let url = reqwest::Url::parse(
            "http://localhost:8789/storage-proxy/u/v1.payload.sig",
        )
        .unwrap();
        assert_eq!(
            describe_url(&url),
            "http://localhost:8789/storage-proxy/u…"
        );
        let api = reqwest::Url::parse("http://localhost:8787/api/auth/me").unwrap();
        assert_eq!(describe_url(&api), "http://localhost:8787/api/auth/me");
    }

    #[test]
    fn stores_and_sends_session_cookie() {
        let url = reqwest::Url::parse("http://localhost:8787/api/auth/email/verify").unwrap();
        let mut cookies = Vec::new();
        assert!(apply_set_cookie(
            &mut cookies,
            &url,
            "icoder_session=abc; Path=/; HttpOnly; SameSite=Lax"
        ));
        let mut jar = CookieJar { cookies };
        let header = jar.header_for(&reqwest::Url::parse("http://localhost:8787/api/auth/me").unwrap());
        assert_eq!(header.as_deref(), Some("icoder_session=abc"));
    }

    #[test]
    fn cookie_file_is_replaced_atomically_and_private() {
        let dir = std::env::temp_dir().join(format!(
            "icoder-cookies-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("http-cookies.json");
        let jar = CookieJar {
            cookies: vec![StoredCookie {
                host: "i-coder.ru".into(),
                name: "icoder_session".into(),
                value: "tok".into(),
                secure: true,
                path: "/".into(),
                expires_unix: None,
            }],
        };
        jar.save(&path);
        assert!(path.exists());
        assert!(!path.with_extension("json.tmp").exists());
        let loaded = CookieJar::load(&path);
        assert_eq!(loaded.cookies.len(), 1);
        assert_eq!(loaded.cookies[0].value, "tok");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn decode_chunked(raw: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut rest = raw;
        loop {
            let Some(pos) = rest.windows(2).position(|w| w == b"\r\n") else {
                break;
            };
            let line = std::str::from_utf8(&rest[..pos]).unwrap();
            let size = usize::from_str_radix(line.trim().split(';').next().unwrap(), 16).unwrap();
            rest = &rest[pos + 2..];
            if size == 0 {
                break;
            }
            out.extend_from_slice(&rest[..size]);
            rest = &rest[size + 2..];
        }
        out
    }

    fn response_body(raw: &[u8]) -> (u16, Vec<u8>) {
        let pos = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = std::str::from_utf8(&raw[..pos]).unwrap();
        let status: u16 = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = &raw[pos + 4..];
        if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            (status, decode_chunked(body))
        } else {
            (status, body.to_vec())
        }
    }

    async fn serve_upstream(chunks: Option<Vec<Vec<u8>>>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = sock.read(&mut tmp).await.unwrap();
                if n == 0 {
                    return;
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            if let Some(chunks) = chunks {
                sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                    .await
                    .unwrap();
                for part in chunks {
                    let head = format!("{:x}\r\n", part.len());
                    sock.write_all(head.as_bytes()).await.unwrap();
                    sock.write_all(&part).await.unwrap();
                    sock.write_all(b"\r\n").await.unwrap();
                    sock.flush().await.unwrap();
                }
                sock.write_all(b"0\r\n\r\n").await.unwrap();
            } else {
                sock.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await
                    .unwrap();
                sock.flush().await.unwrap();
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });
        port
    }

    async fn loopback_exchange(port: u16, upstream: u16) -> Vec<u8> {
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req = format!(
            "POST / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 2\r\nX-Desktop-Target: http://127.0.0.1:{upstream}/\r\nX-Desktop-Credentials: omit\r\nX-Desktop-Redirect: manual\r\n\r\n{{}}"
        );
        client.write_all(req.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(2), client.read_to_end(&mut out))
            .await
            .expect("loopback hung")
            .unwrap();
        out
    }

    #[tokio::test]
    async fn loopback_delivers_chunks_written_before_read() {
        let parts: Vec<Vec<u8>> = b"hello-stream-body"
            .chunks(3)
            .map(|part| part.to_vec())
            .collect();
        let upstream = serve_upstream(Some(parts)).await;
        let shared = Arc::new(Shared {
            follow: build_client(false),
            manual: build_client(true),
            jar: Mutex::new(CookieJar { cookies: Vec::new() }),
            jar_path: Mutex::new(None),
        });
        let port = spawn_loopback(shared).unwrap();
        let raw = loopback_exchange(port, upstream).await;
        let (status, body) = response_body(&raw);
        assert_eq!(status, 200);
        assert_eq!(body, b"hello-stream-body");
    }

    #[tokio::test]
    async fn loopback_answers_100_continue_before_the_body() {
        let upstream = serve_upstream(None).await;
        let shared = Arc::new(Shared {
            follow: build_client(false),
            manual: build_client(true),
            jar: Mutex::new(CookieJar { cookies: Vec::new() }),
            jar_path: Mutex::new(None),
        });
        let port = spawn_loopback(shared).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let head = format!(
            "POST / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 2\r\nExpect: 100-continue\r\nX-Desktop-Target: http://127.0.0.1:{upstream}/\r\nX-Desktop-Credentials: omit\r\nX-Desktop-Redirect: manual\r\n\r\n"
        );
        client.write_all(head.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        let mut tmp = [0u8; 256];
        let interim = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let n = client.read(&mut tmp).await.unwrap();
                assert!(n > 0, "closed before 100 Continue");
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
        })
        .await;
        assert!(interim.is_ok(), "loopback did not send 100 Continue");
        let text = std::str::from_utf8(&buf).unwrap();
        assert!(text.starts_with("HTTP/1.1 100"));
        client.write_all(b"{}").await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(2), client.read_to_end(&mut out))
            .await
            .expect("loopback hung after continue")
            .unwrap();
        let (status, body) = response_body(&out);
        assert_eq!(status, 204);
        assert!(body.is_empty());
    }

    async fn serve_truncated_stream() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = sock.read(&mut tmp).await.unwrap();
                if n == 0 {
                    return;
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            sock.write_all(b"5\r\nhello\r\n").await.unwrap();
            sock.flush().await.unwrap();
        });
        port
    }

    #[tokio::test]
    async fn loopback_drops_truncated_chunked_stream() {
        let upstream = serve_truncated_stream().await;
        let shared = Arc::new(Shared {
            follow: build_client(false),
            manual: build_client(true),
            jar: Mutex::new(CookieJar { cookies: Vec::new() }),
            jar_path: Mutex::new(None),
        });
        let port = spawn_loopback(shared).unwrap();
        let raw = loopback_exchange(port, upstream).await;
        let text = String::from_utf8_lossy(&raw);
        assert!(text.starts_with("HTTP/1.1 200"));
        assert!(text.contains("hello"));
        assert!(
            !raw.windows(5).any(|w| w == b"0\r\n\r\n"),
            "truncated upstream must not be closed as a successful chunked body"
        );
    }

    #[tokio::test]
    async fn loopback_204_does_not_wait_for_close() {
        let upstream = serve_upstream(None).await;
        let shared = Arc::new(Shared {
            follow: build_client(false),
            manual: build_client(true),
            jar: Mutex::new(CookieJar { cookies: Vec::new() }),
            jar_path: Mutex::new(None),
        });
        let port = spawn_loopback(shared).unwrap();
        let raw = loopback_exchange(port, upstream).await;
        let (status, body) = response_body(&raw);
        assert_eq!(status, 204);
        assert!(body.is_empty());
    }
}
