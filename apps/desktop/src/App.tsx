import { useState } from "react";
import { DebugPanel } from "./DebugPanel";
import { NowPlayingPanel } from "./control/NowPlayingPanel";
import { OverlaySettingsForm } from "./control/OverlaySettingsForm";
import { SimPlayer } from "./control/SimPlayer";
import { useLyricsEngine } from "./engine/useLyricsEngine";

export function App() {
  const [simulate, setSimulate] = useState(false);
  const view = useLyricsEngine(!simulate);

  return (
    <main className="control">
      <h1>LyricLens</h1>
      <NowPlayingPanel view={view} />
      <OverlaySettingsForm />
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
    </main>
  );
}
