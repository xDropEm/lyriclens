import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  DEFAULT_OVERLAY_SETTINGS,
  OFFSET_STEP_MS,
  formatOffset,
  type OverlaySettings,
  type PositionPreset,
} from "@lyriclens/core";
import { AppCommands, Commands, OverlayEvents, type MonitorSummary } from "../events";

const PRESETS: { value: PositionPreset; label: string }[] = [
  { value: "bottom-center", label: "Bottom centre" },
  { value: "top-center", label: "Top centre" },
  { value: "custom", label: "Custom (where you dragged it)" },
];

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
  const [monitors, setMonitors] = useState<MonitorSummary[]>([]);

  const refreshMonitors = useCallback(() => {
    invoke<MonitorSummary[]>(AppCommands.listMonitors).then(setMonitors).catch(console.error);
  }, []);

  // Monitors change rarely; refresh on open and whenever the window regains focus.
  useEffect(() => {
    refreshMonitors();
    window.addEventListener("focus", refreshMonitors);
    return () => window.removeEventListener("focus", refreshMonitors);
  }, [refreshMonitors]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>): void =>
      void p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);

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
  const savedMonitorMissing =
    settings.monitor !== null && !monitors.some((m) => m.name === settings.monitor);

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
      <div className="grid">
        <label>
          Position
          <select
            value={settings.positionPreset}
            onChange={(e) => update({ positionPreset: e.target.value as PositionPreset })}
          >
            {PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Monitor
          <select
            value={settings.monitor ?? ""}
            onChange={(e) => update({ monitor: e.target.value === "" ? null : e.target.value })}
          >
            <option value="">Primary monitor</option>
            {monitors.map((m) => (
              <option key={m.name} value={m.name}>
                {m.label} · {m.width}×{m.height}
                {m.primary ? " · primary" : ""}
                {m.current ? " · overlay is here" : ""}
              </option>
            ))}
            {savedMonitorMissing && settings.monitor && (
              <option value={settings.monitor}>
                {settings.monitor} (not connected: using the primary)
              </option>
            )}
          </select>
        </label>
      </div>
      <p className="muted">
        In edit mode (Ctrl+Alt+E) drag the overlay anywhere: the position becomes “Custom” on that
        monitor. If the chosen monitor is unplugged the overlay moves to the primary, and back when
        it returns.
      </p>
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
      <label className="row">
        <input
          type="checkbox"
          checked={settings.textShadow}
          onChange={(e) => update({ textShadow: e.target.checked })}
        />
        Text shadow (soft glow behind the outline)
      </label>
      <p className="muted">Hotkeys can be changed below.</p>
    </section>
  );
}
