//! The WebSocket server: binding, handshake origin check, pairing, frame loop, staleness.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_store::StoreExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::pairing::{aggregate, ApprovedExtensions, AuthCheck, ExtensionStatus, ExtensionSummary};
use super::protocol::{
    extension_id, parse_extension_origin, parse_frame, Bye, ClientMessage, PlaybackUpdate,
    RejectReason, ServerMessage, WelcomeStatus, MAX_MESSAGE_BYTES,
};

pub const PORTS: std::ops::RangeInclusive<u16> = 48765..=48770;
pub const PLAYBACK_EVENT: &str = "extension-playback";
/// A tab stopped reporting (`bye` with a tab id), or a whole client went away (`tabId` null).
pub const TAB_GONE_EVENT: &str = "extension-tab-gone";
pub const STATUS_EVENT: &str = "extension-status";
pub const PAIRING_REQUEST_EVENT: &str = "extension-pairing-request";
pub const PAIRING_RESOLVED_EVENT: &str = "extension-pairing-resolved";

const STORE_FILE: &str = "extension.json";
const KEY_APPROVED: &str = "approved";
const KEY_PORT: &str = "port";

const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const PAIRING_TIMEOUT: Duration = Duration::from_secs(30);
const STALE_AFTER_MS: i64 = 3_000;
const STATUS_TICK: Duration = Duration::from_millis(500);
const MAX_CONNECTIONS: usize = 16;

fn now_ms() -> i64 {
    crate::media_source::now_unix_ms()
}

// ---------------------------------------------------------------------------
// Shared state

struct Client {
    authenticated: bool,
    last_seen_ms: i64,
}

struct PendingPairing {
    request: PairingRequest,
    token: String,
    /// Taken by `respond_extension_pairing`; the connection task keeps the entry (and the
    /// token) until it has stored the decision.
    respond: Option<oneshot::Sender<bool>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRequest {
    pub request_id: String,
    pub origin: String,
    pub extension_id: String,
    pub ext_version: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingResolved {
    request_id: String,
    outcome: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaybackEvent {
    client_id: u64,
    origin: String,
    received_at_ms: i64,
    update: PlaybackUpdate,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TabGone {
    client_id: u64,
    tab_id: Option<i64>,
}

fn emit_tab_gone(app: &AppHandle, client_id: u64, tab_id: Option<i64>) {
    if let Err(e) = app.emit(TAB_GONE_EVENT, TabGone { client_id, tab_id }) {
        log::warn!("extension: emit tab gone failed: {e}");
    }
}

#[derive(Default)]
struct Inner {
    port: Option<u16>,
    approved: ApprovedExtensions,
    clients: HashMap<u64, Client>,
    pending: HashMap<String, PendingPairing>,
    next_id: u64,
    last_status: Option<ExtensionStatus>,
}

#[derive(Default)]
pub struct ExtensionServer {
    inner: Mutex<Inner>,
}

impl ExtensionServer {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        }
    }

    pub fn status(&self) -> ExtensionStatus {
        let inner = self.lock();
        compute_status(&inner)
    }

    pub fn extensions(&self) -> Vec<ExtensionSummary> {
        self.lock().approved.summaries()
    }

    pub fn pending_requests(&self) -> Vec<PairingRequest> {
        self.lock()
            .pending
            .values()
            .map(|p| p.request.clone())
            .collect()
    }
}

fn compute_status(inner: &Inner) -> ExtensionStatus {
    let seen: Vec<i64> = inner
        .clients
        .values()
        .filter(|c| c.authenticated)
        .map(|c| c.last_seen_ms)
        .collect();
    aggregate(
        &seen,
        now_ms(),
        STALE_AFTER_MS,
        inner.pending.len(),
        inner.port,
    )
}

fn server(app: &AppHandle) -> Option<tauri::State<'_, Arc<ExtensionServer>>> {
    app.try_state::<Arc<ExtensionServer>>()
}

/// Emits `extension-status` if it changed since the last emission (or `force`).
fn publish_status(app: &AppHandle, force: bool) {
    let Some(state) = server(app) else { return };
    let status = {
        let mut inner = state.lock();
        let status = compute_status(&inner);
        if !force && inner.last_status.as_ref() == Some(&status) {
            return;
        }
        inner.last_status = Some(status.clone());
        status
    };
    if let Err(e) = app.emit(STATUS_EVENT, &status) {
        log::warn!("extension: emit status failed: {e}");
    }
}

fn save_approved(app: &AppHandle, approved: &ApprovedExtensions) {
    let store = match app.store(STORE_FILE) {
        Ok(s) => s,
        Err(e) => {
            log::warn!("extension: cannot open store: {e}");
            return;
        }
    };
    match serde_json::to_value(approved) {
        Ok(v) => store.set(KEY_APPROVED, v),
        Err(e) => log::warn!("extension: cannot serialize approvals: {e}"),
    }
    if let Err(e) = store.save() {
        log::warn!("extension: saving store failed: {e}");
    }
}

fn load_approved(app: &AppHandle) -> ApprovedExtensions {
    app.store(STORE_FILE)
        .ok()
        .and_then(|s| s.get(KEY_APPROVED))
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

fn save_port(app: &AppHandle, port: u16) {
    if let Ok(store) = app.store(STORE_FILE) {
        store.set(KEY_PORT, port);
        if let Err(e) = store.save() {
            log::warn!("extension: saving store failed: {e}");
        }
    }
}

// ---------------------------------------------------------------------------
// Startup

/// Binds 127.0.0.1 on the first free port of [`PORTS`] and serves forever.
pub fn start(app: &AppHandle) {
    let state = Arc::new(ExtensionServer::default());
    state.lock().approved = load_approved(app);
    app.manage(state);

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(listener) = bind().await else {
            log::error!(
                "extension: ports {}-{} are all in use; browser extension support is off",
                PORTS.start(),
                PORTS.end()
            );
            return;
        };
        let port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(*PORTS.start());
        if let Some(s) = server(&handle) {
            s.lock().port = Some(port);
        }
        save_port(&handle, port);
        log::info!("extension: listening on ws://127.0.0.1:{port}");
        publish_status(&handle, true);

        let ticker = handle.clone();
        tauri::async_runtime::spawn(async move {
            let mut tick = tokio::time::interval(STATUS_TICK);
            loop {
                tick.tick().await;
                publish_status(&ticker, false);
            }
        });

        loop {
            match listener.accept().await {
                Ok((stream, peer)) => {
                    let app = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        handle_connection(app, stream, peer).await
                    });
                }
                Err(e) => {
                    log::warn!("extension: accept failed: {e}");
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    });
}

async fn bind() -> Option<TcpListener> {
    for port in PORTS {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(l) => return Some(l),
            Err(e) => log::info!("extension: port {port} unavailable ({e})"),
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Connection handling

type Ws = WebSocketStream<TcpStream>;

async fn send(ws: &mut Ws, msg: &ServerMessage) -> bool {
    ws.send(Message::text(msg.to_json())).await.is_ok()
}

async fn close(ws: &mut Ws, code: CloseCode, reason: &str) {
    let frame = CloseFrame {
        code,
        reason: reason.to_string().into(),
    };
    if let Err(e) = ws.close(Some(frame)).await {
        log::debug!("extension: close failed: {e}");
    }
}

fn forbidden(reason: &str) -> ErrorResponse {
    let mut resp = ErrorResponse::new(Some(reason.to_string()));
    *resp.status_mut() = StatusCode::FORBIDDEN;
    resp
}

async fn handle_connection(app: AppHandle, stream: TcpStream, peer: SocketAddr) {
    let Some(state) = server(&app).map(|s| Arc::clone(&s)) else {
        return;
    };
    if state.lock().clients.len() >= MAX_CONNECTIONS {
        log::warn!("extension: too many connections, dropping {peer}");
        return;
    }

    // Reject at the HTTP handshake anything that is not an extension origin.
    let mut origin: Option<String> = None;
    // The Err type is fixed by tungstenite's `Callback` trait, so it cannot be boxed.
    #[allow(clippy::result_large_err)]
    let callback = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        let raw = req.headers().get("origin").and_then(|v| v.to_str().ok());
        match raw.and_then(parse_extension_origin) {
            Some(o) => {
                origin = Some(o);
                Ok(resp)
            }
            None => {
                log::warn!("extension: rejected handshake from {peer} with origin {raw:?}");
                Err(forbidden("origin not allowed"))
            }
        }
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_MESSAGE_BYTES));
    let mut ws =
        match tokio_tungstenite::accept_hdr_async_with_config(stream, callback, Some(config)).await
        {
            Ok(ws) => ws,
            Err(e) => {
                log::debug!("extension: handshake with {peer} failed: {e}");
                return;
            }
        };
    let Some(origin) = origin else { return };

    let id = {
        let mut inner = state.lock();
        inner.next_id += 1;
        let id = inner.next_id;
        inner.clients.insert(
            id,
            Client {
                authenticated: false,
                last_seen_ms: now_ms(),
            },
        );
        id
    };
    log::info!("extension: client {id} connected from {origin}");

    run_client(&app, &state, id, &origin, &mut ws).await;

    state.lock().clients.remove(&id);
    emit_tab_gone(&app, id, None);
    log::info!("extension: client {id} disconnected");
    publish_status(&app, true);
}

fn touch(state: &ExtensionServer, id: u64) {
    if let Some(c) = state.lock().clients.get_mut(&id) {
        c.last_seen_ms = now_ms();
    }
}

/// Reads the next text frame (answering protocol problems inline); None when closed.
async fn next_text(ws: &mut Ws, state: &ExtensionServer, id: u64) -> Option<String> {
    loop {
        match ws.next().await? {
            Ok(Message::Text(t)) => {
                touch(state, id);
                return Some(t.as_str().to_string());
            }
            Ok(Message::Binary(_)) => {
                touch(state, id);
                let err = super::protocol::FrameError::InvalidMessage(
                    "binary frames are not supported".into(),
                );
                if !send(ws, &ServerMessage::error(&err)).await {
                    return None;
                }
            }
            Ok(Message::Ping(_) | Message::Pong(_)) => touch(state, id),
            Ok(Message::Close(_)) => return None,
            Ok(Message::Frame(_)) => {}
            Err(e) => {
                // includes messages over MAX_MESSAGE_BYTES: the connection cannot continue
                log::debug!("extension: client {id} read error: {e}");
                return None;
            }
        }
    }
}

async fn run_client(
    app: &AppHandle,
    state: &Arc<ExtensionServer>,
    id: u64,
    origin: &str,
    ws: &mut Ws,
) {
    // 1. Every connection starts with hello.
    let hello = match tokio::time::timeout(HELLO_TIMEOUT, wait_for_hello(ws, state, id)).await {
        Ok(Some(h)) => h,
        Ok(None) => return,
        Err(_) => {
            let _ = send(ws, &ServerMessage::rejected(RejectReason::HelloRequired)).await;
            close(ws, CloseCode::Policy, "hello required").await;
            return;
        }
    };

    // 2. Authenticate or pair.
    let check = state.lock().approved.check(origin, &hello.token);
    match check {
        AuthCheck::Approved => {
            if !send(ws, &ServerMessage::welcome(WelcomeStatus::Paired)).await {
                return;
            }
        }
        AuthCheck::BadToken => {
            log::warn!("extension: client {id} ({origin}) sent a token that does not match");
            let _ = send(ws, &ServerMessage::rejected(RejectReason::BadToken)).await;
            close(ws, CloseCode::Policy, "bad token").await;
            return;
        }
        AuthCheck::UnknownOrigin => {
            if !send(ws, &ServerMessage::welcome(WelcomeStatus::Pending)).await {
                return;
            }
            match pair(app, state, id, origin, &hello, ws).await {
                Some(true) => {
                    if !send(ws, &ServerMessage::paired()).await {
                        return;
                    }
                }
                Some(false) => {
                    let _ = send(ws, &ServerMessage::rejected(RejectReason::Denied)).await;
                    close(ws, CloseCode::Policy, "pairing denied").await;
                    return;
                }
                None => return, // closed or timed out (already handled)
            }
        }
    }
    if let Some(c) = state.lock().clients.get_mut(&id) {
        c.authenticated = true;
        c.last_seen_ms = now_ms();
    }
    log::info!(
        "extension: client {id} ({origin}) paired, ext {}",
        hello.ext_version
    );
    publish_status(app, true);

    // 3. Playback updates.
    while let Some(text) = next_text(ws, state, id).await {
        match parse_frame(&text) {
            Ok(ClientMessage::Playback(update)) => {
                let event = PlaybackEvent {
                    client_id: id,
                    origin: origin.to_string(),
                    received_at_ms: now_ms(),
                    update,
                };
                if let Err(e) = app.emit(PLAYBACK_EVENT, &event) {
                    log::warn!("extension: emit playback failed: {e}");
                }
            }
            // A tab went quiet: forget that tab, keep the connection for the others.
            Ok(ClientMessage::Bye(Bye {
                tab_id: Some(tab_id),
                ..
            })) => emit_tab_gone(app, id, Some(tab_id)),
            // The whole extension is going away.
            Ok(ClientMessage::Bye(_)) => {
                close(ws, CloseCode::Normal, "bye").await;
                return;
            }
            Ok(ClientMessage::Ping(_)) => {
                // last_seen was already updated by next_text
                if !send(ws, &ServerMessage::pong()).await {
                    return;
                }
            }
            Ok(ClientMessage::Hello(_)) => {} // already authenticated; harmless
            Err(err) => {
                log::debug!("extension: client {id} sent a bad frame: {err}");
                if !send(ws, &ServerMessage::error(&err)).await {
                    return;
                }
            }
        }
    }
}

async fn wait_for_hello(
    ws: &mut Ws,
    state: &ExtensionServer,
    id: u64,
) -> Option<super::protocol::Hello> {
    loop {
        let text = next_text(ws, state, id).await?;
        match parse_frame(&text) {
            Ok(ClientMessage::Hello(h)) => return Some(h),
            Ok(_) => {
                if !send(ws, &ServerMessage::not_authenticated()).await {
                    return None;
                }
            }
            Err(err) => {
                if !send(ws, &ServerMessage::error(&err)).await {
                    return None;
                }
            }
        }
    }
}

/// Asks the user to approve an unknown extension. Some(true/false) = decided; None = the
/// connection closed or the 30 s window passed (the client was told and disconnected).
async fn pair(
    app: &AppHandle,
    state: &Arc<ExtensionServer>,
    id: u64,
    origin: &str,
    hello: &super::protocol::Hello,
    ws: &mut Ws,
) -> Option<bool> {
    let request_id = format!("{id}-{}", now_ms());
    let (respond, mut decision) = oneshot::channel();
    let request = PairingRequest {
        request_id: request_id.clone(),
        origin: origin.to_string(),
        extension_id: extension_id(origin).to_string(),
        ext_version: hello.ext_version.clone(),
        expires_at_ms: now_ms() + i64::try_from(PAIRING_TIMEOUT.as_millis()).unwrap_or(30_000),
    };
    state.lock().pending.insert(
        request_id.clone(),
        PendingPairing {
            request: request.clone(),
            token: hello.token.clone(),
            respond: Some(respond),
        },
    );
    log::info!("extension: pairing request {request_id} from {origin}");
    if let Err(e) = app.emit(PAIRING_REQUEST_EVENT, &request) {
        log::warn!("extension: emit pairing request failed: {e}");
    }
    publish_status(app, true);

    enum Wait {
        Decided(bool),
        TimedOut,
        Frame,
        Closed,
    }
    let deadline = tokio::time::sleep(PAIRING_TIMEOUT);
    tokio::pin!(deadline);
    let outcome = loop {
        let wait = tokio::select! {
            d = &mut decision => Wait::Decided(d.unwrap_or(false)),
            () = &mut deadline => Wait::TimedOut,
            text = next_text(ws, state, id) => if text.is_some() { Wait::Frame } else { Wait::Closed },
        };
        match wait {
            Wait::Decided(allow) => break Some(allow),
            Wait::TimedOut => {
                let _ = send(ws, &ServerMessage::rejected(RejectReason::Timeout)).await;
                close(ws, CloseCode::Policy, "pairing timed out").await;
                break None;
            }
            // Frames while pending are answered, but nothing is accepted yet.
            Wait::Frame => {
                if !send(ws, &ServerMessage::not_authenticated()).await {
                    break None;
                }
            }
            Wait::Closed => break None,
        }
    };

    let removed = state.lock().pending.remove(&request_id);
    let label = match outcome {
        Some(true) => "approved",
        Some(false) => "denied",
        None => "expired",
    };
    if outcome == Some(true) {
        if let Some(p) = removed {
            let approved = {
                let mut inner = state.lock();
                inner.approved.approve(origin, &p.token, now_ms());
                inner.approved.clone()
            };
            save_approved(app, &approved);
        }
    }
    log::info!("extension: pairing {request_id} {label}");
    let resolved = PairingResolved {
        request_id,
        outcome: label,
    };
    if let Err(e) = app.emit(PAIRING_RESOLVED_EVENT, &resolved) {
        log::warn!("extension: emit pairing resolved failed: {e}");
    }
    publish_status(app, true);
    outcome
}

// ---------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn get_extension_status(app: AppHandle) -> Option<ExtensionStatus> {
    server(&app).map(|s| s.status())
}

#[tauri::command]
pub fn list_extensions(app: AppHandle) -> Vec<ExtensionSummary> {
    server(&app).map(|s| s.extensions()).unwrap_or_default()
}

#[tauri::command]
pub fn list_extension_pairings(app: AppHandle) -> Vec<PairingRequest> {
    server(&app)
        .map(|s| s.pending_requests())
        .unwrap_or_default()
}

#[tauri::command]
pub fn respond_extension_pairing(
    app: AppHandle,
    request_id: String,
    allow: bool,
) -> Result<(), String> {
    let state = server(&app).ok_or("extension server not running")?;
    let respond = state
        .lock()
        .pending
        .get_mut(&request_id)
        .and_then(|p| p.respond.take())
        .ok_or("this pairing request has expired")?;
    respond
        .send(allow)
        .map_err(|_| "the extension disconnected".to_string())
}

#[tauri::command]
pub fn forget_extension(app: AppHandle, origin: String) -> Result<bool, String> {
    let state = server(&app).ok_or("extension server not running")?;
    let (removed, approved) = {
        let mut inner = state.lock();
        let removed = inner.approved.forget(&origin);
        (removed, inner.approved.clone())
    };
    if removed {
        save_approved(&app, &approved);
        log::info!("extension: forgot {origin}");
    }
    Ok(removed)
}
