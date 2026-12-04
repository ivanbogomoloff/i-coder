use tauri::{Manager, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

/// True when the WebView may load this URL itself: the app bundle, the dev
/// server, and in-document schemes (media, srcdoc). Anything else is external.
pub fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "blob" | "data" | "about" => true,
        "http" | "https" => is_app_host(url.host_str()),
        _ => false,
    }
}

fn is_app_host(host: Option<&str>) -> bool {
    let Some(host) = host else {
        return false;
    };
    let host = host.trim_matches(['[', ']']);
    host.eq_ignore_ascii_case("localhost")
        || host.eq_ignore_ascii_case("tauri.localhost")
        || host.eq_ignore_ascii_case("asset.localhost")
        || host == "127.0.0.1"
        || host == "::1"
}

/// Open an external http(s) URL in the system browser. App URLs and other schemes are ignored.
pub fn open_external_http<R: Runtime>(app: &impl Manager<R>, url: &Url) {
    if !matches!(url.scheme(), "http" | "https") || is_app_url(url) {
        return;
    }
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
}

#[cfg(test)]
mod tests {
    use super::is_app_url;
    use tauri::Url;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect(raw)
    }

    #[test]
    fn allows_app_urls() {
        for raw in [
            "http://localhost:5174/",
            "http://127.0.0.1:5174/docs/",
            "http://[::1]/",
            "https://tauri.localhost/",
            "http://tauri.localhost/index.html",
            "https://asset.localhost/file",
            "tauri://localhost/",
            "asset://localhost/x",
            "blob:http://localhost/11111111-1111-1111-1111-111111111111",
            "data:text/html,hi",
            "about:blank",
            "about:srcdoc",
        ] {
            assert!(is_app_url(&url(raw)), "{raw}");
        }
    }

    #[test]
    fn rejects_external_urls() {
        for raw in [
            "https://php.net/manual",
            "https://i-coder.ru/docs/",
            "http://example.com/",
            "javascript:alert(1)",
            "file:///etc/passwd",
        ] {
            assert!(!is_app_url(&url(raw)), "{raw}");
        }
    }
}
