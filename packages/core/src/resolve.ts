/**
 * Full lyrics lookup strategy: turns whatever we know about the playing video into
 * the best LRCLIB record.
 *
 * Order:
 *   a. clean-meta    /api/get with page-provided metadata (YouTube Music), if any
 *   b. get           cleanTitle() + /api/get with title, artist, duration
 *   c. search        /api/search with track_name + artist_name, pickBest
 *   d. search-title  /api/search with q = cleaned title only, pickBest on title + duration
 *   e. plain-fallback best plain-lyrics record seen above, if no synced one passed minScore
 */
import type { LrclibClient } from "./lrclib.js";
import {
  hasPlain,
  hasSynced,
  pickBestScored,
  scoreCandidate,
  type LrclibTrack,
  type MatchQuery,
} from "./match.js";
import { cleanTitle } from "./normalize.js";
import type { CleanMeta } from "./protocol.js";

export type LookupStrategy = "clean-meta" | "get" | "search" | "search-title" | "plain-fallback";

export interface FindLyricsInput {
  rawTitle: string;
  channel?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  cleanMeta?: CleanMeta;
}

export interface FindLyricsResult {
  result: LrclibTrack | null;
  strategyUsed: LookupStrategy | null;
  /** Match score in 0..1 (see scoreCandidate); 0 when nothing was found. */
  score: number;
}

export interface FindLyricsOptions {
  minScore?: number;
}

const NOT_FOUND: FindLyricsResult = { result: null, strategyUsed: null, score: 0 };

function query(
  title: string,
  artist: string | undefined,
  durationSec: number | undefined,
): MatchQuery {
  const q: MatchQuery = { title };
  if (artist !== undefined && artist !== "") q.artist = artist;
  if (durationSec !== undefined) q.durationSec = durationSec;
  return q;
}

/**
 * Looks up lyrics for the playing track. Network/API errors in one step do not stop
 * the later steps; if every request failed, the first error is rethrown so callers can
 * tell "offline" apart from "not found".
 */
export async function findLyrics(
  input: FindLyricsInput,
  client: LrclibClient,
  options: FindLyricsOptions = {},
): Promise<FindLyricsResult> {
  const minScore = options.minScore ?? 0.6;
  const { durationSec } = input;

  let requests = 0;
  const errors: unknown[] = [];
  // Held in an object so TypeScript does not narrow it to `null` across the closures below.
  const fallback: { plain: { track: LrclibTrack; score: number } | null } = { plain: null };
  const triedGets = new Set<string>();

  async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    requests++;
    try {
      return await fn();
    } catch (err) {
      errors.push(err);
      return undefined;
    }
  }

  function rememberPlain(track: LrclibTrack, q: MatchQuery): void {
    if (hasSynced(track) || !hasPlain(track)) return;
    const score = scoreCandidate(q, track);
    if (score >= minScore && (fallback.plain === null || score > fallback.plain.score)) {
      fallback.plain = { track, score };
    }
  }

  /** /api/get; returns a final result for synced or instrumental records. */
  async function tryGet(
    strategy: LookupStrategy,
    trackName: string,
    artistName: string,
    albumName: string | undefined,
  ): Promise<FindLyricsResult | null> {
    const key = JSON.stringify([
      trackName.toLowerCase(),
      artistName.toLowerCase(),
      albumName ?? "",
    ]);
    if (triedGets.has(key)) return null;
    triedGets.add(key);

    const params: Parameters<LrclibClient["get"]>[0] = { trackName, artistName };
    if (albumName !== undefined && albumName !== "") params.albumName = albumName;
    if (durationSec !== undefined) params.durationSec = durationSec;

    const track = await attempt(() => client.get(params));
    if (!track) return null;
    const q = query(trackName, artistName, durationSec);
    if (hasSynced(track) || track.instrumental) {
      return { result: track, strategyUsed: strategy, score: scoreCandidate(q, track) };
    }
    rememberPlain(track, q);
    return null;
  }

  async function trySearch(
    strategy: LookupStrategy,
    params: Parameters<LrclibClient["search"]>[0],
    q: MatchQuery,
  ): Promise<FindLyricsResult | null> {
    const results = await attempt(() => client.search(params));
    if (!results) return null;
    for (const track of results) rememberPlain(track, q);
    const best = pickBestScored(q, results.filter(hasSynced), minScore);
    return best ? { result: best.candidate, strategyUsed: strategy, score: best.score } : null;
  }

  // (a) page-provided clean metadata
  const meta = input.cleanMeta;
  if (meta && meta.title.trim() !== "" && meta.artist.trim() !== "") {
    const found = await tryGet("clean-meta", meta.title, meta.artist, meta.album ?? input.album);
    if (found) return found;
  }

  // (b) cleaned title + artist
  const cleaned = cleanTitle(input.rawTitle, input.channel);
  const title = cleaned.title;
  const explicitArtist = input.artist?.trim();
  const artist =
    explicitArtist !== undefined && explicitArtist !== "" ? explicitArtist : cleaned.artist;

  if (artist !== undefined) {
    const found = await tryGet("get", title, artist, undefined);
    if (found) return found;

    // (c) search by track + artist
    const searched = await trySearch(
      "search",
      { trackName: title, artistName: artist },
      query(title, artist, durationSec),
    );
    if (searched) return searched;
  }

  // (d) search by title only; artist guesses may be wrong, so score on title + duration
  const byTitle = await trySearch(
    "search-title",
    { q: title },
    query(title, undefined, durationSec),
  );
  if (byTitle) return byTitle;

  // (e) plain lyrics fallback
  const plain = fallback.plain;
  if (plain) return { result: plain.track, strategyUsed: "plain-fallback", score: plain.score };

  if (requests > 0 && errors.length === requests) throw errors[0];
  return { ...NOT_FOUND };
}
