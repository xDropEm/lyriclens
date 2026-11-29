/**
 * Cache-aware lyrics lookup for one track:
 *   manual match → lyrics cache → recent "not found" → network (findLyrics).
 * Storage is injected (`LyricsCache`), so this is pure and testable; the desktop app
 * implements it on SQLite.
 */
import { parseLrc } from "./lrc.js";
import type { AbortSignalLike, LrclibClient } from "./lrclib.js";
import type { LrclibTrack } from "./match.js";
import type { OverlayLyrics } from "./overlay.js";
import { findLyrics, LookupCancelledError } from "./resolve.js";
import type { TrackInfo } from "./track.js";

/** Retry a "not found" result after this long. */
export const NOT_FOUND_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

export interface CachedLyrics {
  lrclibId: number;
  trackName: string;
  artistName: string;
  durationSec: number;
  synced: string | null;
  plain: string | null;
  /** LookupStrategy, or "manual" for a user correction. */
  strategy: string;
  score: number;
  /** Unix ms. */
  fetchedAt: number;
}

export interface LyricsCache {
  getManualMatch(key: string): Promise<number | null>;
  getLyrics(key: string): Promise<CachedLyrics | null>;
  putLyrics(key: string, entry: CachedLyrics): Promise<void>;
  /** Unix ms of the last "not found", or null. */
  getNotFound(key: string): Promise<number | null>;
  putNotFound(key: string, query: unknown, checkedAt: number): Promise<void>;
  /** The user chose "No lyrics for this one": never look this key up. Optional. */
  isSuppressed?(key: string): Promise<boolean>;
}

export type LookupSource = "manual" | "cache" | "network";

export type LookupOutcome =
  | { status: "found"; entry: CachedLyrics; source: LookupSource }
  | { status: "not-found"; source: "cache" | "network" }
  | { status: "suppressed" };

export interface LookupDeps {
  cache: LyricsCache;
  client: LrclibClient;
  now: () => number;
  signal?: AbortSignalLike;
  minScore?: number;
  /** Prefer romanized (English-letter) LRCLIB uploads; see FindLyricsOptions.preferLatin. */
  preferLatin?: boolean;
  /** Called for non-fatal problems (e.g. a cache read failed). */
  warn?: (message: string) => void;
}

export function entryFromTrack(
  track: LrclibTrack,
  strategy: string,
  score: number,
  fetchedAt: number,
): CachedLyrics {
  return {
    lrclibId: track.id,
    trackName: track.trackName,
    artistName: track.artistName,
    durationSec: track.duration,
    synced: track.syncedLyrics,
    plain: track.plainLyrics,
    strategy,
    score,
    fetchedAt,
  };
}

/** What the overlay should show for a cached record. */
export function toOverlayLyrics(entry: CachedLyrics, durationSec: number | null): OverlayLyrics {
  if (entry.synced && entry.synced.trim() !== "") {
    const lines = parseLrc(entry.synced).lines;
    if (lines.length > 0) return { kind: "synced", lines };
  }
  if (entry.plain && entry.plain.trim() !== "") {
    const seconds = durationSec ?? (entry.durationSec > 0 ? entry.durationSec : null);
    return {
      kind: "plain",
      text: entry.plain,
      durationMs: seconds === null ? null : seconds * 1000,
    };
  }
  return { kind: "instrumental" };
}

export async function lookupTrack(track: TrackInfo, deps: LookupDeps): Promise<LookupOutcome> {
  const { cache, client, now, signal } = deps;
  const warn = deps.warn ?? (() => undefined);
  const checkCancelled = () => {
    if (signal?.aborted) throw new LookupCancelledError();
  };

  // Cache failures must not block a lookup; treat them as misses.
  async function safe<T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      warn(`lyrics cache ${label} failed: ${err instanceof Error ? err.message : String(err)}`);
      return fallback;
    }
  }

  // 0. the user said there are no lyrics for this one
  const isSuppressed = cache.isSuppressed?.bind(cache);
  if (isSuppressed && (await safe("suppressed read", () => isSuppressed(track.key), false))) {
    return { status: "suppressed" };
  }
  checkCancelled();

  const cached = await safe("read", () => cache.getLyrics(track.key), null);
  const manualId = await safe("manual read", () => cache.getManualMatch(track.key), null);
  checkCancelled();

  // 1. manual match (user correction)
  if (manualId !== null) {
    if (cached && cached.lrclibId === manualId) {
      return { status: "found", entry: cached, source: "cache" };
    }
    const record = await client.getById(manualId);
    checkCancelled();
    if (record) {
      const entry = entryFromTrack(record, "manual", 1, now());
      await safe("write", () => cache.putLyrics(track.key, entry), undefined);
      return { status: "found", entry, source: "manual" };
    }
    warn(`manual match ${manualId} no longer exists on LRCLIB`);
  }

  // 2. lyrics cache
  if (cached) return { status: "found", entry: cached, source: "cache" };

  // 3. recently not found
  const notFoundAt = await safe("not-found read", () => cache.getNotFound(track.key), null);
  if (notFoundAt !== null && now() - notFoundAt < NOT_FOUND_RETRY_MS) {
    return { status: "not-found", source: "cache" };
  }
  checkCancelled();

  // 4. network
  const opts: Parameters<typeof findLyrics>[2] = {};
  if (signal) opts.signal = signal;
  if (deps.minScore !== undefined) opts.minScore = deps.minScore;
  if (deps.preferLatin !== undefined) opts.preferLatin = deps.preferLatin;
  const found = await findLyrics(track.input, client, opts);
  checkCancelled();

  if (found.result && found.strategyUsed) {
    const entry = entryFromTrack(found.result, found.strategyUsed, found.score, now());
    await safe("write", () => cache.putLyrics(track.key, entry), undefined);
    return { status: "found", entry, source: "network" };
  }
  await safe("not-found write", () => cache.putNotFound(track.key, track.input, now()), undefined);
  return { status: "not-found", source: "network" };
}
