import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  durationGapSec,
  formatOffset,
  lyricsScript,
  shouldSuggestOffset,
  youtubeSiteName,
  type OverlayLyrics,
  type Script,
} from "@lyriclens/core";
import type { EngineView, LyricsEngine } from "../engine/engine";
import { Commands, LyricsEvents } from "../events";
import { WrongLyricsDialog } from "./WrongLyricsDialog";

/** Gaps smaller than this are normal rounding / fade differences. */
const NOTABLE_GAP_SEC = 3;
/** The offset slider's range and step; hotkeys can go further (up to ±5 min). */
const SLIDER_LIMIT_MS = 5_000;
const SLIDER_STEP_MS = 50;

function setOffset(offsetMs: number) {
  invoke(Commands.updateOverlaySettings, { patch: { offsetMs } }).catch(console.error);
}

const STATUS_LABEL: Record<EngineView["track"]["status"], string> = {
  idle: "Nothing playing",
  searching: "Searching…",
  found: "Found",
  "not-found": "No lyrics found",
  suppressed: "No lyrics (you chose “No lyrics for this one”)",
  error: "Lookup failed",
};

const SCRIPT_LABEL: Partial<Record<Script, string>> = {
  latin: "English letters",
  devanagari: "Hindi (Devanagari)",
  arabic: "Urdu (Arabic script)",
  gurmukhi: "Punjabi (Gurmukhi)",
  other: "other script",
};

/** "Hindi (Devanagari) → shown in English letters" etc. */
function scriptInfo(lyrics: OverlayLyrics, romanize: boolean): string | null {
  const script = lyricsScript(lyrics);
  const label = SCRIPT_LABEL[script];
  if (!label) return null;
  if (script === "latin") return label;
  if (romanize && script === "devanagari") return `${label} → shown in English letters`;
  if (romanize && script === "arabic") {
    return `${label}, shown as written (no English-letter version on LRCLIB)`;
  }
  return label;
}

function lyricsType(lyrics: OverlayLyrics): string {
  switch (lyrics.kind) {
    case "synced":
      return `synced (${lyrics.lines.length} lines)`;
    case "plain":
      return "plain (unsynced)";
    case "instrumental":
      return "instrumental";
    default:
      return "none";
  }
}

function sourceLabel(view: EngineView): string {
  const { source, sourceTab, nowPlaying } = view;
  switch (source.kind) {
    case "extension": {
      const u = sourceTab?.update;
      return u
        ? `Browser extension · ${youtubeSiteName(u.url)} · tab ${u.tabId}`
        : "Browser extension";
    }
    case "media-session":
      return `Windows media session · ${nowPlaying?.sourceAppId || "unknown app"}`;
    default:
      return "nothing";
  }
}

interface Props {
  view: EngineView;
  engine: LyricsEngine | null;
}

/** The main window's view of what is playing and how its lyrics were matched. */
export function NowPlayingPanel({ view, engine }: Props) {
  const { track: state, offsetMs, cacheError, romanize, isAd } = view;
  const t = state.track;
  const videoSec = t?.durationSec ?? null;
  const lyricsSec = state.match?.durationSec ?? null;
  const gap = durationGapSec(videoSec, lyricsSec);
  const synced = state.lyrics.kind === "synced";
  const [dialogOpen, setDialogOpen] = useState(false);

  // Ctrl+Alt+W (Rust brings this window forward first).
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen(LyricsEvents.wrongLyrics, () => setDialogOpen(true))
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

  const pageMeta = t?.origin === "extension" && !t.titleCleaned;
  const what = t?.origin === "extension" ? "video" : "song";
  const sliderValue = Math.max(-SLIDER_LIMIT_MS, Math.min(SLIDER_LIMIT_MS, offsetMs));

  return (
    <section className="panel now-playing">
      <h2>Now playing</h2>
      {cacheError && <p className="error">Lyrics cache unavailable: {cacheError}</p>}
      <div className="row">
        <span className="muted">Following</span>
        <span className={`chip source-${view.source.kind}`}>{sourceLabel(view)}</span>
        {isAd && <span className="chip ad">Ad playing · lyrics hidden</span>}
      </div>
      {!t ? (
        <p className="muted">
          {isAd
            ? "Waiting for the ad to finish."
            : "Nothing playing. Start a song in Chrome / Edge (YouTube, YouTube Music) or Spotify."}
        </p>
      ) : (
        <table className="kv">
          <tbody>
            <tr>
              <th>Raw title</th>
              <td>{t.rawTitle}</td>
            </tr>
            <tr>
              <th>{t.origin === "extension" ? "Channel" : "Raw artist / channel"}</th>
              <td>{t.rawArtist || <span className="muted">(empty)</span>}</td>
            </tr>
            <tr>
              <th>
                {pageMeta
                  ? "Title (page metadata)"
                  : t.titleCleaned
                    ? "Cleaned title"
                    : "Title (as reported)"}
              </th>
              <td>
                <strong>{t.title}</strong>
              </td>
            </tr>
            <tr>
              <th>
                {pageMeta ? "Artist (page metadata)" : t.titleCleaned ? "Cleaned artist" : "Artist"}
              </th>
              <td>
                {t.artist ?? <span className="muted">unknown (title + duration search)</span>}
              </td>
            </tr>
            <tr>
              <th>Duration</th>
              <td>{t.durationSec === null ? "unknown" : `${t.durationSec} s`}</td>
            </tr>
            <tr>
              <th>Track key</th>
              <td className="mono muted">{t.key}</td>
            </tr>
            <tr>
              <th>Status</th>
              <td>
                {STATUS_LABEL[state.status]}
                {state.error && <span className="error"> — {state.error}</span>}
              </td>
            </tr>
            <tr>
              <th>Matched</th>
              <td>
                {state.match ? (
                  <>
                    “{state.match.trackName}” – {state.match.artistName}{" "}
                    <span className="muted mono">#{state.match.lrclibId}</span>
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
            </tr>
            <tr>
              <th>Strategy / score</th>
              <td className="mono">
                {state.match
                  ? `${state.match.strategy} · ${state.match.score.toFixed(2)} · from ${state.match.source}`
                  : "—"}
              </td>
            </tr>
            <tr>
              <th>Lyrics type</th>
              <td>
                {lyricsType(state.lyrics)}
                {scriptInfo(state.lyrics, romanize) && (
                  <span className="muted"> · {scriptInfo(state.lyrics, romanize)}</span>
                )}
              </td>
            </tr>
            <tr>
              <th>Video vs lyrics length</th>
              <td>
                {gap === null ? (
                  <span className="muted">—</span>
                ) : Math.abs(gap) < NOTABLE_GAP_SEC ? (
                  "same length"
                ) : (
                  `video is ${Math.abs(gap)} s ${gap > 0 ? "longer" : "shorter"}`
                )}
              </td>
            </tr>
          </tbody>
        </table>
      )}

      {t && gap !== null && shouldSuggestOffset(videoSec, lyricsSec) && (
        <div className="hint">
          <strong>Video is longer than the song — adjust offset?</strong>{" "}
          <span className="muted">
            It is {gap} s longer, probably an intro. Press Ctrl+Alt+S when the singing starts
            {synced ? ", or shift by the whole gap:" : "."}
          </span>{" "}
          {synced && <button onClick={() => setOffset(gap * 1000)}>Shift lyrics +{gap} s</button>}
        </div>
      )}

      {t && (
        <div className="offset">
          <label>
            <span>
              Offset for this {what}: <strong className="mono">{formatOffset(offsetMs)}</strong>
              {Math.abs(offsetMs) > SLIDER_LIMIT_MS && (
                <span className="muted"> (beyond the slider range, set by hotkey)</span>
              )}
            </span>
            <input
              type="range"
              min={-SLIDER_LIMIT_MS}
              max={SLIDER_LIMIT_MS}
              step={SLIDER_STEP_MS}
              value={sliderValue}
              onChange={(e) => setOffset(Number(e.target.value))}
            />
          </label>
          <div className="row scale">
            <span className="muted">−5 s (earlier)</span>
            <button disabled={offsetMs === 0} onClick={() => setOffset(0)}>
              Reset
            </button>
            <span className="muted">+5 s (later)</span>
          </div>
        </div>
      )}
      {synced && (
        <p className="muted">
          Lyrics early because the video has an intro? Press <strong>Ctrl+Alt+S</strong> when the
          singing starts. Fine-tune with Ctrl+Alt+↑/↓ (0.25 s) or Ctrl+Alt+Shift+↑/↓ (5 s). The
          offset is saved for this {what}.
        </p>
      )}
      <div className="row">
        <button
          disabled={!t || !engine}
          title="Search LRCLIB and pick the right lyrics (Ctrl+Alt+W)"
          onClick={() => setDialogOpen(true)}
        >
          Wrong lyrics?
        </button>
        {state.status === "suppressed" && engine && (
          <button onClick={() => engine.setSuppressed(false).catch(console.error)}>
            Look for lyrics again
          </button>
        )}
        <span className="muted">Ctrl+Alt+W</span>
      </div>
      {dialogOpen && t && engine && (
        <WrongLyricsDialog
          key={t.key}
          engine={engine}
          track={t}
          currentId={state.match?.lrclibId ?? null}
          suppressed={state.status === "suppressed"}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </section>
  );
}
