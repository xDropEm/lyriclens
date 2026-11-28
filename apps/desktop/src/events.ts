/** Event names shared by the main (control) window, the overlay and Rust. */
export const OverlayEvents = {
  /** main → overlay: PlaybackSnapshot */
  playback: "overlay:playback",
  /** main → overlay: OverlayLyrics */
  lyrics: "overlay:lyrics",
  /** overlay → main: no payload; main replies with current playback + lyrics */
  ready: "overlay:ready",
  /** Rust → all: OverlaySettings */
  settings: "overlay:settings",
  /** Rust → all: boolean */
  visibility: "overlay:visibility",
  /** Rust (Ctrl+Alt+S) → overlay: align the first sung line with the current position */
  syncFirstLine: "overlay:sync-first-line",
} as const;

export const Commands = {
  getOverlaySettings: "get_overlay_settings",
  updateOverlaySettings: "update_overlay_settings",
  setOverlayVisible: "set_overlay_visible",
  getOverlayVisible: "get_overlay_visible",
  resetOverlayPosition: "reset_overlay_position",
} as const;
