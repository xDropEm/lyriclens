import { invoke } from "@tauri-apps/api/core";
import {
  durationGapSec,
  formatOffset,
  lyricsScript,
  type OverlayLyrics,
  type Script,
} from "@lyriclens/core";
import type { EngineView } from "../engine/engine";
import { Commands } from "../events";

/** Gaps smaller than this are normal rounding / fade differences. */
const NOTABLE_GAP_SEC = 3;

function setOffset(offsetMs: number) {
  invoke(Commands.updateOverlaySettings, { patch: { offsetMs } }).catch(console.error);
}

const STATUS_LABEL: Record<EngineView["track"]["status"], string> = {
  idle: "Nothing playing",
  searching: "Searching…",
  found: "Found",
  "not-found": "No lyrics found",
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

/** The main window's view of what is playing and how its lyrics were matched. */
export function NowPlayingPanel({ view }: { view: EngineView }) {
  const { nowPlaying: np, track: state, offsetMs, cacheError, romanize } = view;
  const t = state.track;
  const gap = durationGapSec(t?.durationSec ?? null, state.match?.durationSec ?? null);
  const synced = state.lyrics.kind === "synced";

  return (
    <section className="panel now-playing">
      <h2>Now playing</h2>
      {cacheError && <p className="error">Lyrics cache unavailable: {cacheError}</p>}
      {!np || !t ? (
        <p className="muted">
          Nothing playing. Start a song in Chrome / Edge (YouTube, YouTube Music) or Spotify.
        </p>
      ) : (
        <table className="kv">
          <tbody>
            <tr>
              <th>Source app</th>
              <td className="mono">{np.sourceAppId || "(unknown)"}</td>
            </tr>
            <tr>
              <th>Raw title</th>
              <td>{t.rawTitle}</td>
            </tr>
            <tr>
              <th>Raw artist / channel</th>
              <td>{t.rawArtist || <span className="muted">(empty)</span>}</td>
            </tr>
            <tr>
              <th>{t.titleCleaned ? "Cleaned title" : "Title (as reported)"}</th>
              <td>
                <strong>{t.title}</strong>
              </td>
            </tr>
            <tr>
              <th>{t.titleCleaned ? "Cleaned artist" : "Artist"}</th>
              <td>
                {t.artist ?? <span className="muted">unknown (title + duration search)</span>}
              </td>
            </tr>
            <tr>
              <th>Duration</th>
              <td>{t.durationSec === null ? "unknown" : `${t.durationSec} s`}</td>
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
                  <>
                    video is {Math.abs(gap)} s {gap > 0 ? "longer" : "shorter"}
                    {gap > 0 && synced && (
                      <>
                        {" "}
                        <button onClick={() => setOffset(gap * 1000)}>
                          Shift lyrics +{gap} s (intro)
                        </button>
                      </>
                    )}
                  </>
                )}
              </td>
            </tr>
            <tr>
              <th>Offset (this song)</th>
              <td className="mono">
                {formatOffset(offsetMs)}{" "}
                {offsetMs !== 0 && <button onClick={() => setOffset(0)}>Reset</button>}
              </td>
            </tr>
          </tbody>
        </table>
      )}
      {synced && (
        <p className="muted">
          Lyrics early because the video has an intro? Press <strong>Ctrl+Alt+S</strong> when the
          singing starts. Fine-tune with Ctrl+Alt+↑/↓ (0.25 s) or Ctrl+Alt+Shift+↑/↓ (5 s). The
          offset is saved for this song.
        </p>
      )}
      <div className="row">
        <button disabled title="Coming soon: pick the right LRCLIB match">
          Wrong lyrics?
        </button>
      </div>
    </section>
  );
}
