/**
 * Overlay settings and content types shared by the main window and the overlay.
 * `OverlaySettings` mirrors `OverlaySettings` in apps/desktop/src-tauri/src/overlay.rs.
 */
import type { LrcLine } from "./lrc.js";
import { dominantScript, romanizeText, type Script } from "./romanize.js";

export type OverlayMode = "locked" | "edit";

/** Where the overlay sits on its monitor ("custom" = where the user dragged it). */
export type PositionPreset = "bottom-center" | "top-center" | "custom";

export interface OverlaySettings {
  /** locked = click-through; edit = movable/resizable. */
  mode: OverlayMode;
  /** Positive = lyrics later. */
  offsetMs: number;
  /** 0..2 */
  linesBefore: number;
  /** 0..2 */
  linesAfter: number;
  fontSizePx: number;
  fontFamily: string;
  textColor: string;
  highlightColor: string;
  /** 0 = fully transparent (text outline keeps it readable), 1 = opaque. */
  backgroundOpacity: number;
  /**
   * Show lyrics in English letters: prefer romanized LRCLIB uploads and transliterate
   * Hindi (Devanagari) on screen. Urdu script is shown as written (not reliably
   * convertible by rules).
   */
  romanize: boolean;
  /** Soft drop shadow behind the text (in addition to the outline). */
  textShadow: boolean;
  positionPreset: PositionPreset;
  /** Monitor name (e.g. "\\.\DISPLAY2"); null = primary. Kept while it is unplugged. */
  monitor: string | null;
}

export const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  mode: "locked",
  offsetMs: 0,
  linesBefore: 1,
  linesAfter: 1,
  fontSizePx: 34,
  fontFamily: '"Segoe UI", system-ui, sans-serif',
  textColor: "#ffffff",
  highlightColor: "#ffd54a",
  backgroundOpacity: 0.35,
  romanize: true,
  textShadow: true,
  positionPreset: "bottom-center",
  monitor: null,
};

export const OFFSET_STEP_MS = 250;
export const OFFSET_COARSE_STEP_MS = 5_000;
/** Mirrors OFFSET_LIMIT_MS in src-tauri/src/overlay.rs. */
export const OFFSET_LIMIT_MS = 300_000;

/** What the overlay should display. */
export type OverlayLyrics =
  | { kind: "idle" }
  /** An ad is playing in the browser: lyrics are hidden. */
  | { kind: "ad" }
  | { kind: "searching"; query: string }
  | { kind: "not-found"; query: string }
  | { kind: "error"; message: string }
  | { kind: "instrumental" }
  | { kind: "synced"; lines: LrcLine[] }
  | { kind: "plain"; text: string; durationMs: number | null };

/** "Offset +0.50 s", "Offset -1.25 s", "Offset 0.00 s". */
export function formatOffset(offsetMs: number): string {
  const sec = (Math.abs(offsetMs) / 1000).toFixed(2);
  const sign = offsetMs > 0 ? "+" : offsetMs < 0 ? "-" : "";
  return `Offset ${sign}${sec} s`;
}

/** Script the lyric text is written in ("none" for states without text). */
export function lyricsScript(lyrics: OverlayLyrics): Script {
  switch (lyrics.kind) {
    case "synced":
      return dominantScript(lyrics.lines.map((l) => l.text).join(" "));
    case "plain":
      return dominantScript(lyrics.text);
    default:
      return "none";
  }
}

/** The same lyrics with every line in English letters (timings unchanged). */
export function romanizeLyrics(lyrics: OverlayLyrics): OverlayLyrics {
  switch (lyrics.kind) {
    case "synced":
      return {
        kind: "synced",
        lines: lyrics.lines.map((l) => ({ timeMs: l.timeMs, text: romanizeText(l.text) })),
      };
    case "plain":
      return { ...lyrics, text: romanizeText(lyrics.text) };
    default:
      return lyrics;
  }
}
