/**
 * Messages exchanged between the browser extension and the desktop app.
 * The transport (local WebSocket / native messaging) is implemented later.
 * Documented in docs/protocol.md; keep both in sync.
 */

export const PROTOCOL_VERSION = 1;

/** Track metadata the page already exposes cleanly (e.g. YouTube Music's player bar). */
export interface CleanMeta {
  title: string;
  artist: string;
  album?: string;
}

/** Sent by the extension on play/pause/seek/track change and periodically while playing. */
export interface PlaybackUpdate {
  type: "playback";
  source: "extension";
  /** Browser tab id, so the desktop can tell several playing tabs apart. */
  tabId: number;
  /** YouTube video id (`v=` parameter). */
  videoId: string;
  url: string;
  /** Raw video / track title as shown on the page. */
  title: string;
  /** Channel or artist name as shown on the page. */
  channel: string;
  cleanMeta?: CleanMeta;
  durationSec: number;
  /** Playback position at `sentAtMs`. */
  positionSec: number;
  playbackRate: number;
  paused: boolean;
  /** True while an ad is playing; lyrics should be hidden. */
  isAd: boolean;
  /** Sender wall-clock time (`Date.now()`) when the position was sampled. */
  sentAtMs: number;
}

/** First message on a new connection. */
export interface Hello {
  type: "hello";
  /** Pairing token shown by the desktop app; the connection is rejected if it does not match. */
  token: string;
  extVersion: string;
}

/** Sent when the extension stops reporting (tab closed, navigation away, extension unload). */
export interface Bye {
  type: "bye";
  tabId?: number;
  reason?: string;
}

export type ExtensionMessage = PlaybackUpdate | Hello | Bye;

/**
 * Extrapolates the current playback position from an update, accounting for
 * time in transit and playback rate. Paused and ad updates are not extrapolated.
 */
export function currentPositionSec(update: PlaybackUpdate, nowMs: number): number {
  if (update.paused || update.isAd) return update.positionSec;
  const elapsedSec = Math.max(0, nowMs - update.sentAtMs) / 1000;
  const pos = update.positionSec + elapsedSec * update.playbackRate;
  return update.durationSec > 0 ? Math.min(pos, update.durationSec) : pos;
}

// ---------------------------------------------------------------------------
// Runtime validation (messages arrive as untrusted JSON)

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function isCleanMeta(v: unknown): v is CleanMeta {
  return (
    isObject(v) &&
    isString(v["title"]) &&
    isString(v["artist"]) &&
    (v["album"] === undefined || isString(v["album"]))
  );
}

export function isPlaybackUpdate(v: unknown): v is PlaybackUpdate {
  return (
    isObject(v) &&
    v["type"] === "playback" &&
    v["source"] === "extension" &&
    isNumber(v["tabId"]) &&
    isString(v["videoId"]) &&
    isString(v["url"]) &&
    isString(v["title"]) &&
    isString(v["channel"]) &&
    (v["cleanMeta"] === undefined || isCleanMeta(v["cleanMeta"])) &&
    isNumber(v["durationSec"]) &&
    isNumber(v["positionSec"]) &&
    isNumber(v["playbackRate"]) &&
    isBool(v["paused"]) &&
    isBool(v["isAd"]) &&
    isNumber(v["sentAtMs"])
  );
}

export function isHello(v: unknown): v is Hello {
  return isObject(v) && v["type"] === "hello" && isString(v["token"]) && isString(v["extVersion"]);
}

export function isBye(v: unknown): v is Bye {
  return (
    isObject(v) &&
    v["type"] === "bye" &&
    (v["tabId"] === undefined || isNumber(v["tabId"])) &&
    (v["reason"] === undefined || isString(v["reason"]))
  );
}

/** Parses a JSON string or value into a typed message, or null if it is not a valid message. */
export function parseExtensionMessage(input: unknown): ExtensionMessage | null {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input) as unknown;
    } catch {
      return null;
    }
  }
  if (isPlaybackUpdate(value) || isHello(value) || isBye(value)) return value;
  return null;
}
