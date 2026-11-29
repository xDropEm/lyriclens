/** Helpers that turn a playback position into what the overlay shows. */
import { lineAt, type LrcLine } from "./lrc.js";

/**
 * Index of the line to show at `positionMs`, with a user offset applied.
 * Positive `offsetMs` makes lyrics appear later.
 */
export function currentLineIndex(
  lines: readonly LrcLine[],
  positionMs: number,
  offsetMs: number,
): number {
  return lineAt(lines, positionMs - offsetMs);
}

export interface LineSlot {
  /** Index in `lines`, or the virtual index for an empty slot (may be out of range). */
  index: number;
  /** Position relative to the current line: -2..2. */
  slot: number;
  line: LrcLine | null;
}

/**
 * Lines around `index`: `before` lines, the current line, `after` lines.
 * Out-of-range positions become slots with `line: null`. Before the first line
 * (`index` = -1) the current slot is empty and the first line is "next".
 */
export function lineWindow(
  lines: readonly LrcLine[],
  index: number,
  before: number,
  after: number,
): LineSlot[] {
  const slots: LineSlot[] = [];
  // `0 - before` rather than `-before` so a zero context gives slot +0, not -0.
  for (let slot = 0 - before; slot <= after; slot++) {
    const i = index + slot;
    slots.push({ index: i, slot, line: lines[i] ?? null });
  }
  return slots;
}

/** Scroll progress 0..1 for plain (unsynced) lyrics; 0 when duration is unknown. */
export function plainScrollFraction(positionMs: number, durationMs: number | null): number {
  if (durationMs === null || durationMs <= 0 || !Number.isFinite(positionMs)) return 0;
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

/** Font scale for a lyric line so very long lines still fit in two lines. */
export function lineFontScale(text: string): number {
  const n = [...text].length;
  if (n <= 48) return 1;
  if (n <= 64) return 0.92;
  if (n <= 80) return 0.85;
  return 0.75;
}

/**
 * Offset that makes the first sung (non-empty) line start exactly at `positionMs`: the
 * "the singing starts now" action for videos with an intro the LRC does not have.
 * Null when there is no sung line.
 */
export function offsetForFirstLineNow(
  lines: readonly LrcLine[],
  positionMs: number,
): number | null {
  const first = lines.find((l) => l.text.trim() !== "");
  return first ? Math.round(positionMs - first.timeMs) : null;
}

/**
 * Seconds the video is longer than the matched lyrics track (positive) or shorter
 * (negative); null when either duration is unknown.
 */
/** The video must be at least this much longer than the lyrics track to suggest an offset. */
export const OFFSET_HINT_MIN_GAP_SEC = 8;

/**
 * True when the video is more than {@link OFFSET_HINT_MIN_GAP_SEC} longer than the
 * matched lyrics (an intro / outro the LRC does not have): suggest adjusting the offset.
 */
export function shouldSuggestOffset(videoSec: number | null, lyricsSec: number | null): boolean {
  const gap = durationGapSec(videoSec, lyricsSec);
  return gap !== null && gap > OFFSET_HINT_MIN_GAP_SEC;
}

export function durationGapSec(videoSec: number | null, lyricsSec: number | null): number | null {
  if (videoSec === null || lyricsSec === null || videoSec <= 0 || lyricsSec <= 0) return null;
  return Math.round(videoSec - lyricsSec);
}
