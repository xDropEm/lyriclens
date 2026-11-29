import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentPositionSec } from "@lyriclens/core";
import {
  ExtensionCommands,
  ExtensionEvents,
  type ExtensionStatus,
  type ExtensionSummary,
  type PairingResolved,
  type PlaybackEvent,
} from "./extensionTypes";

const STATE_LABEL: Record<ExtensionStatus["state"], string> = {
  connected: "● Connected",
  stale: "◐ Stale (no updates for 3 s)",
  disconnected: "○ Disconnected",
};

function clock(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** Browser extension link: status, latest playback update, approved extensions. */
export function ExtensionPanel() {
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [last, setLast] = useState<PlaybackEvent | null>(null);
  const [extensions, setExtensions] = useState<ExtensionSummary[]>([]);
  const [rate, setRate] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const arrivals = useRef<number[]>([]);
  const total = useRef(0);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>): void =>
      void p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);
    const refreshList = (): void =>
      void invoke<ExtensionSummary[]>(ExtensionCommands.list)
        .then((l) => !disposed && setExtensions(l))
        .catch(console.error);

    invoke<ExtensionStatus | null>(ExtensionCommands.status)
      .then((s) => !disposed && setStatus(s))
      .catch(console.error);
    refreshList();
    keep(listen<ExtensionStatus>(ExtensionEvents.status, (e) => setStatus(e.payload)));
    keep(
      listen<PlaybackEvent>(ExtensionEvents.playback, (e) => {
        total.current += 1;
        arrivals.current.push(Date.now());
        setLast(e.payload);
      }),
    );
    keep(
      listen<PairingResolved>(ExtensionEvents.pairingResolved, (e) => {
        if (e.payload.outcome === "approved") refreshList();
      }),
    );
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, []);

  // Updates per second over the last 2 s, and a ticking position.
  useEffect(() => {
    const timer = setInterval(() => {
      const t = Date.now();
      arrivals.current = arrivals.current.filter((a) => t - a <= 2_000);
      setRate(arrivals.current.length / 2);
      setNow(t);
    }, 250);
    return () => clearInterval(timer);
  }, []);

  const forget = (origin: string) => {
    invoke<boolean>(ExtensionCommands.forget, { origin })
      .then(() => setExtensions((l) => l.filter((x) => x.origin !== origin)))
      .catch(console.error);
  };

  const u = last?.update;
  // Without a connected client the last update is history: show it frozen, not extrapolated.
  const live = status?.state === "connected";
  return (
    <section className="panel">
      <h2>Browser extension</h2>
      <div className="row">
        <span className={`chip ${status?.state ?? "disconnected"}`}>
          {status ? STATE_LABEL[status.state] : "Server not running"}
        </span>
        {status && (
          <span className="muted mono">
            ws://127.0.0.1:{status.port ?? "—"} · clients {status.clients}
            {status.staleClients > 0 && ` (${status.staleClients} stale)`}
            {status.pendingPairings > 0 && ` · ${status.pendingPairings} waiting for approval`}
          </span>
        )}
      </div>
      {u && last && (
        <table className="kv">
          <tbody>
            <tr>
              <th>Title</th>
              <td>{u.title}</td>
            </tr>
            <tr>
              <th>Channel</th>
              <td>{u.channel}</td>
            </tr>
            <tr>
              <th>Video</th>
              <td className="mono">
                {u.videoId} · tab {u.tabId}
              </td>
            </tr>
            <tr>
              <th>Position</th>
              <td className="mono">
                {clock(live ? currentPositionSec(u, now) : u.positionSec)} / {clock(u.durationSec)}{" "}
                · {u.playbackRate}× · {u.isAd ? "ad" : u.paused ? "paused" : "playing"}
                {!live && " (last update)"}
              </td>
            </tr>
            <tr>
              <th>Updates</th>
              <td className="mono">
                {rate.toFixed(1)}/s · {total.current} received · last{" "}
                {(Math.max(0, now - last.receivedAtMs) / 1000).toFixed(1)} s ago
              </td>
            </tr>
          </tbody>
        </table>
      )}
      {extensions.length > 0 && (
        <div>
          <div className="muted">Approved extensions</div>
          {extensions.map((x) => (
            <div className="row" key={x.origin}>
              <span className="mono">{x.extensionId}</span>
              <span className="muted">since {new Date(x.approvedAtMs).toLocaleString()}</span>
              <button onClick={() => forget(x.origin)}>Forget</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
