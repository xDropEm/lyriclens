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
import type { AbortSignalLike, LrclibClient } from "./lrclib.js";
import {
  contextOverlap,
  durationScore,
  tokenSetRatio,
  hasPlain,
  hasSynced,
  pickBestScored,
  scoreCandidate,
  type LrclibTrack,
  type MatchQuery,
} from "./match.js";
import { cleanTitle } from "./normalize.js";
import { isMostlyLatin } from "./romanize.js";
import type { CleanMeta } from "./protocol.js";

export type LookupStrategy =
  | "clean-meta"
  | "get"
  | "search"
  | "search-title"
  | "plain-fallback"
  /** An English-letter (romanized) upload of the same song, preferred over the match. */
  | "latin-alt";

export interface FindLyricsInput {
  rawTitle: string;
  channel?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  cleanMeta?: CleanMeta;
  /**
   * The title/artist are already clean (e.g. Spotify, YouTube Music metadata from a
   * non-browser app): skip cleanTitle() and use `rawTitle` + `artist` as they are.
   */
  titleIsClean?: boolean;
}

export interface FindLyricsResult {
  result: LrclibTrack | null;
  strategyUsed: LookupStrategy | null;
  /** Match score in 0..1 (see scoreCandidate); 0 when nothing was found. */
  score: number;
}

export interface FindLyricsOptions {
  minScore?: number;
  /**
   * When `aborted` becomes true the lookup stops before its next request and rejects
   * with {@link LookupCancelledError}. A request already in flight is not interrupted,
   * but its result is discarded.
   */
  signal?: AbortSignalLike;
  /**
   * Prefer lyrics written in English (Latin) letters: when the match is in another
   * script (Devanagari, Urdu…), pick a romanized upload of the same song if one scores
   * nearly as well. Costs at most one extra search, only when no search has run yet.
   */
  preferLatin?: boolean;
}

/** Thrown by findLyrics when `options.signal` was aborted. */
export class LookupCancelledError extends Error {
  override readonly name = "LookupCancelledError";
  constructor() {
    super("Lyrics lookup cancelled");
  }
}

/**
 * When the artist is trusted, search results whose artist is less similar than this are
 * rejected, so a different song with the same title and a similar length cannot win.
 */
export const ARTIST_GUARD_MIN_SIMILARITY = 0.5;

/**
 * Without a trusted artist, a title-only candidate whose length is too far off (zero
 * duration score) is only accepted if this many other words from the video title appear
 * in its names. Otherwise one shared word ("Shabnam") would be enough to match a
 * different song.
 */
export const MIN_CONTEXT_OVERLAP = 2;

/** A romanized alternative may score this much lower than the match and still win. */
export const LATIN_ALT_SCORE_TOLERANCE = 0.15;

/** True when the lyric text (timestamps removed) is written in Latin letters. */
export function hasLatinLyrics(track: LrclibTrack): boolean {
  const text = (track.syncedLyrics ?? track.plainLyrics ?? "").replace(/\[[^\]]*\]/g, " ");
  return isMostlyLatin(text);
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
  /** Synced candidates that passed the filters, for the romanized-version preference. */
  const alternatives: { track: LrclibTrack; score: number }[] = [];
  let searched = false;

  const throwIfCancelled = () => {
    if (options.signal?.aborted) throw new LookupCancelledError();
  };

  async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    throwIfCancelled();
    requests++;
    let value: T | undefined;
    try {
      value = await fn();
    } catch (err) {
      errors.push(err);
    }
    throwIfCancelled();
    return value;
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
    accept: (track: LrclibTrack) => boolean = () => true,
  ): Promise<FindLyricsResult | null> {
    searched = true;
    const fetched = await attempt(() => client.search(params));
    if (!fetched) return null;
    const results = fetched.filter(accept);
    for (const track of results) {
      rememberPlain(track, q);
      if (hasSynced(track)) {
        const score = scoreCandidate(q, track);
        if (score >= minScore) alternatives.push({ track, score });
      }
    }
    const best = pickBestScored(q, results.filter(hasSynced), minScore);
    return best ? { result: best.candidate, strategyUsed: strategy, score: best.score } : null;
  }

  // Title / artist used by steps (b)–(d): cleaned for browser titles, as-is otherwise.
  const explicitArtist = input.artist?.trim();
  const hasExplicitArtist = explicitArtist !== undefined && explicitArtist !== "";
  let title: string;
  let artist: string | undefined;
  /** True when the artist is known rather than guessed from a messy title. */
  let artistTrusted: boolean;
  if (input.titleIsClean) {
    title = input.rawTitle.trim();
    artist = hasExplicitArtist ? explicitArtist : undefined;
    artistTrusted = artist !== undefined;
  } else {
    const cleaned = cleanTitle(input.rawTitle, input.channel);
    title = cleaned.title;
    artist = hasExplicitArtist ? explicitArtist : cleaned.artist;
    artistTrusted = hasExplicitArtist || (artist !== undefined && cleaned.confidence !== "low");
  }
  const trustedArtist = artistTrusted ? artist : undefined;
  const artistMatches = (track: LrclibTrack) =>
    trustedArtist === undefined ||
    tokenSetRatio(trustedArtist, track.artistName) >= ARTIST_GUARD_MIN_SIMILARITY;

  // Without a trusted artist, a title-only candidate with a big duration mismatch needs
  // corroboration from the rest of the video title (see MIN_CONTEXT_OVERLAP).
  const context = `${input.rawTitle} ${input.channel ?? ""}`;
  const plausibleByTitle = (track: LrclibTrack) => {
    if (!artistMatches(track)) return false;
    if (trustedArtist !== undefined) return true;
    if (durationSec === undefined || !(track.duration > 0)) return true;
    if (durationScore(durationSec, track.duration) > 0) return true;
    return contextOverlap(context, title, track) >= MIN_CONTEXT_OVERLAP;
  };

  /**
   * With `preferLatin`, swaps a match written in another script for a romanized upload of
   * the same song that scores nearly as well.
   */
  async function preferRomanized(found: FindLyricsResult): Promise<FindLyricsResult> {
    const match = found.result;
    if (!options.preferLatin || !match || !hasSynced(match) || hasLatinLyrics(match)) {
      return found;
    }
    if (!searched) {
      // The match came from /api/get: one search to see the other uploads.
      if (artist !== undefined) {
        await trySearch(
          "search",
          { trackName: title, artistName: artist },
          query(title, artist, durationSec),
          artistMatches,
        );
      } else {
        await trySearch(
          "search-title",
          { q: title },
          query(title, undefined, durationSec),
          plausibleByTitle,
        );
      }
    }
    const floor = Math.max(minScore, found.score - LATIN_ALT_SCORE_TOLERANCE);
    let best: { track: LrclibTrack; score: number } | null = null;
    for (const alt of alternatives) {
      if (alt.track.id === match.id || !hasLatinLyrics(alt.track) || alt.score < floor) continue;
      if (!best || alt.score > best.score) best = alt;
    }
    return best ? { result: best.track, strategyUsed: "latin-alt", score: best.score } : found;
  }

  // (a) page-provided clean metadata
  const meta = input.cleanMeta;
  if (meta && meta.title.trim() !== "" && meta.artist.trim() !== "") {
    const found = await tryGet("clean-meta", meta.title, meta.artist, meta.album ?? input.album);
    if (found) return preferRomanized(found);
  }

  // (b) /api/get with title + artist
  if (artist !== undefined) {
    const found = await tryGet("get", title, artist, undefined);
    if (found) return preferRomanized(found);

    // (c) search by track + artist
    const bySearch = await trySearch(
      "search",
      { trackName: title, artistName: artist },
      query(title, artist, durationSec),
      artistMatches,
    );
    if (bySearch) return preferRomanized(bySearch);
  }

  // (d) search by title only, scored on title + duration. A guessed artist may be wrong,
  // so it is ignored; a trusted artist still has to match (see ARTIST_GUARD_MIN_SIMILARITY).
  const byTitle = await trySearch(
    "search-title",
    { q: title },
    query(title, undefined, durationSec),
    plausibleByTitle,
  );
  if (byTitle) return preferRomanized(byTitle);

  // (e) plain lyrics fallback
  const plain = fallback.plain;
  if (plain) return { result: plain.track, strategyUsed: "plain-fallback", score: plain.score };

  if (requests > 0 && errors.length === requests) throw errors[0];
  return { ...NOT_FOUND };
}
