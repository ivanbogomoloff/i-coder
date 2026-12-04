use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::{connect_async, tungstenite::Message};

use super::policy::allow_document;
use super::stream;

const LOG_LIMIT: usize = 40;

#[derive(Clone, Serialize)]
pub struct PageLog {
    #[serde(rename = "type")]
    pub kind: String,
    pub message: String,
}

pub struct Shared {
    pub app: AppHandle,
    pub session: String,
    pub preview: AtomicBool,
    pub logs: Mutex<VecDeque<PageLog>>,
    pub url: Mutex<String>,
    /// Main-frame http(s) navigation is waiting for DOMContentLoaded or load.
    pub pending_load: AtomicBool,
    /// Bumps once when that document becomes ready. `browser_open` waits on it.
    pub ready_gen: AtomicU64,
}

#[derive(Clone)]
pub struct Cdp {
    tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    next_id: Arc<AtomicU64>,
}

pub struct SocketTasks {
    pub reader: tokio::task::JoinHandle<()>,
    pub writer: tokio::task::JoinHandle<()>,
}

impl Cdp {
    pub async fn connect(
        app: AppHandle,
        url: &str,
        session: String,
    ) -> Result<(Self, Arc<Shared>, SocketTasks), String> {
        let stream = tokio::time::timeout(std::time::Duration::from_secs(5), connect_async(url))
            .await
            .map_err(|_| "не удалось подключиться к браузеру".to_string())?
            .map_err(|err| err.to_string())?
            .0;
        let (mut sink, mut stream) = stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let shared = Arc::new(Shared {
            app,
            session,
            preview: AtomicBool::new(false),
            logs: Mutex::new(VecDeque::new()),
            url: Mutex::new(String::new()),
            pending_load: AtomicBool::new(false),
            ready_gen: AtomicU64::new(0),
        });
        let cdp = Cdp {
            tx,
            pending: pending.clone(),
            next_id: Arc::new(AtomicU64::new(1)),
        };
        let writer = tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                if sink.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        });
        let reader_cdp = cdp.clone();
        let reader_shared = shared.clone();
        let reader_pending = pending.clone();
        let reader = tokio::spawn(async move {
            while let Some(item) = stream.next().await {
                let Ok(message) = item else { break };
                let text = match message {
                    Message::Text(text) => text.to_string(),
                    Message::Binary(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                    Message::Close(_) => break,
                    _ => continue,
                };
                let Ok(value) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if let Some(id) = value.get("id").and_then(|v| v.as_u64()) {
                    let reply = lock(&reader_pending).remove(&id);
                    if let Some(tx) = reply {
                        let result = if let Some(err) = value.get("error") {
                            Err(err
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("ошибка браузера")
                                .to_string())
                        } else {
                            Ok(value.get("result").cloned().unwrap_or(Value::Null))
                        };
                        let _ = tx.send(result);
                    }
                    continue;
                }
                if let Some(method) = value.get("method").and_then(|v| v.as_str()) {
                    let params = value.get("params").cloned().unwrap_or(Value::Null);
                    handle_event(&reader_cdp, &reader_shared, method, &params);
                }
            }
            fail_pending(&reader_pending);
        });
        Ok((cdp, shared, SocketTasks { reader, writer }))
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        lock(&self.pending).insert(id, tx);
        let body = json!({ "id": id, "method": method, "params": params }).to_string();
        if self.tx.send(body).is_err() {
            lock(&self.pending).remove(&id);
            return Err("соединение с браузером закрыто".into());
        }
        match tokio::time::timeout(std::time::Duration::from_secs(15), rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("соединение с браузером закрыто".into()),
            Err(_) => {
                lock(&self.pending).remove(&id);
                Err("браузер не ответил вовремя".into())
            }
        }
    }

    pub fn fire(&self, method: &str, params: Value) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({ "id": id, "method": method, "params": params }).to_string();
        let _ = self.tx.send(body);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

fn fail_pending(pending: &Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>) {
    for (_, tx) in lock(pending).drain() {
        let _ = tx.send(Err("соединение с браузером закрыто".into()));
    }
}

pub fn push_log(shared: &Shared, kind: &str, message: &str) {
    let mut logs = lock(&shared.logs);
    remember_log(&mut logs, kind, message);
}

/// `console.log` / `console.info` share `log`. Warnings stay `warn` so they are not dropped as noise.
pub fn console_kind(level: &str) -> Option<&'static str> {
    match level {
        "error" => Some("error"),
        "warning" => Some("warn"),
        "log" | "info" => Some("log"),
        _ => None,
    }
}

fn log_is_important(kind: &str) -> bool {
    matches!(kind, "error" | "warn" | "exception" | "network")
}

/// Keep the newest `LOG_LIMIT` lines, but never evict an error, warning, exception, or failed
/// request to make room for `console.log`.
fn remember_log(logs: &mut VecDeque<PageLog>, kind: &str, message: &str) {
    let message: String = message.chars().take(500).collect();
    if message.is_empty() {
        return;
    }
    if logs.len() >= LOG_LIMIT {
        if let Some(idx) = logs.iter().position(|entry| !log_is_important(&entry.kind)) {
            logs.remove(idx);
        } else if log_is_important(kind) {
            logs.pop_front();
        } else {
            return;
        }
    }
    logs.push_back(PageLog {
        kind: kind.to_string(),
        message,
    });
}

fn note_document_ready(shared: &Shared) {
    if shared.pending_load.swap(false, Ordering::SeqCst) {
        shared.ready_gen.fetch_add(1, Ordering::SeqCst);
    }
}

pub fn take_logs(shared: &Shared) -> Vec<PageLog> {
    lock(&shared.logs).drain(..).collect()
}

fn handle_event(cdp: &Cdp, shared: &Shared, method: &str, params: &Value) {
    match method {
        "Fetch.requestPaused" => {
            let Some(request_id) = json_id(params.get("requestId")) else {
                return;
            };
            let url = params
                .get("request")
                .and_then(|v| v.get("url"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if allow_document(url) {
                cdp.fire("Fetch.continueRequest", json!({ "requestId": request_id }));
            } else {
                cdp.fire(
                    "Fetch.failRequest",
                    json!({ "requestId": request_id, "errorReason": "Aborted" }),
                );
            }
        }
        "Page.frameNavigated" => {
            let frame = params.get("frame").cloned().unwrap_or(Value::Null);
            if frame.get("parentId").is_some() {
                return;
            }
            let url = frame.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if !allow_document(url) {
                cdp.fire("Page.stopLoading", json!({}));
                let back = lock(&shared.url).clone();
                if back.starts_with("http://") || back.starts_with("https://") {
                    cdp.fire("Page.navigate", json!({ "url": back }));
                }
                return;
            }
            if url.starts_with("http://") || url.starts_with("https://") {
                *lock(&shared.url) = url.to_string();
                shared.pending_load.store(true, Ordering::SeqCst);
                let _ = shared.app.emit(
                    "browser-location",
                    json!({ "url": url, "session": shared.session }),
                );
            }
        }
        "Page.domContentEventFired" | "Page.loadEventFired" => {
            note_document_ready(shared);
        }
        "Page.screencastFrame" => {
            if let Some(session) = params.get("sessionId") {
                cdp.fire("Page.screencastFrameAck", json!({ "sessionId": session }));
            }
            if !shared.preview.load(Ordering::Relaxed) {
                return;
            }
            let Some(data) = params.get("data").and_then(|v| v.as_str()) else {
                return;
            };
            stream::publish_encoded(data);
        }
        "Runtime.consoleAPICalled" => {
            let level = params.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let Some(kind) = console_kind(level) else {
                return;
            };
            push_log(shared, kind, &console_text(params));
        }
        "Runtime.exceptionThrown" => {
            let details = params
                .get("exceptionDetails")
                .cloned()
                .unwrap_or(Value::Null);
            let text = details
                .get("exception")
                .and_then(|v| v.get("description"))
                .and_then(|v| v.as_str())
                .or_else(|| details.get("text").and_then(|v| v.as_str()))
                .unwrap_or("uncaught");
            push_log(shared, "exception", text);
        }
        "Network.responseReceived" => {
            let response = params.get("response").cloned().unwrap_or(Value::Null);
            let status = response.get("status").and_then(|v| v.as_u64()).unwrap_or(0);
            if status < 400 {
                return;
            }
            let url = response.get("url").and_then(|v| v.as_str()).unwrap_or("");
            push_log(shared, "network", &format!("{status} {url}"));
        }
        _ => {}
    }
}

fn console_text(params: &Value) -> String {
    let Some(args) = params.get("args").and_then(|v| v.as_array()) else {
        return String::new();
    };
    args.iter()
        .filter_map(|arg| {
            arg.get("value")
                .and_then(value_text)
                .or_else(|| {
                    arg.get("description")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                })
                .or_else(|| {
                    arg.get("unserializableValue")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn value_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn json_id(value: Option<&Value>) -> Option<String> {
    let value = value?;
    value
        .as_str()
        .map(str::to_string)
        .or_else(|| value.as_i64().map(|n| n.to_string()))
}

pub fn local_page_ws(port: u16, list: &Value) -> Option<String> {
    for page in list.as_array()? {
        if page.get("type").and_then(|v| v.as_str()) != Some("page") {
            continue;
        }
        let raw = page.get("webSocketDebuggerUrl").and_then(|v| v.as_str())?;
        if let Some(ws) = loopback_ws(port, raw, "/devtools/page/") {
            return Some(ws);
        }
    }
    None
}

pub fn local_target_ws(port: u16, list: &Value, target_id: &str) -> Option<String> {
    for page in list.as_array()? {
        if page.get("id").and_then(|v| v.as_str()) != Some(target_id) {
            continue;
        }
        if page.get("type").and_then(|v| v.as_str()) != Some("page") {
            continue;
        }
        let raw = page.get("webSocketDebuggerUrl").and_then(|v| v.as_str())?;
        return loopback_ws(port, raw, "/devtools/page/");
    }
    None
}

pub fn local_browser_ws(port: u16, version: &Value) -> Option<String> {
    let raw = version
        .get("webSocketDebuggerUrl")
        .and_then(|v| v.as_str())?;
    loopback_ws(port, raw, "/devtools/browser/")
}

fn loopback_ws(port: u16, raw: &str, prefix: &str) -> Option<String> {
    let parsed = tauri::Url::parse(raw).ok()?;
    let path = parsed.path();
    if !path.starts_with(prefix) || path.contains("..") {
        return None;
    }
    Some(format!("ws://127.0.0.1:{port}{path}"))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::local_page_ws;
    use serde_json::json;

    #[test]
    fn page_socket_stays_on_loopback() {
        let list = json!([
            {"type": "browser", "webSocketDebuggerUrl": "ws://evil.example/devtools/browser/x"},
            {"type": "page", "webSocketDebuggerUrl": "ws://127.0.0.1:9/devtools/page/abc"}
        ]);
        assert_eq!(
            local_page_ws(4321, &list).as_deref(),
            Some("ws://127.0.0.1:4321/devtools/page/abc")
        );
    }

    #[test]
    fn browser_socket_stays_on_loopback() {
        let version = json!({
            "webSocketDebuggerUrl": "ws://evil.example/devtools/browser/guid"
        });
        assert_eq!(
            super::local_browser_ws(4321, &version).as_deref(),
            Some("ws://127.0.0.1:4321/devtools/browser/guid")
        );
        assert!(super::local_browser_ws(
            4321,
            &json!({ "webSocketDebuggerUrl": "ws://127.0.0.1/devtools/page/x" })
        )
        .is_none());
    }

    #[test]
    fn console_kind_keeps_log_info_and_warnings() {
        assert_eq!(super::console_kind("log"), Some("log"));
        assert_eq!(super::console_kind("info"), Some("log"));
        assert_eq!(super::console_kind("warning"), Some("warn"));
        assert_eq!(super::console_kind("error"), Some("error"));
        assert_eq!(super::console_kind("debug"), None);
    }

    #[test]
    fn noisy_logs_do_not_evict_errors() {
        let mut logs = VecDeque::new();
        super::remember_log(&mut logs, "error", "boom");
        super::remember_log(&mut logs, "exception", "uncaught");
        super::remember_log(&mut logs, "network", "404 http://localhost/missing");
        for i in 0..super::LOG_LIMIT + 10 {
            super::remember_log(&mut logs, "log", &format!("noise {i}"));
        }
        assert!(logs.len() <= super::LOG_LIMIT);
        assert!(logs.iter().any(|entry| entry.kind == "error" && entry.message == "boom"));
        assert!(logs.iter().any(|entry| entry.kind == "exception"));
        assert!(logs.iter().any(|entry| entry.kind == "network"));
    }

    #[test]
    fn full_error_buffer_drops_new_logs() {
        let mut logs = VecDeque::new();
        for i in 0..super::LOG_LIMIT {
            super::remember_log(&mut logs, "error", &format!("err {i}"));
        }
        super::remember_log(&mut logs, "log", "ignored noise");
        assert_eq!(logs.len(), super::LOG_LIMIT);
        assert!(logs.iter().all(|entry| entry.kind == "error"));
        assert!(logs.iter().any(|entry| entry.message == "err 0"));
    }

    #[test]
    fn target_socket_matches_id() {
        let list = json!([
            {"id": "other", "type": "page", "webSocketDebuggerUrl": "ws://127.0.0.1/devtools/page/other"},
            {"id": "mine", "type": "page", "webSocketDebuggerUrl": "ws://evil.example/devtools/page/mine"}
        ]);
        assert_eq!(
            super::local_target_ws(4321, &list, "mine").as_deref(),
            Some("ws://127.0.0.1:4321/devtools/page/mine")
        );
    }
}
