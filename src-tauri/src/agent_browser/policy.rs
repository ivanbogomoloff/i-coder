use tauri::Url;

const CALLBACK_HOST: &str = "agent-browser.i-coder.internal";
/// Порт dev-сервера оболочки IDE (`tauri.conf.json` → `build.devUrl`).
const IDE_DEV_PORT: u16 = 5174;

fn host_of(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    Some(host.trim_matches(['[', ']']).to_ascii_lowercase())
}

fn is_loopback(host: &str) -> bool {
    host == "localhost" || host == "127.0.0.1" || host == "::1"
}

/// Оболочка IDE: свой протокол. Dev-сервер на 5174 — только пока IDE грузится с Vite.
/// В установленной сборке чужой localhost на 5174 остаётся доступен.
fn is_ide_shell(url: &Url, ide_dev: bool) -> bool {
    match url.scheme() {
        "tauri" | "asset" => true,
        "http" | "https" => {
            let Some(host) = host_of(url) else {
                return false;
            };
            if host == "tauri.localhost" || host == "asset.localhost" {
                return true;
            }
            ide_dev && is_loopback(&host) && url.port() == Some(IDE_DEV_PORT)
        }
        _ => false,
    }
}

fn allow_browser_navigation_for(url: &Url, ide_dev: bool) -> bool {
    if host_of(url).as_deref() == Some(CALLBACK_HOST) {
        return false;
    }
    if is_ide_shell(url, ide_dev) {
        return false;
    }
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
}

/// http(s) для вкладки браузера. Callback-хост, оболочка IDE и прочие схемы не грузятся.
pub fn allow_browser_navigation(url: &Url) -> bool {
    allow_browser_navigation_for(url, tauri::is_dev())
}

pub fn parse_http_url(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("пустой адрес".into());
    }
    if raw.chars().count() > 2000 {
        return Err("слишком длинный адрес".into());
    }
    let url = Url::parse(raw).map_err(|err| err.to_string())?;
    if !allow_browser_navigation(&url) {
        return Err("этот адрес нельзя открыть во встроенном браузере".into());
    }
    Ok(url)
}

/// Документ, который Chrome может догрузить сам: пустая вкладка и страница ошибки.
/// Всё остальное проходит через тот же allowlist, что и адресная строка.
pub fn allow_document(raw: &str) -> bool {
    if raw == "about:blank" || raw.starts_with("chrome-error://") {
        return true;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    allow_browser_navigation(&url)
}

#[cfg(test)]
mod tests {
    use super::{
        allow_browser_navigation, allow_browser_navigation_for, allow_document, is_ide_shell,
    };
    use tauri::Url;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect(raw)
    }

    #[test]
    fn allows_external_and_user_localhost() {
        assert!(allow_browser_navigation(&url("https://example.com/docs")));
        assert!(allow_browser_navigation(&url("http://127.0.0.1:5173/")));
        assert!(allow_browser_navigation(&url("http://localhost:3000/app")));
        assert!(allow_browser_navigation_for(
            &url("http://localhost:5174/"),
            false
        ));
        assert!(allow_browser_navigation_for(
            &url("http://127.0.0.1:5174/"),
            false
        ));
        assert!(allow_browser_navigation_for(
            &url("http://[::1]:5174/"),
            false
        ));
    }

    #[test]
    fn blocks_ide_shell_callback_and_other_schemes() {
        assert!(!is_ide_shell(&url("http://localhost:5174/"), false));
        assert!(!is_ide_shell(
            &url("http://127.0.0.1:5174/index.html"),
            false
        ));
        assert!(is_ide_shell(&url("http://localhost:5174/"), true));
        assert!(is_ide_shell(&url("http://127.0.0.1:5174/index.html"), true));
        assert!(is_ide_shell(&url("https://tauri.localhost/"), false));
        assert!(is_ide_shell(&url("tauri://localhost/"), false));
        assert!(is_ide_shell(&url("asset://localhost/x"), false));
        for raw in [
            "https://tauri.localhost/",
            "http://asset.localhost/file",
            "tauri://localhost/",
            "asset://localhost/x",
            "http://agent-browser.i-coder.internal/result",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "about:blank",
        ] {
            assert!(!allow_browser_navigation(&url(raw)), "{raw}");
        }
        for raw in [
            "http://localhost:5174/",
            "http://127.0.0.1:5174/",
            "http://[::1]:5174/",
        ] {
            assert!(!allow_browser_navigation_for(&url(raw), true), "{raw}");
        }
    }

    #[test]
    fn document_allows_blank_and_blocks_ide_shell() {
        assert!(allow_document("about:blank"));
        assert!(allow_document("chrome-error://chromewebdata/"));
        assert!(allow_document("https://example.com/"));
        assert_eq!(allow_document("http://127.0.0.1:5174/"), !tauri::is_dev());
        assert!(allow_browser_navigation_for(
            &url("http://127.0.0.1:5174/"),
            false
        ));
        assert!(!allow_browser_navigation_for(
            &url("http://127.0.0.1:5174/"),
            true
        ));
        assert!(!allow_document("file:///etc/passwd"));
        assert!(!allow_document("javascript:alert(1)"));
    }
}
