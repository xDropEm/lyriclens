/**
 * Service worker: owns the single WebSocket to the LyricLens desktop app.
 *
 * Connecting from here (not from the page) means the Origin is chrome-extension://<id>,
 * which the desktop requires, and web-page local-network restrictions do not apply.
 * Active WebSocket traffic keeps an MV3 worker alive (Chrome 116+); a ping every 20 s
 * covers idle periods.
 */
import {
  KEEPALIVE_INTERVAL_MS,
  PROTOCOL_VERSION,
  parseDesktopMessage,
  type Bye,
  type Hello,
  type PlaybackUpdate,
  type Ping,
} from "@lyriclens/core";
import { isRuntimeMessage, type TabInfo, type WorkerState } from "../shared/messages";
import {
  backoffDelay,
  onDesktopMessage,
  portOrder,
  shouldReconnect,
  type Snapshot,
} from "./connection";

const CONNECT_TIMEOUT_MS = 2_000;
/** A tab that sent nothing for this long is treated as gone (we have no `tabs` permission). */
const TAB_GONE_MS = 15_000;
/** Updates older than this are not re-sent after (re)pairing. */
const FLUSH_MAX_AGE_MS = 10_000;

let snap: Snapshot = { state: "offline", port: null, error: null };
let ws: WebSocket | null = null;
let connecting = false;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const tabs = new Map<number, TabInfo>();

// ---------------------------------------------------------------------------
// Storage

async function getToken(): Promise<string> {
  const stored = await chrome.storage.local.get("token");
  const existing: unknown = stored["token"];
  if (typeof existing === "string" && /^[0-9a-f]{64}$/.test(existing)) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  await chrome.storage.local.set({ token });
  return token;
}

async function getLastPort(): Promise<number | null> {
  const stored = await chrome.storage.local.get("lastPort");
  const port: unknown = stored["lastPort"];
  return typeof port === "number" ? port : null;
}

/** Keeps the latest update per tab across worker restarts (for the popup). */
function persistTabs(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    chrome.storage.session.set({ tabs: [...tabs.values()] }).catch(() => undefined);
  }, 1_000);
}

async function restoreTabs(): Promise<void> {
  try {
    const stored = await chrome.storage.session.get("tabs");
    const list: unknown = stored["tabs"];
    if (!Array.isArray(list)) return;
    for (const t of list as TabInfo[]) {
      if (typeof t?.tabId === "number" && !tabs.has(t.tabId)) tabs.set(t.tabId, t);
    }
  } catch {
    // session storage unavailable: start empty
  }
}

// ---------------------------------------------------------------------------
// Connection

function setSnap(next: Partial<Snapshot>): void {
  snap = { ...snap, ...next };
}

function sendJson(value: Hello | PlaybackUpdate | Bye | Ping): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
}

function openSocket(port: number): Promise<WebSocket | null> {
  return new Promise((resolve) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(`ws://127.0.0.1:${port}`);
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      socket.close();
      resolve(null);
    }, CONNECT_TIMEOUT_MS);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve(socket);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
  });
}

function scheduleReconnect(): void {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void connect(), backoffDelay(attempt));
  attempt++;
}

function startKeepalive(): void {
  clearInterval(keepaliveTimer);
  keepaliveTimer = setInterval(() => {
    if (snap.state === "paired") sendJson({ type: "ping", protocolVersion: PROTOCOL_VERSION });
  }, KEEPALIVE_INTERVAL_MS);
}

function flush(): void {
  const now = Date.now();
  for (const t of tabs.values()) {
    if (now - t.receivedAtMs <= FLUSH_MAX_AGE_MS) sendJson(t.update);
  }
}

function attach(socket: WebSocket, port: number): void {
  ws = socket;
  setSnap({ port, error: null });
  chrome.storage.local.set({ lastPort: port }).catch(() => undefined);

  socket.onmessage = (event: MessageEvent<unknown>) => {
    if (typeof event.data !== "string") return;
    const msg = parseDesktopMessage(event.data);
    if (!msg) return;
    const { next, effect } = onDesktopMessage(snap, msg);
    snap = next;
    if (effect === "flush") {
      attempt = 0;
      flush();
    } else if (effect === "stop") {
      socket.close();
    }
  };
  socket.onerror = () => undefined;
  socket.onclose = () => {
    if (ws !== socket) return; // replaced by a manual reconnect
    ws = null;
    clearInterval(keepaliveTimer);
    if (shouldReconnect(snap)) {
      setSnap({ state: "offline", error: snap.error ?? "Connection to the desktop app closed." });
      scheduleReconnect();
    }
  };

  startKeepalive();
  getToken()
    .then((token) =>
      sendJson({
        type: "hello",
        protocolVersion: PROTOCOL_VERSION,
        token,
        extVersion: chrome.runtime.getManifest().version,
      }),
    )
    .catch((err: unknown) => {
      // Without a token we cannot pair: close, and the close handler retries later.
      setSnap({ error: `Could not read the pairing token: ${String(err)}` });
      socket.close();
    });
}

async function connect(): Promise<void> {
  if (ws || connecting) return;
  connecting = true;
  clearTimeout(retryTimer);
  setSnap({ state: "connecting" });
  try {
    for (const port of portOrder(await getLastPort())) {
      const socket = await openSocket(port);
      if (socket) {
        attach(socket, port);
        return;
      }
    }
    setSnap({
      state: "offline",
      port: null,
      error: "Desktop app not running (nothing on ports 48765–48770).",
    });
    scheduleReconnect();
  } catch (err) {
    // e.g. extension storage failed: report it and keep retrying instead of giving up.
    setSnap({ state: "offline", port: null, error: `Connecting failed: ${String(err)}` });
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

function reconnect(): void {
  attempt = 0;
  clearTimeout(retryTimer);
  const old = ws;
  ws = null;
  old?.close();
  snap = { state: "offline", port: null, error: null };
  void connect();
}

// ---------------------------------------------------------------------------
// Tabs

function removeGoneTabs(): void {
  const now = Date.now();
  for (const [tabId, t] of tabs) {
    if (now - t.receivedAtMs > TAB_GONE_MS) {
      tabs.delete(tabId);
      if (snap.state === "paired") {
        sendJson({ type: "bye", protocolVersion: PROTOCOL_VERSION, tabId, reason: "tab-inactive" });
      }
      persistTabs();
    }
  }
}

function state(): WorkerState {
  return { ...snap, tabs: [...tabs.values()].sort((a, b) => b.receivedAtMs - a.receivedAtMs) };
}

// ---------------------------------------------------------------------------
// Listeners (registered synchronously at startup, as MV3 requires)

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !isRuntimeMessage(message)) return false;
  switch (message.kind) {
    case "playback": {
      const tabId = sender.tab?.id;
      if (tabId === undefined || tabId < 0) return false;
      const update: PlaybackUpdate = { ...message.payload, tabId };
      tabs.set(tabId, { tabId, update, metaSource: message.metaSource, receivedAtMs: Date.now() });
      persistTabs();
      if (snap.state === "paired") sendJson(update);
      else if (!ws) void connect();
      return false;
    }
    case "get-state":
      sendResponse(state());
      return false;
    case "reconnect":
      reconnect();
      sendResponse(state());
      return false;
  }
});

setInterval(removeGoneTabs, 5_000);
void restoreTabs().then(() => connect()); // both handle their own errors
