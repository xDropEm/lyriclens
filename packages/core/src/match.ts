/** Scoring and selection of LRCLIB search results. */
import { cleanTitle } from "./normalize.js";

/** A track record as returned by the LRCLIB API. */
export interface LrclibTrack {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  /** Track length in seconds. */
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export interface MatchQuery {
  title: string;
  artist?: string;
  durationSec?: number;
}

// ---------------------------------------------------------------------------
// String similarity

/** Lower-case, strip accents and punctuation, collapse whitespace. Keeps non-Latin letters. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/** Normalised edit-distance similarity in 0..1. */
export function ratio(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

/**
 * Token-set ratio (as in fuzzywuzzy): compares the shared tokens against each side's
 * full token set, so word order and extra words on one side ("Kesariya" vs
 * "Kesariya From Brahmastra") do not hurt much. Inputs are normalised first.
 */
export function tokenSetRatio(a: string, b: string): number {
  const ta = new Set(normalizeForMatch(a).split(" ").filter(Boolean));
  const tb = new Set(normalizeForMatch(b).split(" ").filter(Boolean));
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;

  const inter = [...ta].filter((t) => tb.has(t)).sort();
  const onlyA = [...ta].filter((t) => !tb.has(t)).sort();
  const onlyB = [...tb].filter((t) => !ta.has(t)).sort();

  const base = inter.join(" ");
  const withA = [base, ...onlyA].filter(Boolean).join(" ");
  const withB = [base, ...onlyB].filter(Boolean).join(" ");

  const scores = [ratio(withA, withB)];
  if (base !== "") scores.push(ratio(base, withA), ratio(base, withB));
  return Math.max(...scores);
}

/**
 * Title similarity that is not fooled by one shared word. Token-set ratio alone scores
 * "Qissa" vs "Qissa-E-Gham Mein Tera Naam" as 1.0, so it is blended with a whole-string
 * ratio against the candidate's name as given, cleaned (cleanTitle: drops "(From …)",
 * "| Coke Studio …" etc.) and without any brackets. The best of those is used, so
 * legitimate decorations on LRCLIB names do not hurt.
 */
export function titleSimilarity(queryTitle: string, candidateTitle: string): number {
  const q = normalizeForMatch(queryTitle);
  const cleaned = cleanTitle(candidateTitle).title;
  const variants = [candidateTitle, cleaned, cleaned.replace(/[([{].*?[)\]}]/g, " ")];
  const whole = Math.max(...variants.map((v) => ratio(q, normalizeForMatch(v))));
  const set = Math.max(...variants.map((v) => tokenSetRatio(queryTitle, v)));
  return 0.5 * set + 0.5 * whole;
}

/** Candidates whose title similarity is below this are never accepted. */
export const TITLE_SIMILARITY_FLOOR = 0.75;

// ---------------------------------------------------------------------------
// Scoring

/** 1 within 2s, falling linearly to 0 at 15s difference. */
export function durationScore(querySec: number, candidateSec: number): number {
  const diff = Math.abs(querySec - candidateSec);
  if (diff <= 2) return 1;
  if (diff >= 15) return 0;
  return 1 - (diff - 2) / 13;
}

export function hasSynced(c: LrclibTrack): boolean {
  return typeof c.syncedLyrics === "string" && c.syncedLyrics.trim() !== "";
}

export function hasPlain(c: LrclibTrack): boolean {
  return typeof c.plainLyrics === "string" && c.plainLyrics.trim() !== "";
}

/** Multiplier that prefers synced lyrics over plain lyrics over nothing. */
function lyricsFactor(c: LrclibTrack): number {
  if (hasSynced(c)) return 1;
  if (hasPlain(c)) return 0.9;
  if (c.instrumental) return 0.85;
  return 0;
}

/**
 * Scores how well `candidate` matches `query`, in 0..1.
 *
 * Weights: title 0.5, artist 0.3, duration 0.2. Without an artist: title 0.65,
 * duration 0.35. Missing durations drop out and the remaining weights are renormalised.
 * The result is then multiplied by 1 (synced), 0.9 (plain only), 0.85 (instrumental),
 * or 0 (no lyrics at all).
 */
export function scoreCandidate(query: MatchQuery, candidate: LrclibTrack): number {
  const parts: [weight: number, score: number][] = [];
  const hasArtist = query.artist !== undefined && query.artist.trim() !== "";
  const hasDuration =
    query.durationSec !== undefined &&
    Number.isFinite(query.durationSec) &&
    query.durationSec > 0 &&
    Number.isFinite(candidate.duration) &&
    candidate.duration > 0;

  const title = titleSimilarity(query.title, candidate.trackName);
  // A different song that merely contains the title word cannot win on duration alone.
  if (title < TITLE_SIMILARITY_FLOOR) return 0;
  parts.push([hasArtist ? 0.5 : 0.65, title]);
  if (hasArtist) parts.push([0.3, tokenSetRatio(query.artist ?? "", candidate.artistName)]);
  if (hasDuration) {
    parts.push([hasArtist ? 0.2 : 0.35, durationScore(query.durationSec ?? 0, candidate.duration)]);
  }

  const totalWeight = parts.reduce((sum, [w]) => sum + w, 0);
  const weighted = parts.reduce((sum, [w, s]) => sum + w * s, 0) / totalWeight;
  return clamp01(weighted * lyricsFactor(candidate));
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export interface ScoredCandidate {
  candidate: LrclibTrack;
  score: number;
}

/** Highest-scoring candidate with score >= minScore, or null. Ties prefer synced lyrics. */
export function pickBestScored(
  query: MatchQuery,
  candidates: readonly LrclibTrack[],
  minScore = 0.6,
): ScoredCandidate | null {
  let best: ScoredCandidate | null = null;
  for (const candidate of candidates) {
    const score = scoreCandidate(query, candidate);
    if (score < minScore) continue;
    if (
      best === null ||
      score > best.score ||
      (score === best.score && hasSynced(candidate) && !hasSynced(best.candidate))
    ) {
      best = { candidate, score };
    }
  }
  return best;
}

export function pickBest(
  query: MatchQuery,
  candidates: readonly LrclibTrack[],
  minScore = 0.6,
): LrclibTrack | null {
  return pickBestScored(query, candidates, minScore)?.candidate ?? null;
}

// ---------------------------------------------------------------------------
// Corroboration

/** Words too common in video titles / LRCLIB names to count as evidence. */
const CONTEXT_NOISE = new Set([
  "official",
  "video",
  "audio",
  "lyrics",
  "lyric",
  "lyrical",
  "song",
  "songs",
  "full",
  "hd",
  "4k",
  "music",
  "feat",
  "ft",
  "featuring",
  "the",
  "and",
  "of",
  "from",
  "with",
  "version",
  "remix",
  "live",
  "new",
]);

function contextTokens(text: string): Set<string> {
  return new Set(
    normalizeForMatch(text)
      .split(" ")
      .filter((t) => t.length >= 2 && !CONTEXT_NOISE.has(t)),
  );
}

/**
 * How many words, besides the song title's own, the video title / channel (`context`)
 * shares with a candidate's track, artist and album names. Used as evidence that a
 * candidate is the right song when the durations disagree (e.g. a video with a long
 * intro: "Diwanay Dil | Coke Studio Nu.WAV | … Sabaat Batin x Jokhay" vs an LRCLIB entry
 * naming Coke Studio, Sabaat Batin and Jokhay).
 */
export function contextOverlap(context: string, title: string, candidate: LrclibTrack): number {
  const own = contextTokens(title);
  const ours = contextTokens(context);
  const theirs = contextTokens(
    `${candidate.trackName} ${candidate.artistName} ${candidate.albumName}`,
  );
  let shared = 0;
  for (const t of ours) if (!own.has(t) && theirs.has(t)) shared++;
  return shared;
}
