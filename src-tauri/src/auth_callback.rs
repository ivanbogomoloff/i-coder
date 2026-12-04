use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::Emitter;

struct ListenSlot {
    stop: std::sync::Arc<AtomicBool>,
    port: u16,
}

fn slot() -> &'static Mutex<Option<ListenSlot>> {
    static SLOT: OnceLock<Mutex<Option<ListenSlot>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, serde::Serialize)]
struct DesktopAuthCallback {
    code: String,
    state: String,
}

/// Bind 127.0.0.1 and return the port. The browser is sent here because macOS
/// does not register the icoder:// scheme for an unpackaged dev binary.
#[tauri::command]
pub fn listen_desktop_auth(app: tauri::AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|err| err.to_string())?;
    let port = listener.local_addr().map_err(|err| err.to_string())?.port();
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    {
        let mut guard = slot().lock().map_err(|err| err.to_string())?;
        if let Some(prev) = guard.replace(ListenSlot {
            stop: stop.clone(),
            port,
        }) {
            prev.stop.store(true, Ordering::Relaxed);
            let _ = TcpStream::connect(("127.0.0.1", prev.port));
        }
    }
    std::thread::spawn(move || serve_auth_callback(app, listener, stop));
    Ok(port)
}

fn serve_auth_callback(app: tauri::AppHandle, listener: TcpListener, stop: std::sync::Arc<AtomicBool>) {
    let _ = listener.set_nonblocking(true);
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    loop {
        if stop.load(Ordering::Relaxed) || std::time::Instant::now() > deadline {
            return;
        }
        let (mut stream, addr) = match listener.accept() {
            Ok(conn) => conn,
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(_) => return,
        };
        if stop.load(Ordering::Relaxed) || !addr.ip().is_loopback() {
            let _ = write_page(&mut stream);
            return;
        }
        if let Some((code, state)) = read_callback(&mut stream) {
            let _ = app.emit(
                "desktop-auth-callback",
                DesktopAuthCallback { code, state },
            );
        }
        let _ = write_page(&mut stream);
        return;
    }
}

fn read_callback(stream: &mut TcpStream) -> Option<(String, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).ok()?;
    let text = std::str::from_utf8(&buf[..n]).ok()?;
    let line = text.lines().next()?;
    let rest = line.strip_prefix("GET ")?;
    let path = rest.split(' ').next()?;
    let query = path.strip_prefix("/callback?")?;
    let mut code = None;
    let mut state = None;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        let value = percent_decode(value);
        match key {
            "code" => code = Some(value),
            "state" => state = Some(value),
            _ => {}
        }
    }
    let code = code?;
    let state = state?;
    if !valid_token(&code) || !valid_token(&state) {
        return None;
    }
    Some((code, state))
}

fn valid_token(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_default()
}

fn write_page(stream: &mut TcpStream) -> std::io::Result<()> {
    let body = "<!doctype html><meta charset=\"utf-8\"><title>i-coder</title><p>Вернитесь в приложение. Эту вкладку можно закрыть.</p>";
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}
