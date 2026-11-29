/** Popup: connection status, detected songs, Reconnect. Polls the worker once a second. */
import type { MetaSource, RuntimeMessage, TabInfo, WorkerState } from "../shared/messages";

const STATUS: Record<WorkerState["state"], string> = {
  paired: "Connected",
  pending: "Waiting for approval in the LyricLens app",
  connecting: "Connecting…",
  offline: "Desktop app not running",
  rejected: "Not paired",
};

const SOURCE: Record<MetaSource, string> = {
  "media-session": "YouTube Music",
  description: "video description (Music section)",
  "video-details": "video title / channel",
  page: "page title",
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} missing`);
  return node as T;
}

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function renderTab(t: TabInfo): HTMLElement {
  const u = t.update;
  const box = document.createElement("div");
  box.className = "tab";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = u.cleanMeta?.title ?? u.title;
  const artist = document.createElement("div");
  artist.textContent = u.cleanMeta ? u.cleanMeta.artist : u.channel;
  const meta = document.createElement("div");
  meta.className = "muted";
  const state = u.isAd ? "ad" : u.paused ? "paused" : "playing";
  meta.textContent = `${clock(u.positionSec)} / ${clock(u.durationSec)} · ${state} · from ${SOURCE[t.metaSource]}`;
  box.append(title, artist, meta);
  return box;
}

function render(s: WorkerState): void {
  const status = el("status");
  status.className = `status ${s.state}`;
  el("status-text").textContent = STATUS[s.state];
  el("status-detail").textContent =
    s.error ?? (s.state === "pending" ? "Click Allow in the LyricLens main window." : "");
  el("port").textContent = s.port ? `127.0.0.1:${s.port}` : "";
  const tabs = el("tabs");
  tabs.replaceChildren(...s.tabs.map(renderTab));
  if (s.tabs.length === 0) {
    const none = document.createElement("p");
    none.className = "muted";
    none.textContent =
      "No YouTube video detected. Play something on youtube.com or music.youtube.com.";
    tabs.append(none);
  }
}

async function ask(message: RuntimeMessage): Promise<void> {
  try {
    const state = (await chrome.runtime.sendMessage(message)) as WorkerState | undefined;
    if (state) render(state);
  } catch {
    el("status-text").textContent = "Extension is starting…";
  }
}

el<HTMLButtonElement>("reconnect").addEventListener("click", () => void ask({ kind: "reconnect" }));
void ask({ kind: "get-state" });
setInterval(() => void ask({ kind: "get-state" }), 1_000);
