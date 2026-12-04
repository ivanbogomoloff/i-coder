//! Stdio MCP clients. The webview names a command from `.agents/mcp.json`.
//! Frames are one JSON-RPC object per line, not LSP `Content-Length`.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::lsp::isolated_server_command;

const PROTOCOL_VERSION: &str = "2024-11-05";
const START_TIMEOUT: Duration = Duration::from_secs(15);
const CALL_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_TIMEOUT: Duration = Duration::from_millis(400);
const MAX_LINE: usize = 8 * 1024 * 1024;
const MAX_TOOL_TEXT: usize = 20_000;
const MAX_LIST_PAGES: usize = 10;

struct Session {
    child: Child,
    stdin: ChildStdin,
    pending: Arc<Mutex<HashMap<i64, Sender<Value>>>>,
    next_id: i64,
}

#[derive(Default)]
pub struct McpState {
    sessions: Mutex<HashMap<String, Session>>,
    root: Mutex<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    name: String,
    description: String,
    input_schema: Value,
}

#[tauri::command]
pub async fn mcp_start(
    app: AppHandle,
    name: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    root: String,
) -> Result<Vec<McpToolInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || start_session(&app, name, command, args, env, root))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn mcp_call(
    app: AppHandle,
    name: String,
    tool: String,
    arguments_json: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || call_tool(&app, name, tool, arguments_json))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn mcp_stop(app: AppHandle, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<McpState>();
        stop_one(&state, &name);
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn mcp_stop_all(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<McpState>();
        stop_all(&state);
        if let Ok(mut root) = state.root.lock() {
            *root = None;
        }
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

pub fn shutdown_all(app: &AppHandle) {
    let state = app.state::<McpState>();
    stop_all(&state);
}

fn start_session(
    app: &AppHandle,
    name: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    root: String,
) -> Result<Vec<McpToolInfo>, String> {
    validate_name(&name)?;
    validate_command(&command, &args, &env)?;
    let cwd = PathBuf::from(&root);
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Папка проекта не найдена".into());
    }

    let state = app.state::<McpState>();
    let root_changed = state
        .root
        .lock()
        .map_err(|_| "Внутренняя ошибка MCP".to_string())?
        .as_deref()
        != Some(root.as_str());
    if root_changed {
        stop_all(&state);
        *state
            .root
            .lock()
            .map_err(|_| "Внутренняя ошибка MCP".to_string())? = Some(root.clone());
    }
    stop_one(&state, &name);

    let mut cmd = isolated_server_command(&command, &args);
    for (key, value) in &env {
        cmd.env(key, value);
    }
    let mut child = cmd
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Не удалось запустить сервер: {err}"))?;
    let stdin = child.stdin.take().ok_or("Нет stdin у сервера")?;
    let stdout = child.stdout.take().ok_or("Нет stdout у сервера")?;
    let stderr = child.stderr.take().ok_or("Нет stderr у сервера")?;
    let pending = Arc::new(Mutex::new(HashMap::new()));
    spawn_reader(stdout, Arc::clone(&pending));
    spawn_stderr(name.clone(), stderr);

    let mut session = Session {
        child,
        stdin,
        pending,
        next_id: 1,
    };
    match handshake(&mut session) {
        Ok(tools) => {
            state
                .sessions
                .lock()
                .map_err(|_| "Внутренняя ошибка MCP".to_string())?
                .insert(name, session);
            Ok(tools)
        }
        Err(err) => {
            shutdown_session(session);
            Err(err)
        }
    }
}

fn handshake(session: &mut Session) -> Result<Vec<McpToolInfo>, String> {
    request(
        session,
        "initialize",
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": { "tools": {} },
            "clientInfo": { "name": "i-coder", "version": "0.1.0" }
        }),
        START_TIMEOUT,
    )?;
    write_message(
        &mut session.stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }),
    )?;

    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_LIST_PAGES {
        let mut params = serde_json::Map::new();
        if let Some(token) = &cursor {
            params.insert("cursor".into(), Value::String(token.clone()));
        }
        let result = request(session, "tools/list", Value::Object(params), START_TIMEOUT)?;
        tools.extend(tools_from_list(&result)?);
        cursor = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|token| !token.is_empty());
        if cursor.is_none() {
            break;
        }
    }
    Ok(tools)
}

fn call_tool(app: &AppHandle, name: String, tool: String, arguments_json: String) -> Result<String, String> {
    if tool.trim().is_empty() || tool.len() > 256 {
        return Err("Некорректное имя инструмента".into());
    }
    let arguments: Value = serde_json::from_str(&arguments_json).map_err(|_| "arguments не JSON".to_string())?;
    if !arguments.is_object() {
        return Err("arguments должен быть объектом".into());
    }
    let state = app.state::<McpState>();
    let (id, rx, pending) = {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "Внутренняя ошибка MCP".to_string())?;
        let session = sessions.get_mut(&name).ok_or("MCP-сервер не запущен")?;
        let (id, rx) = begin_request(
            session,
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        )?;
        (id, rx, Arc::clone(&session.pending))
    };
    match rx.recv_timeout(CALL_TIMEOUT) {
        Ok(value) => {
            let result = rpc_result(&value)?.clone();
            tool_result_text(&result)
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut waiting) = pending.lock() {
                waiting.remove(&id);
            }
            Err("Таймаут вызова MCP".into())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("MCP-сервер остановился".into()),
    }
}

fn request(session: &mut Session, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
    let (id, rx) = begin_request(session, method, params)?;
    match rx.recv_timeout(timeout) {
        Ok(value) => rpc_result(&value).map(|item| item.clone()),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut waiting) = session.pending.lock() {
                waiting.remove(&id);
            }
            Err("Таймаут подключения MCP".into())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("MCP-сервер остановился".into()),
    }
}

fn begin_request(session: &mut Session, method: &str, params: Value) -> Result<(i64, Receiver<Value>), String> {
    let id = session.next_id;
    session.next_id += 1;
    let (tx, rx) = mpsc::channel();
    session
        .pending
        .lock()
        .map_err(|_| "Внутренняя ошибка MCP".to_string())?
        .insert(id, tx);
    let message = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params
    });
    if let Err(err) = write_message(&mut session.stdin, &message) {
        if let Ok(mut waiting) = session.pending.lock() {
            waiting.remove(&id);
        }
        return Err(err);
    }
    Ok((id, rx))
}

fn rpc_result(value: &Value) -> Result<&Value, String> {
    if let Some(err) = value.get("error") {
        let message = err.get("message").and_then(Value::as_str).unwrap_or("ошибка MCP");
        return Err(message.to_string());
    }
    value.get("result").ok_or_else(|| "пустой ответ MCP".to_string())
}

fn tools_from_list(result: &Value) -> Result<Vec<McpToolInfo>, String> {
    let Some(list) = result.get("tools").and_then(Value::as_array) else {
        return Err("tools/list не вернул список".into());
    };
    let mut tools = Vec::new();
    for item in list {
        let Some(name) = item.get("name").and_then(Value::as_str) else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        tools.push(McpToolInfo {
            name: name.to_string(),
            description: item.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
            input_schema: item.get("inputSchema").cloned().unwrap_or_else(|| json!({})),
        });
    }
    Ok(tools)
}

fn tool_result_text(result: &Value) -> Result<String, String> {
    let is_error = result.get("isError").and_then(Value::as_bool).unwrap_or(false);
    let mut parts = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for item in content {
            match item.get("type").and_then(Value::as_str).unwrap_or("") {
                "text" => {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        parts.push(text.to_string());
                    }
                }
                "image" => parts.push("[image omitted]".into()),
                "resource" => {
                    let text = item
                        .get("resource")
                        .and_then(|resource| resource.get("text"))
                        .and_then(Value::as_str);
                    parts.push(text.unwrap_or("[resource omitted]").to_string());
                }
                _ => parts.push("[unsupported content omitted]".into()),
            }
        }
    }
    let mut text = if parts.is_empty() {
        result.to_string()
    } else {
        parts.join("\n")
    };
    if text.len() > MAX_TOOL_TEXT {
        let mut end = MAX_TOOL_TEXT;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n…[truncated]");
    }
    if is_error {
        Ok(format!("Error: {text}"))
    } else {
        Ok(text)
    }
}

fn encode_message(value: &Value) -> Result<Vec<u8>, String> {
    let line = serde_json::to_string(value).map_err(|err| err.to_string())?;
    if line.contains('\n') || line.contains('\r') {
        return Err("сообщение MCP содержит перевод строки".into());
    }
    Ok(format!("{line}\n").into_bytes())
}

fn write_message(stdin: &mut ChildStdin, value: &Value) -> Result<(), String> {
    let bytes = encode_message(value)?;
    stdin.write_all(&bytes).and_then(|_| stdin.flush()).map_err(|err| format!("Сервер не принимает данные: {err}"))
}

fn spawn_reader(stdout: std::process::ChildStdout, pending: Arc<Mutex<HashMap<i64, Sender<Value>>>>) {
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim();
            if line.is_empty() || line.len() > MAX_LINE {
                if line.len() > MAX_LINE {
                    break;
                }
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let Some(id) = value.get("id").and_then(Value::as_i64) else {
                continue;
            };
            if value.get("method").is_some() && value.get("result").is_none() && value.get("error").is_none() {
                continue;
            }
            if let Ok(mut waiting) = pending.lock() {
                if let Some(tx) = waiting.remove(&id) {
                    let _ = tx.send(value);
                }
            }
        }
    });
}

fn spawn_stderr(name: String, stderr: std::process::ChildStderr) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            eprintln!("[mcp {name}] {}", line.chars().take(500).collect::<String>());
        }
    });
}

fn stop_one(state: &McpState, name: &str) {
    let session = state
        .sessions
        .lock()
        .ok()
        .and_then(|mut sessions| sessions.remove(name));
    if let Some(session) = session {
        shutdown_session(session);
    }
}

fn stop_all(state: &McpState) {
    let sessions: Vec<Session> = match state.sessions.lock() {
        Ok(mut sessions) => sessions.drain().map(|(_, session)| session).collect(),
        Err(_) => Vec::new(),
    };
    for session in sessions {
        shutdown_session(session);
    }
}

fn shutdown_session(session: Session) {
    if let Ok(mut waiting) = session.pending.lock() {
        waiting.clear();
    }
    let Session { mut child, stdin, .. } = session;
    drop(stdin);
    let started = std::time::Instant::now();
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

fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 64
        || name != name.trim()
        || name.chars().any(|ch| ch.is_control() || ch == '/' || ch == '\\')
    {
        return Err("Некорректное имя сервера".into());
    }
    Ok(())
}

fn validate_command(command: &str, args: &[String], env: &HashMap<String, String>) -> Result<(), String> {
    if command.is_empty() || command.len() > 1024 || command.chars().any(|ch| ch.is_control()) {
        return Err("Некорректный command".into());
    }
    if args.len() > 64 || args.iter().any(|arg| arg.len() > 4096 || arg.contains('\u{0}')) {
        return Err("Некорректные args".into());
    }
    if env.len() > 64 {
        return Err("Слишком много переменных env".into());
    }
    for (key, value) in env {
        if !is_env_key(key) || value.contains('\u{0}') || value.len() > 8192 {
            return Err(format!("Некорректная переменная {key}"));
        }
    }
    Ok(())
}

fn is_env_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_is_one_json_line() {
        let bytes = encode_message(&json!({"jsonrpc": "2.0", "id": 1})).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.ends_with('\n'));
        assert_eq!(text.matches('\n').count(), 1);
        assert!(text.contains("\"id\":1"));
    }

    #[test]
    fn list_payload_keeps_name_description_and_schema() {
        let result = json!({
            "tools": [
                {
                    "name": "create_issue",
                    "description": "Creates an issue",
                    "inputSchema": {"type": "object"}
                },
                {"name": "  "}
            ]
        });
        let tools = tools_from_list(&result).unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "create_issue");
        assert_eq!(tools[0].description, "Creates an issue");
        assert_eq!(tools[0].input_schema, json!({"type": "object"}));
    }

    #[test]
    fn tool_text_joins_text_notes_images_and_marks_errors() {
        let value = json!({
            "content": [
                {"type": "text", "text": "ok"},
                {"type": "image", "data": "aaaa", "mimeType": "image/png"}
            ]
        });
        assert_eq!(tool_result_text(&value).unwrap(), "ok\n[image omitted]");
        let failed = json!({
            "isError": true,
            "content": [{"type": "text", "text": "nope"}]
        });
        assert_eq!(tool_result_text(&failed).unwrap(), "Error: nope");
    }

    #[test]
    fn tool_text_truncates_on_a_char_boundary() {
        let text = "я".repeat(20_001);
        let value = json!({"content": [{"type": "text", "text": text}]});
        let out = tool_result_text(&value).unwrap();
        assert!(out.ends_with("\n…[truncated]"));
        assert!(out.is_char_boundary(out.len()));
    }
}
