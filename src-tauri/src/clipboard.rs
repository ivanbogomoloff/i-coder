//! Системный буфер для desktop. Читается в процессе приложения, без
//! `navigator.clipboard` и кнопки Paste у WKWebView.

use arboard::Clipboard;
use serde::Serialize;

#[derive(Serialize)]
#[serde(tag = "kind")]
pub enum ClipboardRead {
    #[serde(rename = "image")]
    Image { mime: String, base64: String },
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "empty")]
    Empty,
}

/// Синхронная команда: на macOS pasteboard доступен только с главного потока.
#[tauri::command]
pub fn clipboard_read() -> ClipboardRead {
    let mut clipboard = match Clipboard::new() {
        Ok(clipboard) => clipboard,
        Err(_) => return ClipboardRead::Empty,
    };

    if let Ok(image) = clipboard.get_image() {
        if let Some(png) = png_from_rgba(image.width, image.height, image.bytes.as_ref()) {
            return ClipboardRead::Image {
                mime: "image/png".into(),
                base64: base64_encode(&png),
            };
        }
    }

    if let Ok(text) = clipboard.get_text() {
        if !text.is_empty() {
            return ClipboardRead::Text { text };
        }
    }

    ClipboardRead::Empty
}

fn png_from_rgba(width: usize, height: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    let width = u32::try_from(width).ok()?;
    let height = u32::try_from(height).ok()?;
    if width == 0 || height == 0 {
        return None;
    }
    let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
    if rgba.len() < expected {
        return None;
    }

    let mut buf = Vec::new();
    let mut encoder = png::Encoder::new(&mut buf, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(&rgba[..expected]).ok()?;
    writer.finish().ok()?;
    Some(buf)
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = (u32::from(bytes[i]) << 16) | (u32::from(bytes[i + 1]) << 8) | u32::from(bytes[i + 2]);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push(TABLE[(n & 63) as usize] as char);
        i += 3;
    }
    let rest = bytes.len() - i;
    if rest == 1 {
        let n = u32::from(bytes[i]) << 16;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rest == 2 {
        let n = (u32::from(bytes[i]) << 16) | (u32::from(bytes[i + 1]) << 8);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{base64_encode, png_from_rgba};

    #[test]
    fn encodes_rgba_pixel_as_png() {
        let png = png_from_rgba(1, 1, &[255, 0, 0, 255]).expect("png");
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    #[test]
    fn skips_empty_image() {
        assert!(png_from_rgba(0, 1, &[255, 0, 0, 255]).is_none());
        assert!(png_from_rgba(1, 1, &[255, 0, 0]).is_none());
    }

    #[test]
    fn base64_pads() {
        assert_eq!(base64_encode(b"Man"), "TWFu");
        assert_eq!(base64_encode(b"Ma"), "TWE=");
        assert_eq!(base64_encode(b"M"), "TQ==");
    }
}
