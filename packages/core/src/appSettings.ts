/**
 * App settings and hotkey helpers shared by the main window and Rust.
 * `AppSettings` mirrors `AppSettings` in apps/desktop/src-tauri/src/app_settings.rs;
 * `HotkeyInfo` mirrors `HotkeyInfo` in hotkeys.rs.
 */

export interface AppSettings {
  /** Start hidden in the tray (the first run always shows the window). */
  startMinimized: boolean;
  /** Use playback updates from the browser extension. */
  extensionEnabled: boolean;
  /** Use the Windows media session (Spotify, other players). */
  mediaSessionEnabled: boolean;
  /** Media sessions to ignore: case-insensitive substrings of the app id. */
  ignoredApps: string[];
  /** Hotkey overrides: action id → accelerator ("" = unbound). Changed via set_hotkey. */
  hotkeys: Record<string, string>;
  /** The first-run screen was dismissed. */
  firstRunDone: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  startMinimized: false,
  extensionEnabled: true,
  mediaSessionEnabled: true,
  ignoredApps: ["Teams", "Zoom"],
  hotkeys: {},
  firstRunDone: false,
};

export interface HotkeyInfo {
  action: string;
  label: string;
  /** "" = unbound. */
  accelerator: string;
  defaultAccelerator: string;
  registered: boolean;
  error: string | null;
}

/** The parts of a KeyboardEvent the hotkey recorder needs. */
export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);

const FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/;

/** Key codes the global-shortcut parser understands. */
const SUPPORTED_CODE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Arrow(Up|Down|Left|Right)|Numpad[0-9]|Space|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide|NumpadDecimal|NumpadEnter|PrintScreen|ScrollLock|Pause|MediaPlayPause|MediaStop|MediaTrackNext|MediaTrackPrevious|AudioVolumeUp|AudioVolumeDown|AudioVolumeMute)$/;

export type RecordResult =
  | { kind: "pending" }
  | { kind: "cancel" }
  | { kind: "invalid"; reason: string }
  | { kind: "ok"; accelerator: string };

/**
 * Turns a keydown into an accelerator like "Ctrl+Alt+KeyL" (KeyboardEvent.code key
 * names). A lone modifier is "pending"; Escape without modifiers cancels. A shortcut
 * needs Ctrl, Alt, Shift or Win unless the key is F1–F24.
 */
export function acceleratorFromKey(e: KeyLike): RecordResult {
  if (MODIFIER_CODES.has(e.code)) return { kind: "pending" };
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  if (e.code === "Escape" && mods.length === 0) return { kind: "cancel" };
  if (!SUPPORTED_CODE.test(e.code)) {
    return { kind: "invalid", reason: `${e.code || "That key"} can't be used in a shortcut` };
  }
  if (mods.length === 0 && !FUNCTION_KEY.test(e.code)) {
    return { kind: "invalid", reason: "Add Ctrl, Alt, Shift or Win (only F1–F24 work alone)" };
  }
  if (mods.length === 1 && mods[0] === "Shift" && !FUNCTION_KEY.test(e.code)) {
    return { kind: "invalid", reason: "Shift alone would block typing; add Ctrl or Alt" };
  }
  return { kind: "ok", accelerator: [...mods, e.code].join("+") };
}

const KEY_LABEL: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Super: "Win",
  Control: "Ctrl",
  Space: "Space",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** "Ctrl+Alt+KeyL" → "Ctrl+Alt+L", "Ctrl+Alt+ArrowUp" → "Ctrl+Alt+↑"; "" → "—". */
export function formatAccelerator(accelerator: string): string {
  if (accelerator.trim() === "") return "—";
  return accelerator
    .split("+")
    .map((part) => {
      const p = part.trim();
      const key = /^Key([A-Z])$/.exec(p)?.[1] ?? /^Digit([0-9])$/.exec(p)?.[1];
      if (key) return key;
      const numpad = /^Numpad([0-9])$/.exec(p)?.[1];
      if (numpad) return `Num ${numpad}`;
      return KEY_LABEL[p] ?? p;
    })
    .join("+");
}

/**
 * Normalizes an ignore-list text box (one app per line or comma separated): trimmed,
 * no empty entries, case-insensitive duplicates removed.
 */
export function parseIgnoreList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const entry = raw.trim();
    const key = entry.toLowerCase();
    if (entry === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}
