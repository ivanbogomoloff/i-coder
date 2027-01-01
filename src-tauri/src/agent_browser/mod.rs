mod cdp;
mod launch;
mod locate;
mod policy;
mod snapshot;
mod stream;

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};

use cdp::{take_logs, Cdp, Shared, SocketTasks};
use launch::{cancelled, clear_cancel, emit_progress, shutdown_chrome};
use policy::allow_document;
use snapshot::{
    field_like, interactive_nodes, page_summary_expression, parse_page_summary, quad_rect, Draft,
    PageSummary,
};

const TYPE_JS: &str = r#"function(text){
  try {
    this.focus();
    const proto = Object.getPrototypeOf(this);
    const desc = proto && Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(this, text);
    else if ("value" in this) this.value = text;
    else this.textContent = text;
    this.dispatchEvent(new InputEvent("input", {bubbles:true, data:text, inputType:"insertText"}));
    this.dispatchEvent(new Event("change", {bubbles:true}));
    const type = String(this.type || "").toLowerCase();
    const secret = type === "password";
    const raw = ("value" in this) ? String(this.value || "") : String(this.textContent || "");
    const state = {ok:true, inputType: secret ? "password" : type, filled: raw.length > 0, secret: secret};
    if (!secret) state.value = raw.slice(0, 80);
    return state;
  } catch (e) {
    return {ok:false, error:String(e && e.message || e)};
  }
}"#;

const FIELD_STATE_JS: &str = r#"function(){
  try {
    const tag = String(this.tagName || "").toLowerCase();
    if (tag !== "input" && tag !== "textarea" && tag !== "select" && !this.isContentEditable) {
      return {ok:false};
    }
    const type = String(this.type || "").toLowerCase();
    const secret = type === "password";
    let raw = "";
    if (type === "checkbox" || type === "radio") raw = this.checked ? "checked" : "";
    else if ("value" in this) raw = String(this.value || "");
    else raw = String(this.textContent || "");
    const state = {ok:true, inputType: secret ? "password" : (type || tag), filled: raw.length > 0, secret: secret};
    if (!secret) state.value = raw.slice(0, 80);
    return state;
  } catch (e) {
    return {ok:false, error:String(e && e.message || e)};
  }
}"#;

struct Want {
    active: bool,
    session: String,
    width: u32,
    height: u32,
    scale: f64,
}

#[derive(Clone)]
struct Tracked {
    id: u32,
    backend_id: Option<i64>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

struct Page {
    context_id: String,
    cdp: Cdp,
    shared: std::sync::Arc<Shared>,
    tasks: SocketTasks,
    elements: Vec<Tracked>,
    viewport: (u32, u32),
}

impl Drop for Page {
    fn drop(&mut self) {
        self.tasks.reader.abort();
        self.tasks.writer.abort();
    }
}

struct Host {
    child: std::process::Child,
    port: u16,
    browser: Cdp,
    tasks: SocketTasks,
    pages: HashMap<String, Page>,
}

impl Host {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.pages.clear();
        self.tasks.reader.abort();
        self.tasks.writer.abort();
        let _ = self.child.kill();
    }
}

fn engine() -> &'static tokio::sync::Mutex<Option<Host>> {
    static GATE: OnceLock<tokio::sync::Mutex<Option<Host>>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(None))
}

fn open_lock() -> &'static tokio::sync::Mutex<()> {
    static GATE: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn want() -> &'static Mutex<Want> {
    static WANT: OnceLock<Mutex<Want>> = OnceLock::new();
    WANT.get_or_init(|| {
        Mutex::new(Want {
            active: false,
            session: String::new(),
            width: 1280,
            height: 800,
            scale: 1.0,
        })
    })
}

fn current_want() -> (bool, String, u32, u32, f64) {
    let want = want().lock().unwrap_or_else(|err| err.into_inner());
    (
        want.active,
        want.session.clone(),
        want.width,
        want.height,
        want.scale,
    )
}

fn check_session(session: &str) -> Result<String, String> {
    let session = session.trim();
    if session.is_empty()
        || session.len() > 80
        || !session
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err("некорректная сессия чата".into());
    }
    Ok(session.to_string())
}

fn scale_of(value: f64) -> f64 {
    if !value.is_finite() {
        return 1.0;
    }
    value.clamp(1.0, 3.0)
}

fn device_px(css: u32, scale: f64) -> u32 {
    let value = (css as f64 * scale).round();
    if !value.is_finite() || value < 2.0 {
        return css.max(2);
    }
    value.min(8192.0) as u32
}

pub fn shutdown() {
    shutdown_chrome();
}

fn report(app: &AppHandle, err: String) -> Result<(), String> {
    emit_progress(app, "error", 0, 0, &err);
    Err(err)
}

fn px(value: f64) -> u32 {
    if !value.is_finite() {
        return 0;
    }
    let rounded = value.round();
    if !(2.0..=4000.0).contains(&rounded) {
        return 0;
    }
    rounded as u32
}

async fn page_ref(session: &str) -> Result<(Cdp, std::sync::Arc<Shared>, (u32, u32)), String> {
    let session = check_session(session)?;
    let mut guard = engine().lock().await;
    let host = guard.as_mut().ok_or("браузер не открыт")?;
    if !host.alive() {
        return Err("браузер закрыт".into());
    }
    let page = host
        .pages
        .get(&session)
        .ok_or("браузер этого чата не открыт")?;
    Ok((page.cdp.clone(), page.shared.clone(), page.viewport))
}

async fn prepare(cdp: &Cdp) -> Result<(), String> {
    for method in [
        "Page.enable",
        "Runtime.enable",
        "Network.enable",
        "DOM.enable",
    ] {
        cdp.call(method, json!({})).await?;
    }
    cdp.call(
        "Fetch.enable",
        json!({
            "patterns": [{
                "urlPattern": "*",
                "resourceType": "Document",
                "requestStage": "Request"
            }]
        }),
    )
    .await?;
    Ok(())
}

async fn navigate(cdp: &Cdp, url: &str) -> Result<(), String> {
    let result = cdp.call("Page.navigate", json!({ "url": url })).await?;
    if let Some(err) = result.get("errorText").and_then(|v| v.as_str()) {
        if !err.is_empty() {
            return Err(err.to_string());
        }
    }
    Ok(())
}

async fn apply_preview(
    cdp: &Cdp,
    shared: &Shared,
    width: u32,
    height: u32,
    scale: f64,
    active: bool,
) -> Result<(), String> {
    shared.preview.store(active, Ordering::SeqCst);
    if !active {
        let _ = cdp.call("Page.stopScreencast", json!({})).await;
        return Ok(());
    }
    let scale = scale_of(scale);
    cdp.call(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": scale,
            "mobile": false,
        }),
    )
    .await?;
    cdp.call(
        "Page.startScreencast",
        json!({
            "format": "jpeg",
            "quality": 80,
            "everyNthFrame": 1,
            "maxWidth": device_px(width, scale),
            "maxHeight": device_px(height, scale),
        }),
    )
    .await?;
    Ok(())
}

async fn ensure_host(app: &AppHandle) -> Result<(), String> {
    {
        let mut guard = engine().lock().await;
        if let Some(host) = guard.as_mut() {
            if host.alive() {
                return Ok(());
            }
            shutdown_chrome();
            guard.take();
            clear_cancel();
        }
    }
    let bin = launch::ensure_binary(app).await?;
    if cancelled() {
        return Err("закрыто".into());
    }
    let profile = launch::profile_dir(app)?;
    let (active, _, width, height, _) = current_want();
    let (width, height) = if active { (width, height) } else { (1280, 800) };
    let mut chrome = launch::spawn_chrome(&bin, &profile, width, height)?;
    let ws = match launch::wait_browser(chrome.port, &mut chrome.child).await {
        Ok(ws) => ws,
        Err(err) => {
            shutdown_chrome();
            let _ = chrome.child.kill();
            return Err(err);
        }
    };
    let (browser, _, tasks) = match Cdp::connect(app.clone(), &ws, String::new()).await {
        Ok(parts) => parts,
        Err(err) => {
            shutdown_chrome();
            let _ = chrome.child.kill();
            return Err(err);
        }
    };
    let port = chrome.port;
    {
        let mut guard = engine().lock().await;
        *guard = Some(Host {
            child: chrome.child,
            port,
            browser: browser.clone(),
            tasks,
            pages: HashMap::new(),
        });
    }
    Ok(())
}

async fn ensure_page(app: &AppHandle, session: &str) -> Result<(), String> {
    let _open = open_lock().lock().await;
    clear_cancel();
    stream::ensure().await?;
    ensure_host(app).await?;
    {
        let mut guard = engine().lock().await;
        if let Some(host) = guard.as_mut() {
            if host.alive() && host.pages.contains_key(session) {
                return Ok(());
            }
        }
    }
    let (browser, port) = {
        let mut guard = engine().lock().await;
        let host = guard.as_mut().ok_or("браузер не открыт")?;
        if !host.alive() {
            return Err("браузер закрыт".into());
        }
        (host.browser.clone(), host.port)
    };
    let created = browser
        .call(
            "Target.createBrowserContext",
            json!({ "disposeOnDetach": true }),
        )
        .await?;
    let context_id = created
        .get("browserContextId")
        .and_then(|v| v.as_str())
        .ok_or("не удалось создать сессию браузера")?
        .to_string();
    let target = match browser
        .call(
            "Target.createTarget",
            json!({ "url": "about:blank", "browserContextId": context_id }),
        )
        .await
    {
        Ok(target) => target,
        Err(err) => {
            let _ = browser
                .call(
                    "Target.disposeBrowserContext",
                    json!({ "browserContextId": context_id }),
                )
                .await;
            return Err(err);
        }
    };
    let target_id = match target.get("targetId").and_then(|v| v.as_str()) {
        Some(id) => id.to_string(),
        None => {
            let _ = browser
                .call(
                    "Target.disposeBrowserContext",
                    json!({ "browserContextId": context_id }),
                )
                .await;
            return Err("не удалось открыть страницу чата".into());
        }
    };
    let ws = match launch::wait_target(port, &target_id).await {
        Ok(ws) => ws,
        Err(err) => {
            let _ = browser
                .call(
                    "Target.disposeBrowserContext",
                    json!({ "browserContextId": context_id }),
                )
                .await;
            return Err(err);
        }
    };
    let (cdp, shared, tasks) = match Cdp::connect(app.clone(), &ws, session.to_string()).await {
        Ok(parts) => parts,
        Err(err) => {
            let _ = browser
                .call(
                    "Target.disposeBrowserContext",
                    json!({ "browserContextId": context_id }),
                )
                .await;
            return Err(err);
        }
    };
    if let Err(err) = prepare(&cdp).await {
        let _ = browser
            .call(
                "Target.disposeBrowserContext",
                json!({ "browserContextId": context_id }),
            )
            .await;
        drop(Page {
            context_id,
            cdp,
            shared,
            tasks,
            elements: Vec::new(),
            viewport: (1280, 800),
        });
        return Err(err);
    }
    let (active, want_session, width, height, scale) = current_want();
    let viewport = (width, height);
    if active && want_session == session {
        let _ = apply_preview(&cdp, &shared, width, height, scale, true).await;
    }
    let page = Page {
        context_id,
        cdp,
        shared,
        tasks,
        elements: Vec::new(),
        viewport,
    };
    let mut guard = engine().lock().await;
    let Some(host) = guard.as_mut() else {
        return Err("браузер закрыт".into());
    };
    host.pages.insert(session.to_string(), page);
    Ok(())
}

async fn stop_preview(session: &str) {
    let ready = {
        let mut guard = engine().lock().await;
        let Some(host) = guard.as_mut() else {
            return;
        };
        let Some(page) = host.pages.get(session) else {
            return;
        };
        (page.cdp.clone(), page.shared.clone())
    };
    let _ = apply_preview(&ready.0, &ready.1, 0, 0, 1.0, false).await;
}

async fn stop_other_previews(session: &str) {
    let pages: Vec<(Cdp, std::sync::Arc<Shared>)> = {
        let mut guard = engine().lock().await;
        let Some(host) = guard.as_mut() else {
            return;
        };
        host.pages
            .iter()
            .filter(|(id, _)| id.as_str() != session)
            .map(|(_, page)| (page.cdp.clone(), page.shared.clone()))
            .collect()
    };
    for (cdp, shared) in pages {
        let _ = apply_preview(&cdp, &shared, 0, 0, 1.0, false).await;
    }
}

#[tauri::command]
pub async fn browser_ensure_session(app: AppHandle, session: String) -> Result<(), String> {
    let session = match check_session(&session) {
        Ok(session) => session,
        Err(err) => return report(&app, err),
    };
    if let Err(err) = ensure_page(&app, &session).await {
        return report(&app, err);
    }
    emit_progress(&app, "ready", 0, 0, "");
    Ok(())
}

#[tauri::command]
pub async fn browser_open(app: AppHandle, session: String, url: String) -> Result<(), String> {
    let session = match check_session(&session) {
        Ok(session) => session,
        Err(err) => return report(&app, err),
    };
    let target = match policy::parse_http_url(&url) {
        Ok(url) => url,
        Err(err) => return report(&app, err),
    };
    if let Err(err) = ensure_page(&app, &session).await {
        return report(&app, err);
    }
    let (cdp, shared, _) = match page_ref(&session).await {
        Ok(parts) => parts,
        Err(err) => return report(&app, err),
    };
    let ready_before = shared.ready_gen.load(Ordering::SeqCst);
    if let Err(err) = navigate(&cdp, target.as_str()).await {
        return report(&app, err);
    }
    wait_for_document(&shared, ready_before).await;
    emit_progress(&app, "ready", 0, 0, "");
    Ok(())
}

/// DOMContentLoaded or load, whichever arrives first. A slow page does not fail the open.
async fn wait_for_document(shared: &cdp::Shared, before: u64) {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if shared.ready_gen.load(Ordering::SeqCst) != before {
            return;
        }
        if tokio::time::Instant::now() >= deadline {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

#[tauri::command]
pub async fn browser_stream_url() -> Result<String, String> {
    Ok(stream::ensure().await?.url().to_string())
}

/// Сырые JPEG в интерфейс. WKWebView не читает поток с 127.0.0.1 через fetch.
#[tauri::command]
pub async fn browser_watch_frames(on_data: Channel) -> Result<(), String> {
    let mut frames = stream::ensure().await?.jpeg_frames();
    tokio::spawn(async move {
        loop {
            let frame = frames.borrow_and_update().clone();
            if let Some(jpeg) = frame {
                if on_data
                    .send(InvokeResponseBody::Raw(jpeg.as_ref().to_vec()))
                    .is_err()
                {
                    return;
                }
            }
            if frames.changed().await.is_err() {
                return;
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn browser_close() -> Result<(), String> {
    shutdown_chrome();
    engine().lock().await.take();
    Ok(())
}

#[tauri::command]
pub async fn browser_close_session(session: String) -> Result<(), String> {
    let session = check_session(&session)?;
    let (browser, context_id) = {
        let mut guard = engine().lock().await;
        let Some(host) = guard.as_mut() else {
            return Ok(());
        };
        let Some(page) = host.pages.get(&session) else {
            return Ok(());
        };
        (host.browser.clone(), page.context_id.clone())
    };
    let _ = browser
        .call(
            "Target.disposeBrowserContext",
            json!({ "browserContextId": context_id }),
        )
        .await;
    let mut guard = engine().lock().await;
    let Some(host) = guard.as_mut() else {
        return Ok(());
    };
    host.pages.remove(&session);
    if host.pages.is_empty() {
        shutdown_chrome();
        guard.take();
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_set_preview(
    session: Option<String>,
    active: bool,
    width: f64,
    height: f64,
    scale: Option<f64>,
) -> Result<(), String> {
    let width = px(width);
    let height = px(height);
    let active = active && width >= 2 && height >= 2;
    let scale = scale_of(scale.unwrap_or(1.0));
    let session = match session {
        Some(session) if !session.trim().is_empty() => check_session(&session)?,
        _ => String::new(),
    };
    if !active {
        {
            let mut want = want().lock().unwrap_or_else(|err| err.into_inner());
            if session.is_empty() || want.session == session {
                want.active = false;
            }
        }
        if session.is_empty() {
            stop_other_previews("").await;
        } else {
            stop_preview(&session).await;
        }
        return Ok(());
    }
    {
        let mut want = want().lock().unwrap_or_else(|err| err.into_inner());
        want.active = true;
        want.scale = scale;
        want.session = session.clone();
        want.width = width;
        want.height = height;
    }
    stop_other_previews(&session).await;
    let ready = {
        let mut guard = engine().lock().await;
        let Some(host) = guard.as_mut() else {
            return Ok(());
        };
        if !host.alive() {
            return Ok(());
        }
        let Some(page) = host.pages.get_mut(&session) else {
            return Ok(());
        };
        page.viewport = (width, height);
        (page.cdp.clone(), page.shared.clone())
    };
    apply_preview(&ready.0, &ready.1, width, height, scale, true).await
}

#[tauri::command]
pub async fn browser_snapshot(app: AppHandle, session: String) -> Result<String, String> {
    let session = check_session(&session)?;
    let (cdp, shared, viewport) = page_ref(&session).await?;
    let evaluated = cdp
        .call(
            "Runtime.evaluate",
            json!({
                "expression": "({url: location.href, title: document.title})",
                "returnByValue": true,
            }),
        )
        .await
        .unwrap_or(Value::Null);
    let value = evaluated.get("result").and_then(|item| item.get("value"));
    let mut url = value
        .and_then(|item| item.get("url"))
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        url = shared
            .url
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone();
    }
    let title = value
        .and_then(|item| item.get("title"))
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .to_string();
    let _ = cdp.call("Accessibility.enable", json!({})).await;
    let tree = cdp.call("Accessibility.getFullAXTree", json!({})).await?;
    let drafts = interactive_nodes(&tree);
    let _ = cdp
        .call("DOM.getDocument", json!({ "depth": 0, "pierce": false }))
        .await;
    let mut elements = Vec::new();
    let mut tracked = Vec::new();
    let mut marks = Vec::new();
    for (index, draft) in drafts.iter().enumerate() {
        let id = (index + 1) as u32;
        let rect = box_of(&cdp, draft.backend_id).await;
        if let Some((x, y, _, _)) = rect {
            marks.push(json!({ "id": id, "x": x.round() as i64, "y": y.round() as i64 }));
        }
        tracked.push(tracked_from(id, draft, rect));
        let mut draft = draft.clone();
        if field_like(&draft) {
            if let Some(state) = read_field_state(&cdp, draft.backend_id).await {
                apply_field_state(&mut draft, &state);
            }
        }
        elements.push(element_json(id, &draft, rect));
    }
    {
        let mut guard = engine().lock().await;
        if let Some(host) = guard.as_mut() {
            if let Some(page) = host.pages.get_mut(&session) {
                page.elements = tracked;
            }
        }
    }
    let _ = app.emit(
        "browser-marks",
        json!({
            "width": viewport.0.max(1),
            "height": viewport.1.max(1),
            "session": session,
            "elements": marks,
        }),
    );
    let summary = read_page_summary(&cdp).await;
    let canvases: Vec<Value> = summary
        .canvases
        .iter()
        .map(|canvas| json!({ "id": canvas.id, "w": canvas.w, "h": canvas.h }))
        .collect();
    let clickable: Vec<Value> = summary
        .clickable
        .iter()
        .map(|item| json!({ "tag": item.tag, "name": item.name, "x": item.x, "y": item.y }))
        .collect();
    let payload = json!({
        "url": url,
        "title": title,
        "elements": elements,
        "logs": take_logs(&shared),
        "text": summary.text,
        "canvases": canvases,
        "clickable": clickable,
    });
    Ok(payload.to_string())
}

async fn read_page_summary(cdp: &Cdp) -> PageSummary {
    let evaluated = match cdp
        .call(
            "Runtime.evaluate",
            json!({
                "expression": page_summary_expression(),
                "returnByValue": true,
            }),
        )
        .await
    {
        Ok(value) => value,
        Err(_) => return PageSummary::empty(),
    };
    if evaluated.get("exceptionDetails").is_some() {
        return PageSummary::empty();
    }
    let value = evaluated
        .get("result")
        .and_then(|item| item.get("value"))
        .cloned()
        .unwrap_or(Value::Null);
    parse_page_summary(&value)
}

#[tauri::command]
pub async fn browser_click(session: String, id: u32) -> Result<(), String> {
    let session = check_session(&session)?;
    let (cdp, tracked) = {
        let mut guard = engine().lock().await;
        let host = guard.as_mut().ok_or("браузер не открыт")?;
        if !host.alive() {
            return Err("браузер закрыт".into());
        }
        let page = host
            .pages
            .get(&session)
            .ok_or("браузер этого чата не открыт")?;
        let tracked = page
            .elements
            .iter()
            .find(|el| el.id == id)
            .cloned()
            .ok_or("нет элемента с таким номером. Снимите новый снимок.")?;
        (page.cdp.clone(), tracked)
    };
    let (x, y) = center(&cdp, &tracked).await?;
    mouse(&cdp, "mouseMoved", x, y, 0, 0).await?;
    mouse(&cdp, "mousePressed", x, y, 1, 1).await?;
    mouse(&cdp, "mouseReleased", x, y, 0, 1).await?;
    Ok(())
}

#[tauri::command]
pub async fn browser_type(session: String, id: u32, text: String) -> Result<String, String> {
    if text.chars().count() > 20_000 {
        return Err("слишком длинный текст".into());
    }
    let session = check_session(&session)?;
    let (cdp, backend) = {
        let mut guard = engine().lock().await;
        let host = guard.as_mut().ok_or("браузер не открыт")?;
        if !host.alive() {
            return Err("браузер закрыт".into());
        }
        let page = host
            .pages
            .get(&session)
            .ok_or("браузер этого чата не открыт")?;
        let tracked = page
            .elements
            .iter()
            .find(|el| el.id == id)
            .ok_or("нет элемента с таким номером. Снимите новый снимок.")?;
        let backend = tracked.backend_id.ok_or("элемент нельзя заполнить")?;
        (page.cdp.clone(), backend)
    };
    let _ = cdp
        .call("DOM.focus", json!({ "backendNodeId": backend }))
        .await;
    let resolved = cdp
        .call("DOM.resolveNode", json!({ "backendNodeId": backend }))
        .await?;
    let object_id = resolved
        .get("object")
        .and_then(|item| item.get("objectId"))
        .and_then(|item| item.as_str())
        .ok_or("элемент нельзя заполнить")?;
    let result = cdp
        .call(
            "Runtime.callFunctionOn",
            json!({
                "objectId": object_id,
                "functionDeclaration": TYPE_JS,
                "arguments": [{ "value": text }],
                "returnByValue": true,
            }),
        )
        .await?;
    if result.get("exceptionDetails").is_some() {
        return Err("не удалось ввести текст".into());
    }
    let value = result.get("result").and_then(|item| item.get("value"));
    if value
        .and_then(|item| item.get("ok"))
        .and_then(|item| item.as_bool())
        != Some(true)
    {
        let message = value
            .and_then(|item| item.get("error"))
            .and_then(|item| item.as_str())
            .unwrap_or("не удалось ввести текст");
        return Err(message.to_string());
    }
    Ok(sanitize_field_state(value.cloned().unwrap_or(Value::Null)).to_string())
}

#[tauri::command]
pub async fn browser_key(session: String, key: String) -> Result<(), String> {
    let (cdp, _, _) = page_ref(&session).await?;
    dispatch_key(&cdp, &key).await
}

#[tauri::command]
pub async fn browser_scroll(session: String, dy: f64) -> Result<(), String> {
    if !dy.is_finite() {
        return Err("некорректная прокрутка".into());
    }
    let (cdp, _, viewport) = page_ref(&session).await?;
    let x = viewport.0 as f64 / 2.0;
    let y = viewport.1 as f64 / 2.0;
    wheel(&cdp, x, y, dy.clamp(-20_000.0, 20_000.0)).await
}

#[tauri::command]
pub async fn browser_pointer(
    session: String,
    x: f64,
    y: f64,
    action: String,
) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("некорректные координаты".into());
    }
    let (cdp, _, _) = page_ref(&session).await?;
    match action.as_str() {
        "move" => mouse(&cdp, "mouseMoved", x, y, 0, 0).await,
        "down" => mouse(&cdp, "mousePressed", x, y, 1, 1).await,
        "up" => mouse(&cdp, "mouseReleased", x, y, 0, 1).await,
        "click" => {
            mouse(&cdp, "mouseMoved", x, y, 0, 0).await?;
            mouse(&cdp, "mousePressed", x, y, 1, 1).await?;
            mouse(&cdp, "mouseReleased", x, y, 0, 1).await
        }
        _ => Err("неизвестное действие".into()),
    }
}

#[tauri::command]
pub async fn browser_wheel(session: String, x: f64, y: f64, dy: f64) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() || !dy.is_finite() {
        return Err("некорректная прокрутка".into());
    }
    let (cdp, _, _) = page_ref(&session).await?;
    wheel(&cdp, x, y, dy.clamp(-20_000.0, 20_000.0)).await
}

#[tauri::command]
pub async fn browser_insert(session: String, text: String) -> Result<(), String> {
    if text.chars().count() > 20_000 {
        return Err("слишком длинный текст".into());
    }
    let (cdp, _, _) = page_ref(&session).await?;
    cdp.call("Input.insertText", json!({ "text": text }))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn browser_back(session: String) -> Result<(), String> {
    let (cdp, _, _) = page_ref(&session).await?;
    let hist = cdp.call("Page.getNavigationHistory", json!({})).await?;
    let entries = hist
        .get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let index = hist
        .get("currentIndex")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as usize;
    if index == 0 || index > entries.len() {
        return Ok(());
    }
    let entry = &entries[index - 1];
    let url = entry.get("url").and_then(|v| v.as_str()).unwrap_or("");
    if !allow_document(url) {
        return Err("этот адрес нельзя открыть".into());
    }
    let entry_id = entry
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or("нет предыдущей страницы")?;
    cdp.call(
        "Page.navigateToHistoryEntry",
        json!({ "entryId": entry_id }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub async fn browser_reload(session: String) -> Result<(), String> {
    let (cdp, _, _) = page_ref(&session).await?;
    cdp.call("Page.reload", json!({ "ignoreCache": false }))
        .await
        .map(|_| ())
}

async fn box_of(cdp: &Cdp, backend: Option<i64>) -> Option<(f64, f64, f64, f64)> {
    let backend = backend?;
    let model = cdp
        .call("DOM.getBoxModel", json!({ "backendNodeId": backend }))
        .await
        .ok()?;
    let content = model.get("model")?.get("content")?.as_array()?;
    quad_rect(content)
}

fn tracked_from(id: u32, draft: &Draft, rect: Option<(f64, f64, f64, f64)>) -> Tracked {
    let (x, y, w, h) = rect.unwrap_or((0.0, 0.0, 0.0, 0.0));
    Tracked {
        id,
        backend_id: draft.backend_id,
        x,
        y,
        w,
        h,
    }
}

async fn read_field_state(cdp: &Cdp, backend_id: Option<i64>) -> Option<Value> {
    let backend = backend_id?;
    let resolved = cdp
        .call("DOM.resolveNode", json!({ "backendNodeId": backend }))
        .await
        .ok()?;
    let object_id = resolved
        .get("object")
        .and_then(|item| item.get("objectId"))
        .and_then(|item| item.as_str())?;
    let result = cdp
        .call(
            "Runtime.callFunctionOn",
            json!({
                "objectId": object_id,
                "functionDeclaration": FIELD_STATE_JS,
                "returnByValue": true,
            }),
        )
        .await
        .ok()?;
    if result.get("exceptionDetails").is_some() {
        return None;
    }
    let value = result.get("result").and_then(|item| item.get("value"))?;
    if value.get("ok").and_then(|item| item.as_bool()) != Some(true) {
        return None;
    }
    Some(sanitize_field_state(value.clone()))
}

fn sanitize_field_state(mut value: Value) -> Value {
    let secret = value.get("secret").and_then(|item| item.as_bool()) == Some(true)
        || value.get("inputType").and_then(|item| item.as_str()) == Some("password");
    if secret {
        if let Some(obj) = value.as_object_mut() {
            obj.remove("value");
            obj.insert("secret".into(), json!(true));
            obj.insert("inputType".into(), json!("password"));
        }
    }
    value
}

fn apply_field_state(draft: &mut Draft, state: &Value) {
    if let Some(input_type) = state.get("inputType").and_then(|item| item.as_str()) {
        if !input_type.is_empty() {
            draft.input_type = Some(input_type.to_string());
        }
    }
    draft.secret = state.get("secret").and_then(|item| item.as_bool()) == Some(true)
        || draft.input_type.as_deref() == Some("password");
    draft.filled = state.get("filled").and_then(|item| item.as_bool()) == Some(true);
    if draft.secret {
        draft.value = None;
        draft.input_type = Some("password".to_string());
        return;
    }
    draft.value = state
        .get("value")
        .and_then(|item| item.as_str())
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(80).collect());
}

fn element_json(id: u32, draft: &Draft, rect: Option<(f64, f64, f64, f64)>) -> Value {
    let mut element = json!({
        "id": id,
        "tag": draft.tag,
        "role": draft.role,
    });
    if let Some(name) = &draft.name {
        element["name"] = json!(name);
    }
    if let Some(placeholder) = &draft.placeholder {
        element["placeholder"] = json!(placeholder);
    }
    if let Some(input_type) = &draft.input_type {
        element["inputType"] = json!(input_type);
    }
    if field_like(draft) {
        element["filled"] = json!(draft.filled);
        if draft.secret {
            element["secret"] = json!(true);
        } else if let Some(value) = &draft.value {
            element["value"] = json!(value);
        }
    }
    if let Some((x, y, w, h)) = rect {
        element["rect"] = json!([
            x.round() as i64,
            y.round() as i64,
            w.round() as i64,
            h.round() as i64
        ]);
    }
    element
}

async fn center(cdp: &Cdp, el: &Tracked) -> Result<(f64, f64), String> {
    if let Some(rect) = box_of(cdp, el.backend_id).await {
        return Ok((rect.0 + rect.2 / 2.0, rect.1 + rect.3 / 2.0));
    }
    if el.w >= 1.0 && el.h >= 1.0 {
        return Ok((el.x + el.w / 2.0, el.y + el.h / 2.0));
    }
    Err("элемент вне экрана".into())
}

async fn mouse(
    cdp: &Cdp,
    kind: &str,
    x: f64,
    y: f64,
    buttons: u32,
    click_count: u32,
) -> Result<(), String> {
    cdp.call(
        "Input.dispatchMouseEvent",
        json!({
            "type": kind,
            "x": x,
            "y": y,
            "button": "left",
            "buttons": buttons,
            "clickCount": click_count,
        }),
    )
    .await
    .map(|_| ())
}

async fn wheel(cdp: &Cdp, x: f64, y: f64, dy: f64) -> Result<(), String> {
    cdp.call(
        "Input.dispatchMouseEvent",
        json!({
            "type": "mouseWheel",
            "x": x,
            "y": y,
            "deltaX": 0,
            "deltaY": dy,
        }),
    )
    .await
    .map(|_| ())
}

async fn dispatch_key(cdp: &Cdp, key: &str) -> Result<(), String> {
    let Some((code, vk, text)) = key_spec(key) else {
        return Err("неизвестная клавиша".into());
    };
    let mut down = json!({
        "type": "keyDown",
        "key": key,
        "code": code,
        "windowsVirtualKeyCode": vk,
        "nativeVirtualKeyCode": vk,
    });
    if let Some(text) = text {
        down["text"] = json!(text);
        down["unmodifiedText"] = json!(text);
    }
    cdp.call("Input.dispatchKeyEvent", down).await?;
    cdp.call(
        "Input.dispatchKeyEvent",
        json!({
            "type": "keyUp",
            "key": key,
            "code": code,
            "windowsVirtualKeyCode": vk,
            "nativeVirtualKeyCode": vk,
        }),
    )
    .await
    .map(|_| ())
}

fn key_spec(key: &str) -> Option<(&'static str, u32, Option<&'static str>)> {
    Some(match key {
        "Enter" => ("Enter", 13, Some("\r")),
        "Tab" => ("Tab", 9, None),
        "Escape" => ("Escape", 27, None),
        "Backspace" => ("Backspace", 8, None),
        "ArrowUp" => ("ArrowUp", 38, None),
        "ArrowDown" => ("ArrowDown", 40, None),
        "ArrowLeft" => ("ArrowLeft", 37, None),
        "ArrowRight" => ("ArrowRight", 39, None),
        _ => return None,
    })
}
