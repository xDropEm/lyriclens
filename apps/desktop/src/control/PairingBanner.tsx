import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ExtensionCommands,
  ExtensionEvents,
  type PairingRequest,
  type PairingResolved,
} from "./extensionTypes";

/** "Allow LyricLens extension (id …)?" prompts for unknown extensions, with a countdown. */
export function PairingBanner() {
  const [requests, setRequests] = useState<PairingRequest[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>): void =>
      void p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);

    // Requests that arrived before this window loaded.
    invoke<PairingRequest[]>(ExtensionCommands.pairings)
      .then((r) => {
        if (disposed) return;
        setNow(Date.now());
        setRequests(r);
      })
      .catch(console.error);
    keep(
      listen<PairingRequest>(ExtensionEvents.pairingRequest, (e) => {
        // refresh the clock first so the countdown starts from the real remaining time
        setNow(Date.now());
        setRequests((rs) => [...rs.filter((r) => r.requestId !== e.payload.requestId), e.payload]);
      }),
    );
    keep(
      listen<PairingResolved>(ExtensionEvents.pairingResolved, (e) =>
        setRequests((rs) => rs.filter((r) => r.requestId !== e.payload.requestId)),
      ),
    );
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, []);

  useEffect(() => {
    if (requests.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [requests.length]);

  const respond = (requestId: string, allow: boolean) => {
    invoke(ExtensionCommands.respond, { requestId, allow })
      .then(() => setError(null))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setRequests((rs) => rs.filter((r) => r.requestId !== requestId)));
  };

  if (requests.length === 0) return null;
  return (
    <div className="pairing">
      {error && <p className="error">{error}</p>}
      {requests.map((r) => {
        const secondsLeft = Math.max(0, Math.ceil((r.expiresAtMs - now) / 1000));
        return (
          <div className="pairing-request" key={r.requestId} role="alertdialog">
            <div>
              <strong>Allow LyricLens extension (id {r.extensionId})?</strong>
              <div className="muted">
                {r.origin} · version {r.extVersion} · {secondsLeft} s left. Only allow extensions
                you installed yourself.
              </div>
            </div>
            <div className="row">
              <button className="primary" onClick={() => respond(r.requestId, true)}>
                Allow
              </button>
              <button onClick={() => respond(r.requestId, false)}>Deny</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
