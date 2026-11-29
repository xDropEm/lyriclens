import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DebugPanel } from "./DebugPanel";
import { ExtensionPanel } from "./control/ExtensionPanel";
import { PairingBanner } from "./control/PairingBanner";
import { NowPlayingPanel } from "./control/NowPlayingPanel";
import { SimPlayer } from "./control/SimPlayer";
import { useLyricsEngine } from "./engine/useLyricsEngine";
import { AppCommands, AppEvents } from "./events";
import { FirstRun } from "./settings/FirstRun";
import { SettingsPage } from "./settings/SettingsPage";
import { useAppSettings } from "./settings/useAppSettings";

type Page = "now-playing" | "settings";

export function App() {
  const [simulate, setSimulate] = useState(false);
  const [page, setPage] = useState<Page>("now-playing");
  const { view, engine } = useLyricsEngine(!simulate);
  const app = useAppSettings();

  // The tray's "Settings…" / "Open LyricLens" pick the page.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<string>(AppEvents.navigate, (e) => {
      if (e.payload === "settings" || e.payload === "now-playing") setPage(e.payload);
    })
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(console.error);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const firstRun = app.settings !== null && !app.settings.firstRunDone;

  return (
    <main className="control">
      <header className="app-header">
        <h1>LyricLens</h1>
        {!firstRun && (
          <nav className="tabs">
            <button
              className={page === "now-playing" ? "active" : ""}
              onClick={() => setPage("now-playing")}
            >
              Now playing
            </button>
            <button
              className={page === "settings" ? "active" : ""}
              onClick={() => setPage("settings")}
            >
              Settings
            </button>
          </nav>
        )}
        {view.paused && (
          <span className="chip ad">
            Lyrics paused{" "}
            <button
              onClick={() => invoke(AppCommands.setPaused, { paused: false }).catch(console.error)}
            >
              Resume
            </button>
          </span>
        )}
      </header>
      <PairingBanner />

      {firstRun ? (
        <FirstRun onDone={() => void app.update({ firstRunDone: true })} />
      ) : page === "settings" && app.settings ? (
        <SettingsPage
          settings={app.settings}
          update={app.update}
          error={app.error}
          engine={engine}
          view={view}
        />
      ) : (
        <>
          <NowPlayingPanel view={view} engine={engine} />
          <ExtensionPanel />
          <details className="panel">
            <summary>Developer tools</summary>
            <label className="row">
              <input
                type="checkbox"
                checked={simulate}
                onChange={(e) => setSimulate(e.target.checked)}
              />
              Drive the overlay with the simulated sample song instead of the media session
            </label>
            {simulate && <SimPlayer />}
            <DebugPanel />
          </details>
        </>
      )}
    </main>
  );
}
