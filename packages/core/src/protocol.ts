/**
 * Messages exchanged between the browser extension and the desktop app over the local
 * WebSocket (see docs/protocol.md; keep both in sync). The Rust server mirrors these types
 * in apps/desktop/src-tauri/src/extension_server/protocol.rs.
 */

export const PROTOCOL_VERSION = 1;

/** The server binds the first free port of this range on 127.0.0.1. */
export const EXTENSION_PORTS = [48765, 48766, 48767, 48768, 48769, 48770] as const;
/** Frames larger than this (UTF-8 bytes) are rejected. */
export const MAX_FRAME_BYTES = 16 * 1024;
/** Clients send playback updates at this rate while playing / paused. */
export const PLAYBACK_HZ_PLAYING = 4;
export const PLAYBACK_HZ_PAUSED = 1;
/** A client without frames for this long is marked stale. */
export const STALE_AFTER_MS = 3_000;
/** An unpaired connection is closed after this long. */
export const PAIRING_TIMEOUT_MS = 30_000;

/** Track metadata the page already exposes cleanly (e.g. YouTube Music's player bar). */
export interface CleanMeta {
  title: string;
  artist: string;
  album?: string;
}

/** Sent by the extension on play/pause/seek/track change and periodically while playing. */
export interface PlaybackUpdate {
  type: "playback";
  protocolVersion: typeof PROTOCOL_VERSION;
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

/** First message on every connection. */
export interface Hello {
  type: "hello";
  protocolVersion: typeof PROTOCOL_VERSION;
  /**
   * 32 random bytes as 64 lowercase hex characters, generated once by the extension and
   * kept in its storage. The desktop stores its SHA-256 after the user approves pairing.
   */
  token: string;
  extVersion: string;
}

/** Sent when the extension stops reporting (tab closed, navigation away, extension unload). */
export interface Bye {
  type: "bye";
  protocolVersion: typeof PROTOCOL_VERSION;
  tabId?: number;
  reason?: string;
}

/** Keepalive, every 20 s while connected (browsers cannot send WebSocket ping frames). */
export interface Ping {
  type: "ping";
  protocolVersion: typeof PROTOCOL_VERSION;
}

export type ExtensionMessage = PlaybackUpdate | Hello | Bye | Ping;

/** Keepalive interval used by the extension. */
export const KEEPALIVE_INTERVAL_MS = 20_000;

// ---------------------------------------------------------------------------
// Desktop → extension

export type ErrorCode =
  "too-large" | "invalid-json" | "invalid-message" | "unsupported-version" | "not-authenticated";

export type RejectReason = "bad-token" | "denied" | "timeout" | "hello-required";

/** Reply to Hello: `paired` = ready for playback updates, `pending` = waiting for the user. */
export interface Welcome {
  type: "welcome";
  protocolVersion: typeof PROTOCOL_VERSION;
  status: "paired" | "pending";
}

/** The user approved pairing; playback updates are accepted from now on. */
export interface Paired {
  type: "paired";
  protocolVersion: typeof PROTOCOL_VERSION;
}

/** The connection is refused and will be closed. */
export interface Rejected {
  type: "rejected";
  protocolVersion: typeof PROTOCOL_VERSION;
  reason: RejectReason;
}

/** A frame was ignored; the connection stays open. */
export interface ProtocolError {
  type: "error";
  protocolVersion: typeof PROTOCOL_VERSION;
  code: ErrorCode;
  message: string;
}

/** Reply to `ping`. */
export interface Pong {
  type: "pong";
  protocolVersion: typeof PROTOCOL_VERSION;
}

export type DesktopMessage = Welcome | Paired | Rejected | ProtocolError | Pong;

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
const isCurrentVersion = (v: Json) => v["protocolVersion"] === PROTOCOL_VERSION;

function isCleanMeta(v: unknown): v is CleanMeta {
  return (
    isObject(v) &&
    isString(v["title"]) &&
    isString(v["artist"]) &&
    (v["album"] === undefined || isString(v["album"]))
  );
}

/** 64 lowercase hex characters (32 bytes). */
export function isValidToken(token: string): boolean {
  return /^[0-9a-f]{64}$/.test(token);
}

export function isPlaybackUpdate(v: unknown): v is PlaybackUpdate {
  return (
    isObject(v) &&
    v["type"] === "playback" &&
    isCurrentVersion(v) &&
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
  return (
    isObject(v) &&
    v["type"] === "hello" &&
    isCurrentVersion(v) &&
    isString(v["token"]) &&
    isValidToken(v["token"]) &&
    isString(v["extVersion"])
  );
}

export function isBye(v: unknown): v is Bye {
  return (
    isObject(v) &&
    v["type"] === "bye" &&
    isCurrentVersion(v) &&
    (v["tabId"] === undefined || isNumber(v["tabId"])) &&
    (v["reason"] === undefined || isString(v["reason"]))
  );
}

export function isPing(v: unknown): v is Ping {
  return isObject(v) && v["type"] === "ping" && isCurrentVersion(v);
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
  if (isPlaybackUpdate(value) || isHello(value) || isBye(value) || isPing(value)) return value;
  return null;
}

/** Parses a frame from the desktop app (for the extension side). */
export function parseDesktopMessage(input: string): DesktopMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(input) as unknown;
  } catch {
    return null;
  }
  if (!isObject(v) || !isCurrentVersion(v)) return null;
  switch (v["type"]) {
    case "welcome":
      return v["status"] === "paired" || v["status"] === "pending"
        ? (v as unknown as Welcome)
        : null;
    case "paired":
      return v as unknown as Paired;
    case "pong":
      return v as unknown as Pong;
    case "rejected":
      return isString(v["reason"]) ? (v as unknown as Rejected) : null;
    case "error":
      return isString(v["code"]) && isString(v["message"]) ? (v as unknown as ProtocolError) : null;
    default:
      return null;
  }
}
