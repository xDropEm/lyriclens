import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LrclibTrack, TrackInfo } from "@lyriclens/core";
import type { LyricsEngine } from "../engine/engine";

interface Props {
  engine: LyricsEngine;
  track: TrackInfo;
  /** LRCLIB id currently shown, highlighted in the results. */
  currentId: number | null;
  suppressed: boolean;
  onClose: () => void;
}

function mmss(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Results closer than this to the video length are marked as a likely fit. */
const CLOSE_DURATION_SEC = 3;

/**
 * "Wrong lyrics?": search LRCLIB (pre-filled with the cleaned title / artist), pick the
 * right record (saved as a manual match for this track key), or say there are no lyrics.
 */
export function WrongLyricsDialog({ engine, track, currentId, suppressed, onClose }: Props) {
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist ?? "");
  const [results, setResults] = useState<LrclibTrack[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  const search = (t: string, a: string) => {
    const trackName = t.trim();
    if (trackName === "") return;
    const seq = ++searchSeq.current;
    setBusy(true);
    setError(null);
    const params = a.trim() === "" ? { trackName } : { trackName, artistName: a.trim() };
    engine
      .search(params)
      .then(async (found) => {
        // Nothing for title + artist (the cleaned artist may be a label): try free text.
        if (found.length === 0) found = await engine.search({ q: `${trackName} ${a}`.trim() });
        if (seq === searchSeq.current) setResults(found);
      })
      .catch((e: unknown) => seq === searchSeq.current && setError(String(e)))
      .finally(() => seq === searchSeq.current && setBusy(false));
  };

  // Search once with the pre-filled values when the dialog opens.
  useEffect(() => {
    search(track.title, track.artist ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    search(title, artist);
  };

  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    fn()
      .then(onClose)
      .catch((e: unknown) => {
        setError(String(e));
        setBusy(false);
      });
  };

  return (
    <dialog ref={dialog} className="wrong-lyrics" onClose={onClose}>
      <h2>Wrong lyrics?</h2>
      <p className="muted">
        Pick the right song for <strong>{track.rawTitle}</strong>
        {track.durationSec !== null && ` (${mmss(track.durationSec)})`}. Your choice is remembered
        for this {track.origin === "extension" ? "video" : "track"}.
      </p>
      <form className="row" onSubmit={onSubmit}>
        <input
          aria-label="Track"
          placeholder="Track"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          aria-label="Artist"
          placeholder="Artist (optional)"
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
        <button type="submit" disabled={busy || title.trim() === ""}>
          Search
        </button>
      </form>
      {error && <p className="error">{error}</p>}

      <div className="results">
        {results === null ? (
          <p className="muted">{busy ? "Searching LRCLIB…" : ""}</p>
        ) : results.length === 0 ? (
          <p className="muted">No results on LRCLIB. Try a shorter title or no artist.</p>
        ) : (
          <table className="list">
            <thead>
              <tr>
                <th>Track</th>
                <th>Artist</th>
                <th>Album</th>
                <th>Duration</th>
                <th>Synced</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {results.map((r) => {
                const close =
                  track.durationSec !== null &&
                  Math.abs(r.duration - track.durationSec) <= CLOSE_DURATION_SEC;
                return (
                  <tr key={r.id} className={r.id === currentId ? "current" : undefined}>
                    <td>{r.trackName}</td>
                    <td>{r.artistName}</td>
                    <td>{r.albumName || <span className="muted">—</span>}</td>
                    <td className={`mono${close ? " good" : ""}`}>{mmss(r.duration)}</td>
                    <td>{r.syncedLyrics ? "yes" : r.instrumental ? "instrumental" : "no"}</td>
                    <td>
                      {r.id === currentId ? (
                        <span className="muted">current</span>
                      ) : (
                        <button disabled={busy} onClick={() => act(() => engine.chooseMatch(r.id))}>
                          Use this
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="row end">
        {suppressed ? (
          <button disabled={busy} onClick={() => act(() => engine.setSuppressed(false))}>
            Look for lyrics again
          </button>
        ) : (
          <button disabled={busy} onClick={() => act(() => engine.setSuppressed(true))}>
            No lyrics for this one
          </button>
        )}
        <button onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
    </dialog>
  );
}
