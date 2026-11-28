/**
 * Overlay settings and content types shared by the main window and the overlay.
 * `OverlaySettings` mirrors `OverlaySettings` in apps/desktop/src-tauri/src/overlay.rs.
 */
import type { LrcLine } from "./lrc.js";

export type OverlayMode = "locked" | "edit";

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
};

export const OFFSET_STEP_MS = 250;

/** What the overlay should display. */
export type OverlayLyrics =
  | { kind: "searching"; query: string }
  | { kind: "not-found"; query: string }
  | { kind: "instrumental" }
  | { kind: "synced"; lines: LrcLine[] }
  | { kind: "plain"; text: string; durationMs: number | null };

/** "Offset +0.50 s", "Offset -1.25 s", "Offset 0.00 s". */
export function formatOffset(offsetMs: number): string {
  const sec = (Math.abs(offsetMs) / 1000).toFixed(2);
  const sign = offsetMs > 0 ? "+" : offsetMs < 0 ? "-" : "";
  return `Offset ${sign}${sec} s`;
}
