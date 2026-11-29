import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { parseLrc, type OverlayLyrics, type PlaybackSnapshot } from "@lyriclens/core";
import sampleLrc from "../dev/sample.lrc?raw";
import { OverlayEvents } from "../events";

const DURATION_MS = 180_000;
const HEARTBEAT_MS = 1_000;
const JITTER_MS = 150;
const RATES = [0.75, 1, 1.25, 1.5];

/** The lyrics states the simulator can produce (not idle/error, which come from the engine). */
type SourceKind = Exclude<OverlayLyrics["kind"], "idle" | "error">;
const SOURCES: { kind: SourceKind; label: string }[] = [
  { kind: "synced", label: "Synced sample" },
  { kind: "plain", label: "Plain sample" },
  { kind: "searching", label: "Searching…" },
  { kind: "not-found", label: "No lyrics found" },
  { kind: "instrumental", label: "Instrumental" },
  { kind: "ad", label: "Ad" },
];

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Simulated player for the bundled sample song. Feeds the overlay exactly like real
 * playback will: occasional PlaybackSnapshots plus the lyrics to show.
 */
export function SimPlayer() {
  const sample = useMemo(() => parseLrc(sampleLrc), []);
  const query = `${sample.meta["ti"] ?? "Sample"} – ${sample.meta["ar"] ?? "Unknown"}`;

  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [jitter, setJitter] = useState(false);
  const [source, setSource] = useState<SourceKind>("synced");
  const [, setRenderTick] = useState(0);

  // Position model: position = base + (now - baseAt) * rate while playing.
  const base = useRef({ positionMs: 0, atMs: Date.now() });
  const state = useRef({ playing, rate, jitter });
  state.current = { playing, rate, jitter };

  const positionNow = useCallback((now = Date.now()) => {
    const { positionMs, atMs } = base.current;
    const { playing: p, rate: r } = state.current;
    const pos = p ? positionMs + (now - atMs) * r : positionMs;
    return Math.min(DURATION_MS, Math.max(0, pos));
  }, []);

  const rebase = useCallback(() => {
    const now = Date.now();
    base.current = { positionMs: positionNow(now), atMs: now };
  }, [positionNow]);

  const sendPlayback = useCallback(() => {
    const now = Date.now();
    const noise = state.current.jitter ? (Math.random() * 2 - 1) * JITTER_MS : 0;
    const snapshot: PlaybackSnapshot = {
      positionMs: Math.max(0, positionNow(now) + noise),
      atMs: now,
      rate: state.current.rate,
      paused: !state.current.playing,
    };
    emit(OverlayEvents.playback, snapshot).catch(console.error);
  }, [positionNow]);

  const lyrics = useMemo<OverlayLyrics>(() => {
    switch (source) {
      case "synced":
        return { kind: "synced", lines: sample.lines };
      case "plain":
        return {
          kind: "plain",
          text: sample.lines.map((l) => l.text).join("\n"),
          durationMs: DURATION_MS,
        };
      case "searching":
        return { kind: "searching", query };
      case "not-found":
        return { kind: "not-found", query };
      case "instrumental":
        return { kind: "instrumental" };
      case "ad":
        return { kind: "ad" };
    }
  }, [source, sample, query]);

  const lyricsRef = useRef(lyrics);
  lyricsRef.current = lyrics;

  // Send lyrics whenever the source changes.
  useEffect(() => {
    emit(OverlayEvents.lyrics, lyrics).catch(console.error);
  }, [lyrics]);

  // Re-send everything when the overlay (re)loads.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen(OverlayEvents.ready, () => {
      emit(OverlayEvents.lyrics, lyricsRef.current).catch(console.error);
      sendPlayback();
    })
      .then((u) => (disposed ? u() : (unlisten = u)))
      .catch(console.error);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sendPlayback]);

  // Heartbeat + UI refresh while playing; auto-stop at the end.
  useEffect(() => {
    if (!playing) return;
    const heartbeat = setInterval(() => {
      if (positionNow() >= DURATION_MS) {
        rebase();
        setPlaying(false);
        return;
      }
      sendPlayback();
    }, HEARTBEAT_MS);
    const ui = setInterval(() => setRenderTick((n) => n + 1), 250);
    return () => {
      clearInterval(heartbeat);
      clearInterval(ui);
    };
  }, [playing, positionNow, rebase, sendPlayback]);

  // Any state change → immediate snapshot.
  useEffect(() => {
    sendPlayback();
  }, [playing, rate, sendPlayback]);

  const togglePlay = () => {
    rebase();
    if (!playing && positionNow() >= DURATION_MS)
      base.current = { positionMs: 0, atMs: Date.now() };
    setPlaying((p) => !p);
  };

  const seek = (ms: number) => {
    base.current = { positionMs: ms, atMs: Date.now() };
    setRenderTick((n) => n + 1);
    sendPlayback();
  };

  const changeRate = (r: number) => {
    rebase();
    setRate(r);
  };

  const pos = positionNow();

  return (
    <section className="panel">
      <h2>Simulated playback</h2>
      <p className="muted">
        {query} · {sample.meta["al"] ?? ""}
      </p>
      <div className="row">
        <button onClick={togglePlay}>{playing ? "⏸ Pause" : "▶ Play"}</button>
        <span className="mono">
          {clock(pos)} / {clock(DURATION_MS)}
        </span>
        <label>
          rate{" "}
          <select value={rate} onChange={(e) => changeRate(Number(e.target.value))}>
            {RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>
        <label title={`Adds ±${JITTER_MS} ms noise to every heartbeat to test smoothing`}>
          <input type="checkbox" checked={jitter} onChange={(e) => setJitter(e.target.checked)} />{" "}
          jitter
        </label>
      </div>
      <input
        className="seek"
        type="range"
        min={0}
        max={DURATION_MS}
        step={100}
        value={pos}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <div className="row">
        <span>Lyrics:</span>
        {SOURCES.map((s) => (
          <label key={s.kind}>
            <input
              type="radio"
              name="lyrics-source"
              checked={source === s.kind}
              onChange={() => setSource(s.kind)}
            />{" "}
            {s.label}
          </label>
        ))}
      </div>
    </section>
  );
}
