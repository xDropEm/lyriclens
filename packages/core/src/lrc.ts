/**
 * LRC (synchronised lyrics) parsing.
 *
 * Supported:
 * - `[mm:ss]`, `[mm:ss.x]`, `[mm:ss.xx]`, `[mm:ss.xxx]` (and `:` as the fraction separator)
 * - several timestamps on one line (`[00:10.00][01:20.00]Chorus`)
 * - `[offset:+/-ms]` (positive offset makes lyrics appear earlier, per the LRC spec)
 * - metadata tags such as `[ar:]`, `[ti:]`, `[al:]`, `[length:]`, `[by:]`
 * - timestamped lines with no text, kept as empty-text lines (instrumental gaps)
 * - enhanced-LRC word timestamps (`<mm:ss.xx>`), which are stripped from the text
 * - CRLF / CR line endings; junk lines are ignored
 */

export interface LrcLine {
  /** Start time of the line in milliseconds, offset already applied, never negative. */
  timeMs: number;
  /** Line text; empty string for an instrumental gap. */
  text: string;
}

export interface ParsedLrc {
  /** Lines sorted by time (stable for equal times). */
  lines: LrcLine[];
  /** Metadata tags, keys lower-cased (e.g. `ar`, `ti`, `al`, `length`, `offset`). */
  meta: Record<string, string>;
}

const TIMESTAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/y;
const META_TAG = /^\[([A-Za-z#][A-Za-z0-9_#-]*):([^\]]*)\]$/;
const WORD_TIMESTAMP = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function fractionToMs(fraction: string | undefined): number {
  if (!fraction) return 0;
  // ".5" = 500ms, ".45" = 450ms, ".450" = 450ms
  return Math.round(Number(`0.${fraction}`) * 1000);
}

/** Reads all leading timestamps of a line; returns their times and the remaining text. */
function readTimestamps(line: string): { times: number[]; rest: string } {
  const times: number[] = [];
  let pos = 0;
  for (;;) {
    while (pos < line.length && (line[pos] === " " || line[pos] === "\t")) pos++;
    TIMESTAMP.lastIndex = pos;
    const m = TIMESTAMP.exec(line);
    if (!m) break;
    const minutes = Number(m[1]);
    const seconds = Number(m[2]);
    if (seconds >= 60) return { times: [], rest: line };
    times.push(minutes * 60_000 + seconds * 1000 + fractionToMs(m[3]));
    pos = TIMESTAMP.lastIndex;
  }
  return { times, rest: line.slice(pos) };
}

export function parseLrc(text: string): ParsedLrc {
  const meta: Record<string, string> = {};
  const raw: LrcLine[] = [];

  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;

    const { times, rest } = readTimestamps(line);
    if (times.length > 0) {
      const lyric = rest.replace(WORD_TIMESTAMP, "").replace(/\s+/g, " ").trim();
      for (const timeMs of times) raw.push({ timeMs, text: lyric });
      continue;
    }

    const tag = META_TAG.exec(line);
    if (tag?.[1] !== undefined && tag[2] !== undefined) {
      meta[tag[1].toLowerCase()] = tag[2].trim();
    }
    // Anything else is junk and ignored.
  }

  const offsetMs = parseOffset(meta["offset"]);
  const lines = raw
    .map((l) => ({ timeMs: Math.max(0, l.timeMs - offsetMs), text: l.text }))
    .sort((a, b) => a.timeMs - b.timeMs);

  return { lines, meta };
}

function parseOffset(value: string | undefined): number {
  if (value === undefined) return 0;
  const n = Number(value.trim());
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/**
 * Index of the line active at `positionMs` (the last line whose time is <= position),
 * or -1 when the position is before the first line. `lines` must be sorted by time.
 */
export function lineAt(lines: readonly LrcLine[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const line = lines[mid];
    if (line !== undefined && line.timeMs <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
