/**
 * Messages inside the extension:
 *   MAIN world --window.postMessage--> ISOLATED world --chrome.runtime--> service worker
 * The page is untrusted (any script on youtube.com can post messages), so every hop
 * validates the shape again.
 */
import { isPlaybackUpdate, type PlaybackUpdate } from "@lyriclens/core";

/** postMessage channel between the MAIN-world and ISOLATED-world content scripts. */
export const RELAY_CHANNEL = "lyriclens:playback:v1";

/** Where the song metadata came from (shown in the popup). */
export type MetaSource = "media-session" | "description" | "video-details" | "page";
const META_SOURCES: readonly MetaSource[] = [
  "media-session",
  "description",
  "video-details",
  "page",
];

/** A playback update as the page knows it: the worker adds `tabId`. */
export type PagePlayback = Omit<PlaybackUpdate, "tabId">;

export interface RelayEnvelope {
  channel: typeof RELAY_CHANNEL;
  payload: PagePlayback;
  metaSource: MetaSource;
}

export const LIMITS = { videoId: 64, url: 2048, text: 512 } as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function withinLimits(p: PagePlayback): boolean {
  const meta = p.cleanMeta;
  return (
    p.videoId.length > 0 &&
    p.videoId.length <= LIMITS.videoId &&
    p.url.length <= LIMITS.url &&
    p.title.length <= LIMITS.text &&
    p.channel.length <= LIMITS.text &&
    (!meta ||
      (meta.title.length <= LIMITS.text &&
        meta.artist.length <= LIMITS.text &&
        (meta.album ?? "").length <= LIMITS.text)) &&
    p.durationSec >= 0 &&
    p.positionSec >= 0 &&
    p.playbackRate > 0 &&
    p.playbackRate <= 16
  );
}

/** A complete, sane playback payload without `tabId`. */
export function isPagePlayback(v: unknown): v is PagePlayback {
  if (!isObject(v) || "tabId" in v) return false;
  return isPlaybackUpdate({ ...v, tabId: 0 }) && withinLimits(v as unknown as PagePlayback);
}

export function isMetaSource(v: unknown): v is MetaSource {
  return typeof v === "string" && (META_SOURCES as readonly string[]).includes(v);
}

export function isRelayEnvelope(v: unknown): v is RelayEnvelope {
  return (
    isObject(v) &&
    v["channel"] === RELAY_CHANNEL &&
    isMetaSource(v["metaSource"]) &&
    isPagePlayback(v["payload"])
  );
}

// ---------------------------------------------------------------------------
// chrome.runtime messages

export type ConnectionState = "offline" | "connecting" | "pending" | "paired" | "rejected";

export interface TabInfo {
  tabId: number;
  update: PlaybackUpdate;
  metaSource: MetaSource;
  receivedAtMs: number;
}

export interface WorkerState {
  state: ConnectionState;
  port: number | null;
  error: string | null;
  tabs: TabInfo[];
}

export type RuntimeMessage =
  | { kind: "playback"; payload: PagePlayback; metaSource: MetaSource }
  | { kind: "get-state" }
  | { kind: "reconnect" };

export function isRuntimeMessage(v: unknown): v is RuntimeMessage {
  if (!isObject(v)) return false;
  switch (v["kind"]) {
    case "playback":
      return isPagePlayback(v["payload"]) && isMetaSource(v["metaSource"]);
    case "get-state":
    case "reconnect":
      return true;
    default:
      return false;
  }
}
