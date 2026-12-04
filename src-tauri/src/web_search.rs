use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

pub const WINDOW_LABEL: &str = "agent_web_search";
const CALLBACK_HOST: &str = "agent-search.i-coder.internal";
const SEARCH_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct SearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn pending() -> &'static Mutex<Option<tokio::sync::oneshot::Sender<Vec<SearchHit>>>> {
    static PENDING: OnceLock<Mutex<Option<tokio::sync::oneshot::Sender<Vec<SearchHit>>>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(None))
}

fn gate() -> &'static tokio::sync::Mutex<()> {
    static GATE: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn deliver(hits: Vec<SearchHit>) {
    let Ok(mut slot) = pending().lock() else { return };
    if let Some(tx) = slot.take() {
        let _ = tx.send(hits);
    }
}

fn captcha_wait() -> &'static Mutex<Option<tokio::sync::oneshot::Sender<()>>> {
    static CAPTCHA: OnceLock<Mutex<Option<tokio::sync::oneshot::Sender<()>>>> = OnceLock::new();
    CAPTCHA.get_or_init(|| Mutex::new(None))
}

fn request_captcha() {
    let Ok(mut slot) = captcha_wait().lock() else { return };
    if let Some(tx) = slot.take() {
        let _ = tx.send(());
    }
}

fn is_captcha_ping(url: &Url) -> bool {
    url.host_str() == Some(CALLBACK_HOST) && url.path() == "/captcha"
}

/// `Url::fragment` leaves some characters percent-encoded (`"` → `%22`).
fn decode_fragment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(value) = u8::from_str_radix(hex, 16) {
                    out.push(value);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_hits(fragment: &str) -> Option<Vec<SearchHit>> {
    serde_json::from_str(fragment)
        .ok()
        .or_else(|| serde_json::from_str(&decode_fragment(fragment)).ok())
}

/// Parse the hidden-webview callback. Empty or invalid payloads are ignored.
pub fn take_callback_hits(url: &Url) -> Option<Vec<SearchHit>> {
    if url.host_str() != Some(CALLBACK_HOST) {
        return None;
    }
    let fragment = url.fragment()?;
    let parsed: Vec<SearchHit> = parse_hits(fragment)?;
    let hits: Vec<SearchHit> = parsed
        .into_iter()
        .filter(|hit| {
            !hit.title.trim().is_empty()
                && (hit.url.starts_with("http://") || hit.url.starts_with("https://"))
        })
        .take(6)
        .map(|hit| SearchHit {
            title: hit.title.trim().to_string(),
            url: hit.url.trim().to_string(),
            snippet: hit.snippet.trim().to_string(),
        })
        .collect();
    if hits.is_empty() { None } else { Some(hits) }
}

/// Navigation policy for the search window only.
/// The callback host completes the search and is not loaded. Other http(s) stay in the window.
pub fn allow_search_navigation(url: &Url) -> bool {
    if url.host_str() == Some(CALLBACK_HOST) {
        if is_captcha_ping(url) {
            request_captcha();
        } else if let Some(hits) = take_callback_hits(url) {
            deliver(hits);
        }
        return false;
    }
    matches!(url.scheme(), "http" | "https")
}

const SEARCH_WRAPPER: &str = r#"
(() => {
  if (window.__icoderSearch) return;
  window.__icoderSearch = true;
  const absUrl = (href) => {
    try {
      const u = new URL(href, location.href);
      const uddg = u.searchParams.get('uddg');
      if (uddg && /^https?:\/\//.test(uddg)) return uddg;
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch {}
    return href || '';
  };
  const send = () => {
    const items = (/*SCRAPE*/)
      .map((item) => ({ title: (item.title || '').trim(), url: absUrl(item.url), snippet: (item.snippet || '').trim() }))
      .filter((item) => item.title && /^https?:\/\//.test(item.url))
      .slice(0, 6);
    if (!items.length) return false;
    location.href = 'http://agent-search.i-coder.internal/done#' + encodeURIComponent(JSON.stringify(items));
    return true;
  };
  const noteCaptcha = () => {
    if (window.__icoderCaptcha) return;
    const box = document.querySelector('#captcha-form, #g-recaptcha, .g-recaptcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], form.CheckboxCaptcha, .SmartCaptcha, #checkbox-captcha');
    const path = location.pathname || '';
    if (!box && !/\/sorry\/|showcaptcha|checkcaptcha/i.test(path)) return;
    window.__icoderCaptcha = true;
    location.assign('http://agent-search.i-coder.internal/captcha');
  };
  const started = Date.now();
  const timer = setInterval(() => {
    if (send()) { clearInterval(timer); return; }
    noteCaptcha();
    if (Date.now() - started > 115000) clearInterval(timer);
  }, 700);
})();
"#;

fn script_for(scrape: &str) -> String {
    SEARCH_WRAPPER.replace("/*SCRAPE*/", scrape)
}

fn google_scrape() -> &'static str {
    r#"Array.from(document.querySelectorAll('div.g, div.MjjYud')).map((el) => {
      const link = el.querySelector('a[href^="http"]');
      const title = el.querySelector('h3')?.innerText || link?.innerText || '';
      return {
        title,
        url: link?.href || '',
        snippet: el.querySelector('div[data-sncf], div.VwiC3b, span.aCOpRe')?.innerText || ''
      };
    })"#
}

fn yandex_scrape() -> &'static str {
    r#"Array.from(document.querySelectorAll('li.serp-item')).map((el) => {
      const a = el.querySelector('h2 a');
      return {
        title: a?.innerText || '',
        url: a?.href || '',
        snippet: el.querySelector('.OrganicText, .TextContainer')?.innerText || ''
      };
    })"#
}

fn duckduckgo_scrape() -> &'static str {
    r#"Array.from(document.querySelectorAll('.result')).map((el) => {
      const a = el.querySelector('a.result__a');
      return {
        title: a?.innerText || '',
        url: a?.href || '',
        snippet: el.querySelector('a.result__snippet, .result__snippet')?.innerText || ''
      };
    })"#
}

pub fn search_url(query: &str, engine: &str) -> Result<Url, String> {
    let (base, key) = match engine {
        "yandex" => ("https://yandex.ru/search/", "text"),
        "duckduckgo" => ("https://html.duckduckgo.com/html/", "q"),
        _ => ("https://www.google.com/search", "q"),
    };
    let mut url = Url::parse(base).map_err(|err| err.to_string())?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair(key, query);
        if engine != "yandex" && engine != "duckduckgo" {
            pairs.append_pair("hl", "ru").append_pair("num", "6");
        }
    }
    Ok(url)
}

fn search_script(engine: &str) -> String {
    let scrape = match engine {
        "yandex" => yandex_scrape(),
        "duckduckgo" => duckduckgo_scrape(),
        _ => google_scrape(),
    };
    script_for(scrape)
}

async fn open_window(app: &AppHandle, url: Url, script: String) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(existing) = app_handle.get_webview_window(WINDOW_LABEL) {
            let _ = existing.close();
        }
        let built = WebviewWindowBuilder::new(&app_handle, WINDOW_LABEL, WebviewUrl::External(url))
            .title("Веб-поиск")
            .inner_size(960.0, 720.0)
            .visible(false)
            .focused(false)
            .skip_taskbar(true)
            .initialization_script(&script)
            .on_navigation(|url| allow_search_navigation(url))
            .build()
            .map(|_| ())
            .map_err(|err| err.to_string());
        let _ = tx.send(built);
    })
    .map_err(|err| err.to_string())?;
    rx.await.map_err(|_| "окно поиска не создано".to_string())?
}

async fn with_window<F>(app: &AppHandle, f: F) -> Result<(), String>
where
    F: FnOnce(tauri::WebviewWindow) + Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(window) = app_handle.get_webview_window(WINDOW_LABEL) {
            f(window);
        }
        let _ = tx.send(());
    })
    .map_err(|err| err.to_string())?;
    rx.await.map_err(|_| "окно поиска недоступно".to_string())
}

/// Built-in webview search. `engine` is google, yandex, or duckduckgo. Unknown values use Google.
#[tauri::command]
pub async fn agent_web_search(app: AppHandle, query: String, engine: Option<String>) -> Result<Vec<SearchHit>, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err("пустой запрос".into());
    }
    if query.chars().count() > 400 {
        return Err("слишком длинный запрос".into());
    }
    let _guard = gate().lock().await;
    if let Ok(mut slot) = pending().lock() {
        slot.take();
    }
    if let Ok(mut slot) = captcha_wait().lock() {
        slot.take();
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Ok(mut slot) = pending().lock() {
        *slot = Some(tx);
    }
    let (captcha_tx, captcha_rx) = tokio::sync::oneshot::channel();
    if let Ok(mut slot) = captcha_wait().lock() {
        *slot = Some(captcha_tx);
    }
    let engine = engine.unwrap_or_default();
    let url = search_url(&query, &engine)?;
    let script = search_script(&engine);
    if let Err(err) = open_window(&app, url, script).await {
        if let Ok(mut slot) = pending().lock() {
            slot.take();
        }
        return Err(err);
    }

    let mut shown = false;
    let timeout = tokio::time::sleep(SEARCH_TIMEOUT);
    tokio::pin!(rx);
    tokio::pin!(captcha_rx);
    tokio::pin!(timeout);
    let result = loop {
        tokio::select! {
            biased;
            got = &mut rx => {
                break got.map_err(|_| "поиск прерван".to_string());
            }
            _ = &mut captcha_rx, if !shown => {
                shown = true;
                let _ = with_window(&app, |window| {
                    let _ = window.set_skip_taskbar(false);
                    let _ = window.show();
                    let _ = window.set_focus();
                }).await;
            }
            _ = &mut timeout => {
                break Err("поиск не дал результатов (таймаут или капча)".into());
            }
        }
    };
    if let Ok(mut slot) = pending().lock() {
        slot.take();
    }
    if let Ok(mut slot) = captcha_wait().lock() {
        slot.take();
    }
    let _ = with_window(&app, |window| {
        let _ = window.close();
    }).await;
    result
}

#[cfg(test)]
mod tests {
    use super::{allow_search_navigation, search_script, search_url, take_callback_hits};
    use tauri::Url;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect(raw)
    }

    #[test]
    fn parses_callback_hits() {
        let mut parsed = url("http://agent-search.i-coder.internal/done");
        parsed.set_fragment(Some(r#"[{"title":"A","url":"https://a.test/","snippet":"s"}]"#));
        let hits = take_callback_hits(&parsed).expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "A");
        assert_eq!(hits[0].url, "https://a.test/");
        assert_eq!(hits[0].snippet, "s");
    }

    #[test]
    fn ignores_empty_callback() {
        assert!(take_callback_hits(&url("http://agent-search.i-coder.internal/done#%5B%5D")).is_none());
    }

    #[test]
    fn picks_engine_url_and_parser() {
        let google = search_url("rust lang", "google").unwrap();
        assert_eq!(google.host_str(), Some("www.google.com"));
        assert!(google.query_pairs().any(|(k, v)| k == "q" && v == "rust lang"));
        assert!(search_script("google").contains("div.g"));
        assert!(search_script("google").contains("/captcha"));

        let yandex = search_url("rust", "yandex").unwrap();
        assert_eq!(yandex.host_str(), Some("yandex.ru"));
        assert!(yandex.query_pairs().any(|(k, v)| k == "text" && v == "rust"));
        assert!(search_script("yandex").contains("li.serp-item"));

        let duck = search_url("rust", "duckduckgo").unwrap();
        assert_eq!(duck.host_str(), Some("html.duckduckgo.com"));
        assert!(duck.path().contains("/html"));
        assert!(search_script("duckduckgo").contains("result__a"));

        let unknown = search_url("rust", "mail").unwrap();
        assert_eq!(unknown.host_str(), Some("www.google.com"));
    }

    #[test]
    fn allows_google_and_blocks_callback() {
        assert!(allow_search_navigation(&url("https://www.google.com/search?q=rust")));
        assert!(!allow_search_navigation(&url(
            "http://agent-search.i-coder.internal/done#%5B%5D"
        )));
        assert!(!allow_search_navigation(&url("http://agent-search.i-coder.internal/captcha")));
        assert!(!allow_search_navigation(&url("javascript:alert(1)")));
    }
}
