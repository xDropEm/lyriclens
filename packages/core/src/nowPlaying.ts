/**
 * The desktop's `now-playing` event payload (mirrors `NowPlaying` in
 * apps/desktop/src-tauri/src/media_source/mod.rs; keep both in sync).
 */
export type PlaybackStatus = "playing" | "paused" | "stopped" | "unknown";

export interface NowPlaying {
  /** App User Model ID of the source, e.g. "Chrome", "MSEdge", "Spotify.exe". */
  sourceAppId: string;
  title: string;
  artist: string;
  albumTitle: string;
  albumArtist: string;
  durationMs: number | null;
  positionMs: number | null;
  /** Unix ms at which `positionMs` was sampled by the source. */
  positionUpdatedAtMs: number | null;
  playbackStatus: PlaybackStatus;
  playbackRate: number | null;
}

/**
 * Estimates the current position by counting forward from the last reported position:
 * `positionMs + (nowMs - positionUpdatedAtMs) * playbackRate` while playing, clamped to
 * `[0, durationMs]`. When not playing (or the timestamp is missing) returns `positionMs`.
 */
export function estimatePositionMs(np: NowPlaying, nowMs: number): number | null {
  if (np.positionMs === null) return null;
  let pos = np.positionMs;
  if (np.playbackStatus === "playing" && np.positionUpdatedAtMs !== null) {
    const elapsed = Math.max(0, nowMs - np.positionUpdatedAtMs);
    pos += elapsed * (np.playbackRate ?? 1);
  }
  pos = Math.max(0, pos);
  return np.durationMs !== null && np.durationMs > 0 ? Math.min(pos, np.durationMs) : pos;
}
