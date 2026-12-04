use std::sync::OnceLock;
use std::time::Duration;

use tauri::State;

use crate::http::HttpState;

const MAX_BYTES: usize = 2_000_000;
const MAX_CHARS: usize = 40_000;

fn noise() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r"(?is)<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<nav\b[^>]*>.*?</nav>",
        )
        .expect("strip regex")
    })
}

/// Drop script, style, and nav before markdown conversion.
pub fn strip_noise(html: &str) -> String {
    noise().replace_all(html, "").into_owned()
}

fn truncate(text: &str) -> String {
    let mut end = text.len();
    let mut count = 0;
    for (idx, _) in text.char_indices() {
        if count == MAX_CHARS {
            end = idx;
            break;
        }
        count += 1;
    }
    if end < text.len() {
        format!("{}\n…[truncated]", &text[..end])
    } else {
        text.to_string()
    }
}

fn to_markdown(html: &str) -> Result<String, String> {
    let cleaned = strip_noise(html);
    let markdown = htmd::HtmlToMarkdown::new()
        .convert(&cleaned)
        .map_err(|err| err.to_string())?;
    let trimmed = markdown.trim();
    if trimmed.is_empty() {
        return Err("страница без текста".into());
    }
    Ok(truncate(trimmed))
}

/// Fetch a page and return cleaned markdown. Not a search provider.
#[tauri::command]
pub async fn agent_fetch_page_text(state: State<'_, HttpState>, url: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "некорректный url".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("только http и https".into());
    }
    let client = state.follow_client();
    let mut request = client
        .get(parsed.clone())
        .timeout(Duration::from_secs(20))
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (compatible; i-coder; +https://i-coder.ru)",
        )
        .header(reqwest::header::ACCEPT, "text/html,application/xhtml+xml");
    if let Some(cookie) = state.cookie_header(&parsed) {
        request = request.header(reqwest::header::COOKIE, cookie);
    }
    let response = request.send().await.map_err(|err| err.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|err| err.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("страница слишком большая".into());
    }
    let html = String::from_utf8_lossy(&bytes);
    to_markdown(&html)
}

#[cfg(test)]
mod tests {
    use super::{strip_noise, truncate};

    #[test]
    fn strips_script_style_and_nav() {
        let html = "<nav>menu</nav><style>a{}</style><script>alert(1)</script><p>Hello</p>";
        let cleaned = strip_noise(html);
        assert!(!cleaned.to_lowercase().contains("<script"));
        assert!(!cleaned.to_lowercase().contains("<style"));
        assert!(!cleaned.to_lowercase().contains("<nav"));
        assert!(cleaned.contains("Hello"));
    }

    #[test]
    fn truncates_by_chars() {
        let long = "я".repeat(40_001);
        let out = truncate(&long);
        assert!(out.ends_with("…[truncated]"));
        assert!(out.chars().count() < 40_020);
    }
}
