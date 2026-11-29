import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AppCommands } from "../events";
import {
  ExtensionCommands,
  ExtensionEvents,
  type ExtensionStatus,
  type ExtensionSummary,
  type PairingResolved,
} from "../control/extensionTypes";

/** Pairing state for the first-run screen. */
function usePairing(): { status: ExtensionStatus | null; paired: number } {
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [paired, setPaired] = useState(0);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>): void =>
      void p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);
    const refresh = (): void =>
      void invoke<ExtensionSummary[]>(ExtensionCommands.list)
        .then((l) => !disposed && setPaired(l.length))
        .catch(console.error);

    invoke<ExtensionStatus | null>(ExtensionCommands.status)
      .then((s) => !disposed && setStatus(s))
      .catch(console.error);
    refresh();
    keep(listen<ExtensionStatus>(ExtensionEvents.status, (e) => setStatus(e.payload)));
    keep(listen<PairingResolved>(ExtensionEvents.pairingResolved, () => refresh()));
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, []);

  return { status, paired };
}

function pairingText(status: ExtensionStatus | null, paired: number): string {
  if (status?.state === "connected") return "● Connected: the extension is sending playback.";
  if (paired > 0) {
    return "Paired. It connects as soon as a YouTube tab plays (reload tabs that were open).";
  }
  if (status && status.pendingPairings > 0)
    return "An extension is waiting for your approval above.";
  if (!status) return "The connection server is not running.";
  return "Not paired yet. Waiting for the extension to connect…";
}

/** Welcome screen shown until the user dismisses it. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  const { status, paired } = usePairing();
  const connected = status?.state === "connected" || paired > 0;

  return (
    <section className="panel first-run">
      <h2>Welcome to LyricLens</h2>
      <p>
        LyricLens shows time-synced lyrics for the song that is playing, in a transparent window
        that stays on top. It works out of the box with Spotify and other apps that report what they
        play to Windows.
      </p>

      <h3>For YouTube and YouTube Music: add the browser extension</h3>
      <p className="muted">
        Without it LyricLens only sees the video title, so lyrics can be late, early or the wrong
        song. With it, LyricLens knows the exact video, position, song metadata and when an ad
        plays. It only runs on youtube.com and music.youtube.com and only talks to this app.
      </p>
      <ol>
        <li>
          Build it once: <span className="mono">pnpm --filter @lyriclens/extension build</span>
        </li>
        <li>
          Chrome: open <span className="mono">chrome://extensions</span> (Edge:{" "}
          <span className="mono">edge://extensions</span>), turn on <strong>Developer mode</strong>,
          click <strong>Load unpacked</strong> and pick{" "}
          <span className="mono">apps/extension/dist</span>.
        </li>
        <li>Open or reload a YouTube video.</li>
        <li>
          Click <strong>Allow</strong> on the request that appears at the top of this window.
        </li>
      </ol>
      <div className="row">
        <button
          onClick={() => invoke(AppCommands.openExtensionGuide).catch(console.error)}
          title="Opens apps/extension/README.md on GitHub"
        >
          Open the full extension guide
        </button>
      </div>
      <p className={connected ? "ok" : "muted"}>Pairing: {pairingText(status, paired)}</p>

      <h3>Everyday use</h3>
      <ul className="muted">
        <li>LyricLens lives in the tray. Click the tray icon to show or hide the overlay.</li>
        <li>Closing this window keeps it running; quit from the tray menu.</li>
        <li>Ctrl+Alt+E unlocks the overlay so you can drag it; press again to lock.</li>
        <li>Everything else, including hotkeys and start with Windows, is in Settings.</li>
      </ul>
      <div className="row">
        <button className="primary" onClick={onDone}>
          {connected ? "Done" : "Skip for now"}
        </button>
      </div>
    </section>
  );
}
