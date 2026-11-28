import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  DEFAULT_OVERLAY_SETTINGS,
  OFFSET_STEP_MS,
  formatOffset,
  type OverlaySettings,
} from "@lyriclens/core";
import { Commands, OverlayEvents } from "../events";

const FONTS = [
  DEFAULT_OVERLAY_SETTINGS.fontFamily,
  '"Segoe UI Variable Display", "Segoe UI", sans-serif',
  "Arial, sans-serif",
  "Georgia, serif",
  '"Cascadia Mono", Consolas, monospace',
  '"Nirmala UI", "Segoe UI", sans-serif',
];

/** Overlay appearance and behaviour. Reflects hotkey changes via the settings event. */
export function OverlaySettingsForm() {
  const [settings, setSettings] = useState<OverlaySettings>(DEFAULT_OVERLAY_SETTINGS);
  const [visible, setVisible] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>) =>
      p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);

    invoke<OverlaySettings>(Commands.getOverlaySettings)
      .then((s) => !disposed && setSettings(s))
      .catch((e: unknown) => setError(String(e)));
    invoke<boolean>(Commands.getOverlayVisible)
      .then((v) => !disposed && setVisible(v))
      .catch(console.error);
    keep(listen<OverlaySettings>(OverlayEvents.settings, (e) => setSettings(e.payload)));
    keep(listen<boolean>(OverlayEvents.visibility, (e) => setVisible(e.payload)));

    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, []);

  const update = (patch: Partial<OverlaySettings>) => {
    setSettings((s) => ({ ...s, ...patch })); // optimistic; the event confirms
    invoke<OverlaySettings>(Commands.updateOverlaySettings, { patch })
      .then((s) => {
        setSettings(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  };

  const toggleVisible = () => {
    invoke<boolean>(Commands.setOverlayVisible, { visible: !visible })
      .then(setVisible)
      .catch((e: unknown) => setError(String(e)));
  };

  const fontOptions = FONTS.includes(settings.fontFamily) ? FONTS : [...FONTS, settings.fontFamily];

  return (
    <section className="panel">
      <h2>Overlay</h2>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button onClick={toggleVisible}>{visible ? "Hide overlay" : "Show overlay"}</button>
        <button onClick={() => update({ mode: settings.mode === "locked" ? "edit" : "locked" })}>
          {settings.mode === "locked" ? "🔒 Locked → Edit" : "✎ Edit → Lock"}
        </button>
        <button
          onClick={() =>
            invoke(Commands.resetOverlayPosition).catch((e: unknown) => setError(String(e)))
          }
        >
          Reset position
        </button>
      </div>
      <div className="row">
        <span className="mono">{formatOffset(settings.offsetMs)}</span>
        <button onClick={() => update({ offsetMs: settings.offsetMs - OFFSET_STEP_MS })}>
          −{OFFSET_STEP_MS} ms
        </button>
        <button onClick={() => update({ offsetMs: settings.offsetMs + OFFSET_STEP_MS })}>
          +{OFFSET_STEP_MS} ms
        </button>
        <button onClick={() => update({ offsetMs: 0 })}>Reset</button>
      </div>
      <div className="grid">
        <label>
          Lines before
          <select
            value={settings.linesBefore}
            onChange={(e) => update({ linesBefore: Number(e.target.value) })}
          >
            {[0, 1, 2].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Lines after
          <select
            value={settings.linesAfter}
            onChange={(e) => update({ linesAfter: Number(e.target.value) })}
          >
            {[0, 1, 2].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Font size: {settings.fontSizePx}px
          <input
            type="range"
            min={14}
            max={96}
            value={settings.fontSizePx}
            onChange={(e) => update({ fontSizePx: Number(e.target.value) })}
          />
        </label>
        <label>
          Font
          <select
            value={settings.fontFamily}
            onChange={(e) => update({ fontFamily: e.target.value })}
          >
            {fontOptions.map((f) => (
              <option key={f} value={f}>
                {f.split(",")[0]?.replace(/"/g, "")}
              </option>
            ))}
          </select>
        </label>
        <label>
          Text colour
          <input
            type="color"
            value={settings.textColor}
            onChange={(e) => update({ textColor: e.target.value })}
          />
        </label>
        <label>
          Highlight colour
          <input
            type="color"
            value={settings.highlightColor}
            onChange={(e) => update({ highlightColor: e.target.value })}
          />
        </label>
        <label>
          Background opacity: {Math.round(settings.backgroundOpacity * 100)}%
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.backgroundOpacity}
            onChange={(e) => update({ backgroundOpacity: Number(e.target.value) })}
          />
        </label>
        <label className="inline">
          <span>
            <input
              type="checkbox"
              checked={settings.romanize}
              onChange={(e) => update({ romanize: e.target.checked })}
            />{" "}
            Show lyrics in English letters
          </span>
          <span className="muted">
            Prefers romanized uploads; Hindi is converted, Urdu shown as written if no romanized
            version exists
          </span>
        </label>
      </div>
      <p className="muted">
        Hotkeys: Ctrl+Alt+L show/hide · Ctrl+Alt+E lock/edit · Ctrl+Alt+↑/↓ offset ±{OFFSET_STEP_MS}{" "}
        ms · Ctrl+Alt+Shift+↑/↓ ±5 s · Ctrl+Alt+S singing starts now · Ctrl+Alt+0 reset offset
      </p>
    </section>
  );
}
