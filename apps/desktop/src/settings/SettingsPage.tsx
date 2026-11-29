import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  buildCorrectionsFile,
  formatBytes,
  parseCorrectionsFile,
  parseIgnoreList,
  type AppSettings,
} from "@lyriclens/core";
import { OverlaySettingsForm } from "../control/OverlaySettingsForm";
import type { CacheStats } from "../engine/cache";
import type { EngineView, LyricsEngine } from "../engine/engine";
import { AppCommands, type CacheFileInfo } from "../events";
import { HotkeysSection } from "./HotkeysSection";

interface Props {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => Promise<void>;
  error: string | null;
  engine: LyricsEngine | null;
  view: EngineView;
}

export function SettingsPage({ settings, update, error, engine, view }: Props) {
  return (
    <>
      {error && <p className="error">{error}</p>}
      <OverlaySettingsForm />
      <HotkeysSection />
      <StartupSection settings={settings} update={update} />
      <SourcesSection settings={settings} update={update} view={view} />
      <CacheSection engine={engine} />
      <LogsSection />
    </>
  );
}

function StartupSection({ settings, update }: Pick<Props, "settings" | "update">) {
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<boolean>(AppCommands.getAutostart)
      .then(setAutostart)
      .catch((e: unknown) => setError(String(e)));
  }, []);

  const toggleAutostart = (enabled: boolean) => {
    invoke<boolean>(AppCommands.setAutostart, { enabled })
      .then((v) => {
        setAutostart(v);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  };

  return (
    <section className="panel">
      <h2>Startup</h2>
      {error && <p className="error">{error}</p>}
      <label className="row">
        <input
          type="checkbox"
          disabled={autostart === null}
          checked={autostart ?? false}
          onChange={(e) => toggleAutostart(e.target.checked)}
        />
        Start LyricLens when I sign in to Windows
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={settings.startMinimized}
          onChange={(e) => void update({ startMinimized: e.target.checked })}
        />
        Start minimised to the tray (only the overlay and the tray icon appear)
      </label>
      <p className="muted">
        Closing this window keeps LyricLens running in the tray. Quit from the tray icon's menu.
      </p>
    </section>
  );
}

function SourcesSection({ settings, update, view }: Pick<Props, "settings" | "update" | "view">) {
  const [text, setText] = useState(settings.ignoredApps.join("\n"));
  const joined = settings.ignoredApps.join("\n");
  // Follow changes made elsewhere, unless the user is editing.
  useEffect(() => setText(joined), [joined]);

  const saveIgnore = () => {
    const list = parseIgnoreList(text);
    if (list.join("\n") !== joined) void update({ ignoredApps: list });
    else setText(joined);
  };
  const current = view.nowPlaying?.sourceAppId;

  return (
    <section className="panel">
      <h2>Sources</h2>
      <label className="row">
        <input
          type="checkbox"
          checked={settings.extensionEnabled}
          onChange={(e) => void update({ extensionEnabled: e.target.checked })}
        />
        Browser extension (exact YouTube / YouTube Music playback)
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={settings.mediaSessionEnabled}
          onChange={(e) => void update({ mediaSessionEnabled: e.target.checked })}
        />
        Windows media session (Spotify, other players, browsers without the extension)
      </label>
      <label className="column">
        <span>
          Ignore these apps' media sessions (one per line; part of the app id is enough, case
          doesn't matter)
        </span>
        <textarea
          rows={4}
          value={text}
          disabled={!settings.mediaSessionEnabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={saveIgnore}
        />
      </label>
      <p className="muted">
        {current ? (
          <>
            Media session reported now: <span className="mono">{current}</span>
          </>
        ) : (
          "No media session reported right now."
        )}{" "}
        Changes apply within a second.
      </p>
    </section>
  );
}

function CacheSection({ engine }: { engine: LyricsEngine | null }) {
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [file, setFile] = useState<CacheFileInfo | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const db = await engine?.database();
    const [s, f] = await Promise.all([
      db ? db.stats() : Promise.resolve(null),
      invoke<CacheFileInfo>(AppCommands.getCacheFileInfo),
    ]);
    setStats(s);
    setFile(f);
  }, [engine]);

  useEffect(() => {
    refresh().catch((e: unknown) => setError(String(e)));
  }, [refresh]);

  const run = (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    fn()
      .then((msg) => msg !== null && setStatus(msg))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => {
        setBusy(false);
        refresh().catch(console.error);
      });
  };

  const db = async () => {
    const d = await engine?.database();
    if (!d) throw new Error("The lyrics database is unavailable.");
    return d;
  };

  const clear = () =>
    run(async () => {
      if (
        !window.confirm(
          "Delete all downloaded lyrics? Offsets, manual matches and “No lyrics” choices are kept. Lyrics are downloaded again when needed.",
        )
      ) {
        return null;
      }
      await (await db()).clearLyrics();
      return "Lyrics cache cleared.";
    });

  const exportFile = () =>
    run(async () => {
      const data = await (await db()).exportCorrections();
      const json = JSON.stringify(buildCorrectionsFile(data, new Date()), null, 2);
      const path = await invoke<string | null>(AppCommands.exportCorrections, { contents: json });
      return path
        ? `Exported ${data.offsets.length} offsets, ${data.manualMatches.length} manual matches and ${data.suppressed.length} “No lyrics” choices to ${path}.`
        : null;
    });

  const importFile = () =>
    run(async () => {
      const text = await invoke<string | null>(AppCommands.importCorrections);
      if (text === null) return null;
      const parsed = parseCorrectionsFile(text);
      if (!parsed.ok) throw new Error(parsed.error);
      const { offsets, manualMatches, suppressed } = parsed.file;
      await (await db()).importCorrections({ offsets, manualMatches, suppressed }, Date.now());
      return (
        `Imported ${offsets.length} offsets, ${manualMatches.length} manual matches and ${suppressed.length} “No lyrics” choices.` +
        (parsed.skipped > 0 ? ` Skipped ${parsed.skipped} invalid entries.` : "") +
        " They apply the next time each song plays."
      );
    });

  return (
    <section className="panel">
      <h2>Lyrics cache</h2>
      {error && <p className="error">{error}</p>}
      <table className="kv">
        <tbody>
          <tr>
            <th>Database</th>
            <td>
              {file ? formatBytes(file.bytes) : "—"}{" "}
              <span className="muted mono">{file?.path}</span>
            </td>
          </tr>
          <tr>
            <th>Cached lyrics</th>
            <td>{stats ? `${stats.lyrics} songs · ${stats.notFound} “not found” records` : "—"}</td>
          </tr>
          <tr>
            <th>Your corrections</th>
            <td>
              {stats
                ? `${stats.offsets} offsets · ${stats.manualMatches} manual matches · ${stats.suppressed} “No lyrics”`
                : "—"}
            </td>
          </tr>
        </tbody>
      </table>
      <div className="row">
        <button disabled={busy || !engine} onClick={clear}>
          Clear lyrics cache
        </button>
        <button disabled={busy || !engine} onClick={exportFile}>
          Export offsets &amp; matches…
        </button>
        <button disabled={busy || !engine} onClick={importFile}>
          Import…
        </button>
      </div>
      {status && <p className="muted">{status}</p>}
    </section>
  );
}

function LogsSection() {
  const [dir, setDir] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<string>(AppCommands.getLogDir)
      .then(setDir)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  return (
    <section className="panel">
      <h2>Logs</h2>
      {error && <p className="error">{error}</p>}
      <p className="muted">
        LyricLens writes <span className="mono">lyriclens.log</span> (rotated at 2 MB, the last 5
        kept) to <span className="mono">{dir ?? "…"}</span>. Attach it when reporting a problem.
      </p>
      <div className="row">
        <button
          onClick={() =>
            invoke(AppCommands.openLogsFolder).catch((e: unknown) => setError(String(e)))
          }
        >
          Open logs folder
        </button>
      </div>
    </section>
  );
}
