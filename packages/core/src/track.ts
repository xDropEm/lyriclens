/**
 * Turns a media-session `NowPlaying` into a lookup request and a stable track identity.
 */
import type { PlaybackSnapshot } from "./clock.js";
import { normalizeForMatch } from "./match.js";
import { cleanTitle } from "./normalize.js";
import type { NowPlaying } from "./nowPlaying.js";
import type { PlaybackUpdate } from "./protocol.js";
import type { FindLyricsInput } from "./resolve.js";

/**
 * Substrings of App User Model IDs of browsers. Firefox registers under a hash AUMID
 * (308046B0AF4A39CB); Chromium browsers use their names.
 */
const BROWSER_AUMID_PARTS = [
  "chrome",
  "chromium",
  "msedge",
  "brave",
  "opera",
  "vivaldi",
  "firefox",
  "308046b0af4a39cb",
  "thebrowsercompany", // Arc
  "yandex",
];

/** True when the session comes from a web browser (YouTube etc.), whose titles need cleaning. */
export function isBrowserSource(sourceAppId: string): boolean {
  const id = sourceAppId.toLowerCase();
  return BROWSER_AUMID_PARTS.some((part) => id.includes(part));
}

export type TrackOrigin = "media-session" | "extension";

export interface TrackInfo {
  /**
   * Stable identity, also the key for offsets, manual matches and the cache:
   * media session = source app + cleaned title + artist + rounded duration;
   * extension = "yt:" + videoId.
   */
  key: string;
  /** Where the track came from (default "media-session"). */
  origin?: TrackOrigin;
  sourceAppId: string;
  rawTitle: string;
  rawArtist: string;
  /** Title/artist used for the lookup (cleaned for browsers, as-is otherwise). */
  title: string;
  artist: string | null;
  durationSec: number | null;
  /** True when cleanTitle() was applied (browser sources). */
  titleCleaned: boolean;
  /** Human-readable query, shown for "searching" / "no lyrics found". */
  query: string;
  input: FindLyricsInput;
}

/** Builds the identity string; exported for tests and for cache keys. */
export function buildTrackKey(
  sourceAppId: string,
  title: string,
  artist: string | null,
  durationSec: number | null,
): string {
  const duration = durationSec === null ? "-" : String(Math.round(durationSec));
  return [
    sourceAppId.trim().toLowerCase(),
    normalizeForMatch(title),
    normalizeForMatch(artist ?? ""),
    duration,
  ].join("|");
}

/** Maps the media session to a lookup request; null when nothing identifiable is playing. */
export function trackFromNowPlaying(np: NowPlaying | null): TrackInfo | null {
  if (!np || np.title.trim() === "") return null;

  const durationSec =
    np.durationMs !== null && np.durationMs > 0 ? Math.round(np.durationMs / 1000) : null;
  const browser = isBrowserSource(np.sourceAppId);

  let title: string;
  let artist: string | null;
  let input: FindLyricsInput;

  if (browser) {
    // YouTube: title = video title, artist = channel name (often a label).
    const cleaned = cleanTitle(np.title, np.artist);
    title = cleaned.title;
    artist = cleaned.artist ?? null;
    input = { rawTitle: np.title };
    if (np.artist.trim() !== "") input.channel = np.artist;
  } else {
    // Spotify and other players already provide clean metadata.
    title = np.title.trim();
    artist = np.artist.trim() === "" ? null : np.artist.trim();
    input = { rawTitle: title, titleIsClean: true };
    if (artist !== null) input.artist = artist;
    if (np.albumTitle.trim() !== "") input.album = np.albumTitle.trim();
  }
  if (durationSec !== null) input.durationSec = durationSec;

  return {
    key: buildTrackKey(np.sourceAppId, title, artist, durationSec),
    sourceAppId: np.sourceAppId,
    rawTitle: np.title,
    rawArtist: np.artist,
    title,
    artist,
    durationSec,
    titleCleaned: browser,
    query: artist ? `${title} – ${artist}` : title,
    input,
  };
}

/**
 * Converts a media-session update into a clock snapshot. The source's sample time is
 * used when known (clamped so it is never in the future); otherwise "now".
 */
export function snapshotFromNowPlaying(np: NowPlaying, nowMs: number): PlaybackSnapshot | null {
  if (np.positionMs === null) return null;
  const atMs =
    np.positionUpdatedAtMs !== null && np.positionUpdatedAtMs > 0
      ? Math.min(np.positionUpdatedAtMs, nowMs)
      : nowMs;
  const rate = np.playbackRate !== null && np.playbackRate > 0 ? np.playbackRate : 1;
  return {
    positionMs: Math.max(0, np.positionMs),
    atMs,
    rate,
    paused: np.playbackStatus !== "playing",
  };
}

/** Cache / offset / manual-match key for an extension (YouTube) track. */
export function youtubeTrackKey(videoId: string): string {
  return `yt:${videoId}`;
}

/** "YouTube Music" or "YouTube", from the page URL. */
export function youtubeSiteName(url: string): string {
  try {
    return new URL(url).hostname === "music.youtube.com" ? "YouTube Music" : "YouTube";
  } catch {
    return "YouTube";
  }
}

/**
 * Maps an extension playback update to a lookup request. Uses the page's clean metadata
 * (YouTube Music media session / the description's Music section) when present, else
 * the raw title + channel, which findLyrics cleans. Null for ads: an ad is never a track.
 */
export function trackFromPlayback(update: PlaybackUpdate): TrackInfo | null {
  if (update.isAd || update.videoId === "") return null;
  const durationSec = update.durationSec > 0 ? Math.round(update.durationSec) : null;
  const meta = update.cleanMeta;

  let title: string;
  let artist: string | null;
  const input: FindLyricsInput = { rawTitle: update.title };
  if (meta && meta.title.trim() !== "" && meta.artist.trim() !== "") {
    title = meta.title.trim();
    artist = meta.artist.trim();
    input.cleanMeta = meta;
    if (update.channel.trim() !== "") input.channel = update.channel;
  } else {
    if (update.title.trim() === "") return null;
    const cleaned = cleanTitle(update.title, update.channel);
    title = cleaned.title;
    artist = cleaned.artist ?? null;
    if (update.channel.trim() !== "") input.channel = update.channel;
  }
  if (durationSec !== null) input.durationSec = durationSec;

  return {
    key: youtubeTrackKey(update.videoId),
    origin: "extension",
    sourceAppId: youtubeSiteName(update.url),
    rawTitle: update.title,
    rawArtist: update.channel,
    title,
    artist,
    durationSec,
    titleCleaned: !meta,
    query: artist ? `${title} – ${artist}` : title,
    input,
  };
}

/**
 * Clock snapshot from an extension update: exact position and playback rate. The page
 * samples with the same wall clock as the desktop (same machine); the sample time is
 * clamped so it is never in the future. Ads freeze the clock.
 */
export function snapshotFromPlayback(update: PlaybackUpdate, nowMs: number): PlaybackSnapshot {
  const atMs = update.sentAtMs > 0 ? Math.min(update.sentAtMs, nowMs) : nowMs;
  return {
    positionMs: Math.max(0, update.positionSec * 1000),
    atMs,
    rate: update.playbackRate > 0 ? update.playbackRate : 1,
    paused: update.paused || update.isAd,
  };
}
