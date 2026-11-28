import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { estimatePositionMs, type NowPlaying } from "@lyriclens/core";

/** Temporary debug view of the `now-playing` event. */
export function DebugPanel() {
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [eventCount, setEventCount] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    invoke<NowPlaying | null>("get_now_playing")
      .then((np) => {
        if (!disposed) setNowPlaying(np);
      })
      .catch((e: unknown) => setError(String(e)));

    listen<NowPlaying | null>("now-playing", (event) => {
      setNowPlaying(event.payload);
      setEventCount((n) => n + 1);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((e: unknown) => setError(String(e)));

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const playing = nowPlaying?.playbackStatus === "playing";
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(timer);
  }, [playing]);

  const estimated = nowPlaying ? estimatePositionMs(nowPlaying, nowMs) : null;

  return (
    <section className="debug-panel">
      <h2>Now playing (debug)</h2>
      {error && <p className="error">{error}</p>}
      {nowPlaying === null ? (
        <p className="muted">No media session</p>
      ) : (
        <table>
          <tbody>
            <Row label="sourceAppId" value={nowPlaying.sourceAppId} />
            <Row label="title" value={nowPlaying.title} />
            <Row label="artist" value={nowPlaying.artist} />
            <Row label="albumTitle" value={nowPlaying.albumTitle} />
            <Row label="albumArtist" value={nowPlaying.albumArtist} />
            <Row label="durationMs" value={withClock(nowPlaying.durationMs)} />
            <Row label="positionMs" value={withClock(nowPlaying.positionMs)} />
            <Row label="positionUpdatedAtMs" value={withTime(nowPlaying.positionUpdatedAtMs)} />
            <Row label="playbackStatus" value={nowPlaying.playbackStatus} />
            <Row label="playbackRate" value={show(nowPlaying.playbackRate)} />
            <Row label="estimated position" value={withClock(estimated)} highlight />
          </tbody>
        </table>
      )}
      <p className="muted">events received: {eventCount}</p>
    </section>
  );
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <tr className={highlight ? "highlight" : undefined}>
      <th>{label}</th>
      <td>{value === "" ? <span className="muted">(empty)</span> : value}</td>
    </tr>
  );
}

function show(v: number | string | null): string {
  return v === null ? "null" : String(v);
}

function clock(ms: number): string {
  const totalSec = ms / 1000;
  const m = Math.floor(totalSec / 60);
  const s = (totalSec - m * 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

function withClock(ms: number | null): string {
  return ms === null ? "null" : `${Math.round(ms)} (${clock(ms)})`;
}

function withTime(ms: number | null): string {
  return ms === null ? "null" : `${ms} (${new Date(ms).toLocaleTimeString()})`;
}
