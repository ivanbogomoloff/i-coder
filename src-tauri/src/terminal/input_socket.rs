//! Локальный WebSocket для ввода в PTY. Каждое нажатие не идёт через `invoke`:
//! кадр пишется в тот же `writer`, что и `terminal_write`.
//! Слушатель только на `127.0.0.1`. Сессия — в пути, секрет — в query.

use std::collections::HashMap;
use std::io::{self, ErrorKind};
use std::net::TcpListener as StdTcpListener;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::Message;

pub(super) type PtyWrite = Arc<dyn Fn(&[u8]) -> io::Result<()> + Send + Sync>;

struct SessionInput {
    write: PtyWrite,
    stops: Vec<oneshot::Sender<()>>,
}

pub(super) struct InputServer {
    token: String,
    port: u16,
    sessions: Arc<Mutex<HashMap<String, SessionInput>>>,
}

fn map_lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

fn random_token() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|err| io::Error::new(ErrorKind::Other, err))?;
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(32);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xf) as usize] as char);
    }
    Ok(out)
}

/// `None` — нет токена, путь чужой или токен пустой.
fn parse_input_target(path: &str, query: Option<&str>) -> Option<(String, String)> {
    let id = path.strip_prefix("/t/")?;
    if id.is_empty() || id.contains('/') {
        return None;
    }
    let query = query?;
    let token = query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        if key == "token" && !value.is_empty() {
            Some(value.to_string())
        } else {
            None
        }
    })?;
    Some((id.to_string(), token))
}

impl InputServer {
    fn start() -> io::Result<Arc<Self>> {
        let token = random_token()?;
        let std_listener = StdTcpListener::bind(("127.0.0.1", 0))?;
        std_listener.set_nonblocking(true)?;
        let port = std_listener.local_addr()?.port();
        // `terminal_open` runs on the blocking pool, tests call this from a plain thread.
        // Tokio registers the socket with the reactor only while a runtime is entered.
        let _enter = tauri::async_runtime::handle().inner().enter();
        let listener = TcpListener::from_std(std_listener)?;
        let sessions = Arc::new(Mutex::new(HashMap::new()));
        let server = Arc::new(Self {
            token,
            port,
            sessions: sessions.clone(),
        });
        let accept_token = server.token.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, peer)) => {
                        if !peer.ip().is_loopback() {
                            continue;
                        }
                        let sessions = sessions.clone();
                        let token = accept_token.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = serve_connection(stream, &token, &sessions).await;
                        });
                    }
                    Err(err) => {
                        eprintln!("terminal input accept: {err}");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        });
        Ok(server)
    }

    pub(super) fn url_for(&self, id: &str) -> String {
        format!("ws://127.0.0.1:{}/t/{id}?token={}", self.port, self.token)
    }

    pub(super) fn register(&self, id: String, write: PtyWrite) {
        map_lock(&self.sessions).insert(
            id,
            SessionInput {
                write,
                stops: Vec::new(),
            },
        );
    }

    fn disconnect(&self, id: &str) {
        let Some(session) = map_lock(&self.sessions).remove(id) else {
            return;
        };
        for stop in session.stops {
            let _ = stop.send(());
        }
    }

    fn disconnect_all(&self) {
        let sessions: Vec<SessionInput> = map_lock(&self.sessions)
            .drain()
            .map(|(_, session)| session)
            .collect();
        for session in sessions {
            for stop in session.stops {
                let _ = stop.send(());
            }
        }
    }
}

fn server_slot() -> &'static Mutex<Option<Arc<InputServer>>> {
    static SLOT: Mutex<Option<Arc<InputServer>>> = Mutex::new(None);
    &SLOT
}

/// Один слушатель на процесс. Повторный вызов после ошибки bind пробует снова.
pub(super) fn shared_server() -> Option<Arc<InputServer>> {
    let mut slot = map_lock(server_slot());
    if let Some(server) = slot.as_ref() {
        return Some(server.clone());
    }
    match InputServer::start() {
        Ok(server) => {
            *slot = Some(server.clone());
            Some(server)
        }
        Err(err) => {
            eprintln!("terminal input socket: {err}");
            None
        }
    }
}

pub(super) fn disconnect_session(id: &str) {
    let Some(server) = map_lock(server_slot()).clone() else {
        return;
    };
    server.disconnect(id);
}

pub(super) fn disconnect_all() {
    let Some(server) = map_lock(server_slot()).clone() else {
        return;
    };
    server.disconnect_all();
}

async fn serve_connection(
    stream: TcpStream,
    token: &str,
    sessions: &Arc<Mutex<HashMap<String, SessionInput>>>,
) -> Result<(), String> {
    let claimed: Arc<Mutex<Option<(String, String)>>> = Arc::new(Mutex::new(None));
    let slot = claimed.clone();
    let mut socket = accept_hdr_async(stream, move |request: &Request, response: Response| {
        let uri = request.uri();
        *map_lock(&slot) = parse_input_target(uri.path(), uri.query());
        Ok(response)
    })
    .await
    .map_err(|err| err.to_string())?;

    let claimed = map_lock(&claimed).take();
    let Some((id, got)) = claimed else {
        return Ok(());
    };
    if got != token {
        return Ok(());
    }

    let (stop_tx, mut stop_rx) = oneshot::channel();
    {
        let mut guard = map_lock(sessions);
        let Some(session) = guard.get_mut(&id) else {
            return Ok(());
        };
        session.stops.push(stop_tx);
    }

    loop {
        let message = tokio::select! {
            _ = &mut stop_rx => break,
            next = socket.next() => match next {
                Some(Ok(message)) => message,
                _ => break,
            },
        };
        let bytes = match message {
            Message::Text(text) => text.as_bytes().to_vec(),
            Message::Binary(bin) => bin.to_vec(),
            Message::Ping(payload) => {
                let _ = socket.send(Message::Pong(payload)).await;
                continue;
            }
            Message::Pong(_) | Message::Frame(_) => continue,
            Message::Close(_) => break,
        };
        let write = map_lock(sessions)
            .get(&id)
            .map(|session| session.write.clone());
        let Some(write) = write else {
            break;
        };
        if write(&bytes).is_err() {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use std::time::{Duration, Instant};
    use tokio_tungstenite::tungstenite::Message;

    #[test]
    fn parse_input_target_requires_session_and_token() {
        assert_eq!(
            parse_input_target("/t/abc", Some("token=dead")),
            Some(("abc".into(), "dead".into()))
        );
        assert!(parse_input_target("/t/abc", None).is_none());
        assert!(parse_input_target("/t/abc", Some("token=")).is_none());
        assert!(parse_input_target("/other", Some("token=dead")).is_none());
        assert!(parse_input_target("/t/a/b", Some("token=dead")).is_none());
    }

    #[test]
    fn input_socket_rejects_missing_token_and_writes_frames() {
        let server = InputServer::start().expect("bind");
        let got = Arc::new(Mutex::new(Vec::<u8>::new()));
        let write_got = got.clone();
        server.register(
            "sess".into(),
            Arc::new(move |data| {
                map_lock(&write_got).extend_from_slice(data);
                Ok(())
            }),
        );

        tauri::async_runtime::block_on(async {
            let bare = format!("ws://127.0.0.1:{}/t/sess", server.port);
            assert_connection_closed(bare).await;
            assert!(map_lock(&got).is_empty(), "rejected socket must not write");

            let wrong = format!("ws://127.0.0.1:{}/t/sess?token=nope", server.port);
            assert_connection_closed(wrong).await;
            assert!(map_lock(&got).is_empty(), "wrong token must not write");

            let (mut socket, _) = tokio_tungstenite::connect_async(server.url_for("sess"))
                .await
                .expect("authorized socket");
            socket.send(Message::text("hi")).await.expect("text");
            socket
                .send(Message::binary(&b"\x1b[A"[..]))
                .await
                .expect("binary");

            let start = Instant::now();
            loop {
                if map_lock(&got).as_slice() == b"hi\x1b[A" {
                    break;
                }
                if start.elapsed() > Duration::from_secs(2) {
                    panic!("bytes did not arrive: {:?}", map_lock(&got));
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });

        server.disconnect("sess");
    }

    async fn assert_connection_closed(url: String) {
        match tokio_tungstenite::connect_async(url).await {
            Err(_) => {}
            Ok((mut socket, _)) => {
                let ended = tokio::time::timeout(Duration::from_secs(2), socket.next())
                    .await
                    .expect("close timed out");
                match ended {
                    None => {}
                    Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
                    Some(Ok(other)) => panic!("unexpected frame {other:?}"),
                }
            }
        }
    }
}
