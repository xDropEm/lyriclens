/**
 * Watches media-session updates, detects track changes and runs one lookup per change.
 *
 * - A new track key clears the overlay ("searching…") and schedules a lookup after a
 *   short settle delay, so metadata that trickles in (title first, duration later) or a
 *   quick skip through several tracks costs no requests.
 * - Flapping: if the previous key comes back within `flapMs`, its finished result is
 *   restored without a new lookup.
 * - A track change cancels the in-flight lookup; its result is discarded.
 */
import { LookupCancelledError } from "./resolve.js";
import { toOverlayLyrics, type LookupOutcome, type LookupSource } from "./lookup.js";
import type { NowPlaying } from "./nowPlaying.js";
import type { OverlayLyrics } from "./overlay.js";
import { trackFromNowPlaying, type TrackInfo } from "./track.js";
import type { AbortSignalLike } from "./lrclib.js";

export type TrackStatus = "idle" | "searching" | "found" | "not-found" | "error";

export interface TrackMatch {
  lrclibId: number;
  trackName: string;
  artistName: string;
  /** Length of the matched LRCLIB track (seconds). */
  durationSec: number;
  strategy: string;
  score: number;
  source: LookupSource;
}

export interface TrackState {
  track: TrackInfo | null;
  status: TrackStatus;
  lyrics: OverlayLyrics;
  match: TrackMatch | null;
  error: string | null;
}

export const IDLE_STATE: TrackState = {
  track: null,
  status: "idle",
  lyrics: { kind: "idle" },
  match: null,
  error: null,
};

interface Timers {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TrackControllerOptions {
  lookup: (track: TrackInfo, signal: AbortSignalLike) => Promise<LookupOutcome>;
  onChange: (state: TrackState) => void;
  now?: () => number;
  /** Delay before starting a lookup after a track change. Default 400 ms. */
  settleMs?: number;
  /** A key that comes back within this window is restored without a lookup. Default 2 s. */
  flapMs?: number;
  timers?: Timers;
}

export interface TrackController {
  update(np: NowPlaying | null): void;
  getState(): TrackState;
  dispose(): void;
}

function isFinal(status: TrackStatus): boolean {
  return status === "found" || status === "not-found";
}

const defaultTimers = globalThis as unknown as Timers;

export function createTrackController(options: TrackControllerOptions): TrackController {
  const now = options.now ?? (() => Date.now());
  const settleMs = options.settleMs ?? 400;
  const flapMs = options.flapMs ?? 2_000;
  const timers = options.timers ?? defaultTimers;

  let state: TrackState = IDLE_STATE;
  let previous: { key: string; state: TrackState; leftAt: number } | null = null;
  let pending: { signal: { aborted: boolean }; timer: unknown } | null = null;
  let disposed = false;

  function set(next: TrackState) {
    state = next;
    if (!disposed) options.onChange(next);
  }

  function cancelPending() {
    if (!pending) return;
    pending.signal.aborted = true;
    timers.clearTimeout(pending.timer);
    pending = null;
  }

  function apply(track: TrackInfo, outcome: LookupOutcome) {
    if (outcome.status === "found") {
      const { entry } = outcome;
      set({
        track,
        status: "found",
        lyrics: toOverlayLyrics(entry, track.durationSec),
        match: {
          lrclibId: entry.lrclibId,
          trackName: entry.trackName,
          artistName: entry.artistName,
          durationSec: entry.durationSec,
          strategy: entry.strategy,
          score: entry.score,
          source: outcome.source,
        },
        error: null,
      });
    } else {
      set({
        track,
        status: "not-found",
        lyrics: { kind: "not-found", query: track.query },
        match: null,
        error: null,
      });
    }
  }

  function start(track: TrackInfo) {
    const signal = { aborted: false };
    const timer = timers.setTimeout(() => {
      if (signal.aborted) return;
      options
        .lookup(track, signal)
        .then((outcome) => {
          if (signal.aborted || disposed) return;
          pending = null;
          apply(track, outcome);
        })
        .catch((err: unknown) => {
          if (signal.aborted || disposed || err instanceof LookupCancelledError) return;
          pending = null;
          const message = err instanceof Error ? err.message : String(err);
          set({
            track,
            status: "error",
            lyrics: { kind: "error", message },
            match: null,
            error: message,
          });
        });
    }, settleMs);
    pending = { signal, timer };
  }

  return {
    update(np) {
      if (disposed) return;
      const track = trackFromNowPlaying(np);
      const key = track?.key ?? null;
      const currentKey = state.track?.key ?? null;
      if (key === currentKey) return;

      const t = now();
      const earlier = previous;
      previous = currentKey === null ? previous : { key: currentKey, state, leftAt: t };
      cancelPending();

      if (track === null) {
        set(IDLE_STATE);
        return;
      }

      if (
        earlier &&
        earlier.key === track.key &&
        t - earlier.leftAt <= flapMs &&
        isFinal(earlier.state.status)
      ) {
        set(earlier.state);
        return;
      }

      set({
        track,
        status: "searching",
        lyrics: { kind: "searching", query: track.query },
        match: null,
        error: null,
      });
      start(track);
    },

    getState: () => state,

    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
