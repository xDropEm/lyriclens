import { describe, expect, it } from "vitest";
import type { LrclibClient } from "./lrclib.js";
import {
  NOT_FOUND_RETRY_MS,
  lookupTrack,
  toOverlayLyrics,
  type CachedLyrics,
  type LyricsCache,
} from "./lookup.js";
import type { LrclibTrack } from "./match.js";
import { LookupCancelledError } from "./resolve.js";
import { trackFromNowPlaying, type TrackInfo } from "./track.js";

const NOW = 1_800_000_000_000;

function lrclibTrack(overrides: Partial<LrclibTrack> = {}): LrclibTrack {
  return {
    id: 42,
    trackName: "Shape of You",
    artistName: "Ed Sheeran",
    albumName: "÷",
    duration: 263,
    instrumental: false,
    plainLyrics: "plain",
    syncedLyrics: "[00:01.00]synced",
    ...overrides,
  };
}

function memoryCache() {
  const lyrics = new Map<string, CachedLyrics>();
  const notFound = new Map<string, number>();
  const manual = new Map<string, number>();
  const cache: LyricsCache = {
    getManualMatch: (k) => Promise.resolve(manual.get(k) ?? null),
    getLyrics: (k) => Promise.resolve(lyrics.get(k) ?? null),
    putLyrics: (k, e) => {
      lyrics.set(k, e);
      return Promise.resolve();
    },
    getNotFound: (k) => Promise.resolve(notFound.get(k) ?? null),
    putNotFound: (k, _q, at) => {
      notFound.set(k, at);
      return Promise.resolve();
    },
  };
  return { cache, lyrics, notFound, manual };
}

function client(overrides: Partial<LrclibClient> = {}) {
  const calls: string[] = [];
  const c: LrclibClient = {
    get: (p) => {
      calls.push(`get ${p.trackName}`);
      return Promise.resolve(lrclibTrack());
    },
    search: () => {
      calls.push("search");
      return Promise.resolve([]);
    },
    getById: (id) => {
      calls.push(`getById ${id}`);
      return Promise.resolve(lrclibTrack({ id }));
    },
    ...overrides,
  };
  return { client: c, calls };
}

const track: TrackInfo = (() => {
  const t = trackFromNowPlaying({
    sourceAppId: "Chrome",
    title: "Ed Sheeran - Shape of You (Official Music Video)",
    artist: "Ed Sheeran",
    albumTitle: "",
    albumArtist: "",
    durationMs: 263_000,
    positionMs: 0,
    positionUpdatedAtMs: null,
    playbackStatus: "playing",
    playbackRate: 1,
  });
  if (!t) throw new Error("fixture");
  return t;
})();

const cachedEntry: CachedLyrics = {
  lrclibId: 7,
  trackName: "Shape of You",
  artistName: "Ed Sheeran",
  durationSec: 263,
  synced: "[00:01.00]cached",
  plain: null,
  strategy: "get",
  score: 0.95,
  fetchedAt: NOW - 1000,
};

describe("lookupTrack", () => {
  it("a suppressed key ('No lyrics for this one') is never looked up", async () => {
    const { cache } = memoryCache();
    cache.isSuppressed = (k) => Promise.resolve(k === track.key);
    cache.getLyrics = () => Promise.resolve(cachedEntry);
    const { client: c, calls } = client();
    expect(await lookupTrack(track, { cache, client: c, now: () => NOW })).toEqual({
      status: "suppressed",
    });
    expect(calls).toEqual([]);
  });

  it("a failing suppression read is a miss, not an error", async () => {
    const { cache } = memoryCache();
    cache.isSuppressed = () => Promise.reject(new Error("db locked"));
    const { client: c } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r.status).toBe("found");
  });

  it("fetches from the network on a miss and caches the result", async () => {
    const { cache, lyrics } = memoryCache();
    const { client: c, calls } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r).toMatchObject({
      status: "found",
      source: "network",
      entry: { lrclibId: 42, strategy: "get" },
    });
    expect(calls).toEqual(["get Shape of You"]);
    expect(lyrics.get(track.key)?.fetchedAt).toBe(NOW);
  });

  it("serves a cached record without any request", async () => {
    const { cache, lyrics } = memoryCache();
    lyrics.set(track.key, cachedEntry);
    const { client: c, calls } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r).toEqual({ status: "found", source: "cache", entry: cachedEntry });
    expect(calls).toEqual([]);
  });

  it("prefers a manual match over the cache", async () => {
    const { cache, lyrics, manual } = memoryCache();
    lyrics.set(track.key, cachedEntry);
    manual.set(track.key, 99);
    const { client: c, calls } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r).toMatchObject({
      status: "found",
      source: "manual",
      entry: { lrclibId: 99, strategy: "manual", score: 1 },
    });
    expect(calls).toEqual(["getById 99"]);
    expect(lyrics.get(track.key)?.lrclibId).toBe(99);
  });

  it("uses the cache when it already holds the manual match", async () => {
    const { cache, lyrics, manual } = memoryCache();
    lyrics.set(track.key, { ...cachedEntry, lrclibId: 99, strategy: "manual" });
    manual.set(track.key, 99);
    const { client: c, calls } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r).toMatchObject({ status: "found", source: "cache" });
    expect(calls).toEqual([]);
  });

  it("falls back to the cache/network when the manual id no longer exists", async () => {
    const { cache, manual } = memoryCache();
    manual.set(track.key, 99);
    const warnings: string[] = [];
    const { client: c, calls } = client({ getById: () => Promise.resolve(null) });
    const r = await lookupTrack(track, {
      cache,
      client: c,
      now: () => NOW,
      warn: (m) => warnings.push(m),
    });
    expect(r).toMatchObject({ status: "found", source: "network" });
    expect(calls).toEqual(["get Shape of You"]);
    expect(warnings).toHaveLength(1);
  });

  it("records not-found and skips the network for 7 days", async () => {
    const { cache, notFound } = memoryCache();
    const { client: c, calls } = client({
      get: () => Promise.resolve(null),
      search: () => Promise.resolve([]),
    });
    expect(await lookupTrack(track, { cache, client: c, now: () => NOW })).toEqual({
      status: "not-found",
      source: "network",
    });
    expect(notFound.get(track.key)).toBe(NOW);
    const before = calls.length;

    expect(
      await lookupTrack(track, { cache, client: c, now: () => NOW + NOT_FOUND_RETRY_MS - 1 }),
    ).toEqual({
      status: "not-found",
      source: "cache",
    });
    expect(calls.length).toBe(before);
  });

  it("retries after 7 days", async () => {
    const { cache, notFound } = memoryCache();
    notFound.set(track.key, NOW - NOT_FOUND_RETRY_MS);
    const { client: c, calls } = client();
    const r = await lookupTrack(track, { cache, client: c, now: () => NOW });
    expect(r.status).toBe("found");
    expect(calls).toHaveLength(1);
  });

  it("treats cache failures as misses and keeps going", async () => {
    const broken: LyricsCache = {
      getManualMatch: () => Promise.reject(new Error("db locked")),
      getLyrics: () => Promise.reject(new Error("db locked")),
      putLyrics: () => Promise.reject(new Error("db locked")),
      getNotFound: () => Promise.reject(new Error("db locked")),
      putNotFound: () => Promise.reject(new Error("db locked")),
    };
    const warnings: string[] = [];
    const { client: c } = client();
    const r = await lookupTrack(track, {
      cache: broken,
      client: c,
      now: () => NOW,
      warn: (m) => warnings.push(m),
    });
    expect(r.status).toBe("found");
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("propagates network errors (offline) without writing not-found", async () => {
    const { cache, notFound } = memoryCache();
    const { client: c } = client({
      get: () => Promise.reject(new Error("offline")),
      search: () => Promise.reject(new Error("offline")),
    });
    await expect(lookupTrack(track, { cache, client: c, now: () => NOW })).rejects.toThrow(
      "offline",
    );
    expect(notFound.size).toBe(0);
  });

  it("stops when cancelled", async () => {
    const { cache, lyrics } = memoryCache();
    const signal = { aborted: false };
    const { client: c, calls } = client({
      get: () => {
        signal.aborted = true; // track changed while this request was in flight
        return Promise.resolve(lrclibTrack({ syncedLyrics: null }));
      },
    });
    await expect(
      lookupTrack(track, { cache, client: c, now: () => NOW, signal }),
    ).rejects.toBeInstanceOf(LookupCancelledError);
    expect(calls).toEqual([]);
    expect(lyrics.size).toBe(0);
  });
});

describe("toOverlayLyrics", () => {
  it("prefers synced lyrics", () => {
    const l = toOverlayLyrics(cachedEntry, 263);
    expect(l).toEqual({ kind: "synced", lines: [{ timeMs: 1000, text: "cached" }] });
  });

  it("falls back to plain with the track duration", () => {
    expect(toOverlayLyrics({ ...cachedEntry, synced: null, plain: "a\nb" }, 200)).toEqual({
      kind: "plain",
      text: "a\nb",
      durationMs: 200_000,
    });
    expect(toOverlayLyrics({ ...cachedEntry, synced: null, plain: "a" }, null)).toMatchObject({
      durationMs: 263_000,
    });
  });

  it("uses plain when synced has no parseable lines", () => {
    expect(toOverlayLyrics({ ...cachedEntry, synced: "garbage", plain: "p" }, 1).kind).toBe(
      "plain",
    );
  });

  it("is instrumental without any lyrics", () => {
    expect(toOverlayLyrics({ ...cachedEntry, synced: null, plain: null }, 1)).toEqual({
      kind: "instrumental",
    });
  });
});
