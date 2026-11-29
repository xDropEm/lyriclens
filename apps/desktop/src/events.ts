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

/** Rust (Ctrl+Alt+W) → main: open the "Wrong lyrics?" dialog. */
export const LyricsEvents = {
  wrongLyrics: "lyrics:wrong-lyrics",
  /** Rust → all: boolean, "Pause lyrics" from the tray or hotkey. */
  paused: "lyrics:paused",
} as const;

export const AppEvents = {
  /** Rust → all: AppSettings */
  settings: "app:settings",
  /** Rust (tray) → main: "settings" | "now-playing" */
  navigate: "app:navigate",
} as const;

export const AppCommands = {
  getSettings: "get_app_settings",
  updateSettings: "update_app_settings",
  getPaused: "get_lyrics_paused",
  setPaused: "set_lyrics_paused",
  getHotkeys: "get_hotkeys",
  setHotkey: "set_hotkey",
  resetHotkeys: "reset_hotkeys",
  getAutostart: "get_autostart",
  setAutostart: "set_autostart",
  getLogDir: "get_log_dir",
  openLogsFolder: "open_logs_folder",
  openExtensionGuide: "open_extension_guide",
  getCacheFileInfo: "get_cache_file_info",
  exportCorrections: "export_corrections",
  importCorrections: "import_corrections",
  listMonitors: "list_monitors",
} as const;

/** list_monitors (src-tauri/src/overlay.rs). */
export interface MonitorSummary {
  name: string;
  label: string;
  primary: boolean;
  current: boolean;
  width: number;
  height: number;
}

/** get_cache_file_info (src-tauri/src/system.rs). */
export interface CacheFileInfo {
  path: string;
  bytes: number;
}

export const Commands = {
  getOverlaySettings: "get_overlay_settings",
  updateOverlaySettings: "update_overlay_settings",
  setOverlayVisible: "set_overlay_visible",
  getOverlayVisible: "get_overlay_visible",
  resetOverlayPosition: "reset_overlay_position",
} as const;
