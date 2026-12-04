use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, OnceCell};

static HUB: OnceCell<Hub> = OnceCell::const_new();

/// Один адрес на всё время процесса. Кадр — сырой JPEG, без base64.
pub struct Hub {
    url: String,
    encoded: watch::Sender<Option<Arc<str>>>,
    jpeg: watch::Sender<Option<Arc<[u8]>>>,
}

pub async fn ensure() -> Result<&'static Hub, String> {
    HUB.get_or_try_init(Hub::bind).await
}

pub fn publish_encoded(data: &str) {
    let Some(hub) = HUB.get() else {
        return;
    };
    if data.len() > 2_000_000 {
        return;
    }
    let _ = hub.encoded.send(Some(Arc::from(data)));
}

impl Hub {
    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn jpeg_frames(&self) -> watch::Receiver<Option<Arc<[u8]>>> {
        self.jpeg.subscribe()
    }

    async fn bind() -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|err| err.to_string())?;
        let port = listener.local_addr().map_err(|err| err.to_string())?.port();
        let (encoded_tx, encoded_rx) = watch::channel(None::<Arc<str>>);
        let (jpeg_tx, jpeg_rx) = watch::channel(None::<Arc<[u8]>>);
        tokio::spawn(decode_loop(encoded_rx, jpeg_tx.clone()));
        tokio::spawn(accept_loop(listener, jpeg_rx));
        Ok(Self {
            url: format!("http://127.0.0.1:{port}/stream"),
            encoded: encoded_tx,
            jpeg: jpeg_tx,
        })
    }
}

async fn decode_loop(
    mut encoded: watch::Receiver<Option<Arc<str>>>,
    jpeg: watch::Sender<Option<Arc<[u8]>>>,
) {
    loop {
        if encoded.changed().await.is_err() {
            break;
        }
        let raw = encoded.borrow_and_update().clone();
        let Some(raw) = raw else {
            continue;
        };
        if let Some(frame) = decode_jpeg(&raw) {
            let _ = jpeg.send(Some(frame));
        }
    }
}

fn decode_jpeg(raw: &str) -> Option<Arc<[u8]>> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw.trim())
        .ok()?;
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    Some(Arc::from(bytes))
}

async fn accept_loop(listener: TcpListener, frames: watch::Receiver<Option<Arc<[u8]>>>) {
    loop {
        let Ok((socket, peer)) = listener.accept().await else {
            break;
        };
        if !peer.ip().is_loopback() {
            continue;
        }
        let frames = frames.clone();
        tokio::spawn(serve(socket, frames));
    }
}

async fn serve(mut socket: TcpStream, mut frames: watch::Receiver<Option<Arc<[u8]>>>) {
    let Some(request) = read_request(&mut socket).await else {
        return;
    };
    let first = request.lines().next().unwrap_or("");
    if !is_stream_get(first) {
        let _ = socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            .await;
        return;
    }
    let header = b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
    if socket.write_all(header).await.is_err() {
        return;
    }
    loop {
        let frame = frames.borrow_and_update().clone();
        if let Some(jpeg) = frame {
            if write_part(&mut socket, &jpeg).await.is_err() {
                return;
            }
        }
        if frames.changed().await.is_err() {
            return;
        }
    }
}

async fn read_request(socket: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 512];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(2), socket.read(&mut tmp))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 8192 {
            break;
        }
    }
    String::from_utf8(buf).ok()
}

fn is_stream_get(line: &str) -> bool {
    let mut parts = line.trim().split_whitespace();
    let method = parts.next();
    let path = parts.next();
    let version = parts.next();
    method == Some("GET")
        && path == Some("/stream")
        && matches!(version, Some("HTTP/1.1") | Some("HTTP/1.0"))
}

async fn write_part(socket: &mut TcpStream, jpeg: &[u8]) -> std::io::Result<()> {
    let header = format!(
        "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
        jpeg.len()
    );
    socket.write_all(header.as_bytes()).await?;
    socket.write_all(jpeg).await?;
    socket.write_all(b"\r\n").await?;
    socket.flush().await
}

#[cfg(test)]
mod tests {
    use super::{decode_jpeg, is_stream_get, Hub};
    use base64::Engine;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[test]
    fn only_the_stream_path_is_served() {
        assert!(is_stream_get("GET /stream HTTP/1.1"));
        assert!(is_stream_get("GET /stream HTTP/1.0"));
        assert!(!is_stream_get("GET /stream?x=1 HTTP/1.1"));
        assert!(!is_stream_get("GET /other HTTP/1.1"));
        assert!(!is_stream_get("POST /stream HTTP/1.1"));
    }

    #[test]
    fn decode_keeps_jpeg_and_drops_other_bytes() {
        let jpeg = [0xFFu8, 0xD8, 0xFF, 0xD9];
        let raw = base64::engine::general_purpose::STANDARD.encode(jpeg);
        let decoded = decode_jpeg(&raw).unwrap();
        assert_eq!(&decoded[..], &jpeg);
        assert!(decode_jpeg("AAAA").is_none());
    }

    #[test]
    fn stream_writes_raw_jpeg_without_base64() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let hub = Hub::bind().await.unwrap();
            let jpeg = [0xFFu8, 0xD8, 0x11, 0xD9];
            let raw = base64::engine::general_purpose::STANDARD.encode(jpeg);
            let _ = hub.encoded.send(Some(std::sync::Arc::from(raw.as_str())));
            let addr = hub
                .url
                .trim_start_matches("http://")
                .trim_end_matches("/stream");
            let mut socket = TcpStream::connect(addr).await.unwrap();
            socket
                .write_all(b"GET /stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .unwrap();
            let mut buf = vec![0u8; 4096];
            let mut got = Vec::new();
            loop {
                let n =
                    tokio::time::timeout(std::time::Duration::from_secs(2), socket.read(&mut buf))
                        .await
                        .unwrap()
                        .unwrap();
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
                if got.windows(jpeg.len()).any(|w| w == jpeg) {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&got);
            assert!(text.contains("multipart/x-mixed-replace"));
            assert!(text.contains("Access-Control-Allow-Origin: *"));
            assert!(got.windows(jpeg.len()).any(|w| w == jpeg));
            assert!(!text.contains(&raw));
        });
    }
}
