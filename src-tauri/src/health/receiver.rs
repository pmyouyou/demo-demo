//! 健康快照接收端：只监听回环地址，只接受 JSON 快照。
//!
//! 协议：`POST /snapshot` + JSON body（字段同 `Snapshot`），成功返回 204。
//! 可选用令牌：`X-SmartPets-Token: <token>` 或 `Authorization: Bearer <token>`。
//! 令牌为空时保持旧协议兼容；拒绝外部 Origin，限制并发与包体，磁盘写入按分钟节流。

use super::{now_epoch, write_cache, HealthState, Snapshot};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

pub const DEFAULT_PORT: u16 = 17878;
const MAX_CONNECTIONS: usize = 8;
const WRITE_INTERVAL_SEC: i64 = 60;
const HEADER_LIMIT: usize = 64 * 1024;
const BODY_LIMIT: usize = 256 * 1024;

struct ReceiverState {
    token: String,
    app: tauri::AppHandle,
    last_write: Mutex<i64>,
    pending: Mutex<Option<Snapshot>>,
    connections: AtomicUsize,
}

struct ConnGuard(Arc<ReceiverState>);

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.connections.fetch_sub(1, Ordering::SeqCst);
    }
}

fn header(head: &str, name: &str) -> Option<String> {
    head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        if k.eq_ignore_ascii_case(name) {
            Some(v.trim().to_string())
        } else {
            None
        }
    })
}

pub fn spawn(port: u16, app: tauri::AppHandle, token: String) {
    let addr = format!("127.0.0.1:{port}");
    let listener = match TcpListener::bind(&addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[SmartPets] 健康接收端无法绑定 {addr}: {e}");
            let _ = app.emit("smartpets://receiver-error", format!("健康数据端口 {port} 被占用"));
            return;
        }
    };

    let state = Arc::new(ReceiverState {
        token,
        app: app.clone(),
        last_write: Mutex::new(0),
        pending: Mutex::new(None),
        connections: AtomicUsize::new(0),
    });

    // 独立线程把节流期间的最新快照补写回磁盘，避免频繁 POST 反复写盘
    let flusher = state.clone();
    std::thread::Builder::new()
        .name("health-cache-flusher".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(WRITE_INTERVAL_SEC as u64));
            let pending = flusher.pending.lock().ok().and_then(|mut g| g.take());
            if let Some(snap) = pending {
                if write_cache(&snap).is_ok() {
                    if let Ok(mut last) = flusher.last_write.lock() {
                        *last = now_epoch();
                    }
                } else if let Ok(mut g) = flusher.pending.lock() {
                    *g = Some(snap);
                }
            }
        })
        .ok();

    std::thread::Builder::new()
        .name("health-receiver".into())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                if state.connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                    state.connections.fetch_sub(1, Ordering::SeqCst);
                    let mut s = stream;
                    let _ = respond(&mut s, 429, "too many connections");
                    continue;
                }
                let state = state.clone();
                std::thread::Builder::new().spawn(move || {
                    let _guard = ConnGuard(state.clone());
                    let mut s = stream;
                    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
                    let _ = handle(&mut s, &state);
                }).ok();
            }
        })
        .ok();
}

fn handle(stream: &mut TcpStream, state: &ReceiverState) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if buf.len() > HEADER_LIMIT {
            return respond(stream, 413, "too large");
        }
    }

    let head_end = match buf.windows(4).position(|w| w == b"\r\n\r\n") {
        Some(i) => i + 4,
        None => return respond(stream, 400, "bad request"),
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();

    if method != "POST" || path != "/snapshot" {
        return respond(stream, 404, "not found");
    }

    // 只接受本机浏览器/配套 App；网页跨站 POST 会带外部 Origin，直接拒绝
    let host = header(&head, "host").unwrap_or_default();
    if !(host.starts_with("127.0.0.1:") || host.starts_with("localhost:")) {
        return respond(stream, 403, "forbidden host");
    }
    if let Some(origin) = header(&head, "origin") {
        if !(origin.starts_with("http://127.0.0.1") || origin.starts_with("http://localhost")) {
            return respond(stream, 403, "forbidden origin");
        }
    }

    // 令牌为空时保持旧协议可用；设置后两种写法都收
    if !state.token.is_empty() {
        let supplied = header(&head, "x-smartpets-token").or_else(|| {
            header(&head, "authorization").and_then(|v| v.strip_prefix("Bearer ").map(str::to_string))
        });
        if supplied.as_deref() != Some(state.token.as_str()) {
            return respond(stream, 401, "unauthorized");
        }
    }

    let content_len = header(&head, "content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_len == 0 || content_len > BODY_LIMIT {
        return respond(stream, 400, "bad length");
    }

    let mut body = buf[head_end..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }

    match serde_json::from_slice::<Snapshot>(&body[..content_len.min(body.len())]) {
        Ok(mut snap) => {
            if snap.updated_at_epoch <= 0 {
                snap.updated_at_epoch = now_epoch();
            }
            if snap.source.is_empty() {
                snap.source = "companion".into();
            }

            // 内存里放最新值，面板收到事件后不必等磁盘节流窗口
            let hs = state.app.state::<HealthState>();
            if let Ok(mut g) = hs.latest.lock() {
                *g = Some(snap.clone());
            }

            let now = now_epoch();
            if let Ok(mut last) = state.last_write.lock() {
                if now - *last >= WRITE_INTERVAL_SEC {
                    if write_cache(&snap).is_ok() {
                        *last = now;
                        if let Ok(mut pending) = state.pending.lock() {
                            *pending = None;
                        }
                    }
                } else if let Ok(mut pending) = state.pending.lock() {
                    *pending = Some(snap.clone());
                }
            }

            let _ = state.app.emit("smartpets://health-updated", ());
            respond(stream, 204, "")
        }
        Err(_) => respond(stream, 400, "bad json"),
    }
}

fn respond(stream: &mut TcpStream, code: u16, msg: &str) -> std::io::Result<()> {
    let reason = match code {
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        _ => "Internal Server Error",
    };
    let body = if code == 204 { String::new() } else { msg.to_string() };
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}
