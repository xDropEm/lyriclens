/**
 * Live lyrics engine (runs in the main window):
 *   media session (`now-playing`) → track controller → cache / LRCLIB → overlay events.
 * Also turns media-session timelines into clock snapshots for the overlay and keeps a
 * per-song offset in the cache database.
 */
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { info, warn } from "@tauri-apps/plugin-log";
import {
  IDLE_STATE,
  createClock,
  createLrclibClient,
  createTrackController,
  lookupTrack,
  snapshotFromNowPlaying,
  type LyricsCache,
  type NowPlaying,
  type OverlaySettings,
  type PlaybackSnapshot,
  type TrackController,
  type TrackState,
} from "@lyriclens/core";
import { Commands, OverlayEvents } from "../events";
import { SqliteLyricsCache, type OffsetStore } from "./cache";

export interface EngineView {
  nowPlaying: NowPlaying | null;
  track: TrackState;
  offsetMs: number;
  cacheError: string | null;
  /** OverlaySettings.romanize */
  romanize: boolean;
}

type Listener = (view: EngineView) => void;

const log = (message: string) => void info(message).catch(() => undefined);
const logWarn = (message: string) => void warn(message).catch(() => undefined);

/** Used when the database cannot be opened: lookups still work, nothing is cached. */
const NO_CACHE: LyricsCache & OffsetStore = {
  getManualMatch: () => Promise.resolve(null),
  getLyrics: () => Promise.resolve(null),
  putLyrics: () => Promise.resolve(),
  getNotFound: () => Promise.resolve(null),
  putNotFound: () => Promise.resolve(),
  getOffset: () => Promise.resolve(null),
  setOffset: () => Promise.resolve(),
};

function describeMatch(s: TrackState): string {
  if (s.status !== "found" || !s.match) return s.status;
  const m = s.match;
  return `found "${m.trackName}" by ${m.artistName} via ${m.strategy} (score ${m.score.toFixed(2)}, ${m.source})`;
}

export class LyricsEngine {
  private view: EngineView = {
    nowPlaying: null,
    track: IDLE_STATE,
    offsetMs: 0,
    cacheError: null,
    romanize: true,
  };
  private readonly listeners = new Set<Listener>();
  private readonly unlisteners: (() => void)[] = [];
  private readonly controller: TrackController;
  private readonly clock = createClock();
  private readonly cache: Promise<LyricsCache & OffsetStore>;
  private lastSnapshot: PlaybackSnapshot | null = null;
  /** Offset we applied (or saved) for the current track key; avoids save loops. */
  private appliedOffset: { key: string | null; offsetMs: number } = { key: null, offsetMs: 0 };
  private live = true;
  /** Mirrors OverlaySettings.romanize: prefer romanized LRCLIB uploads when looking up. */
  private preferLatin = true;
  private disposed = false;

  constructor() {
    const client = createLrclibClient({ fetch: tauriFetch });

    this.cache = SqliteLyricsCache.open().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      logWarn(`lyrics cache unavailable, continuing without it: ${message}`);
      this.patch({ cacheError: message });
      return NO_CACHE;
    });

    this.controller = createTrackController({
      lookup: async (track, signal) => {
        log(`lyrics: looking up "${track.query}" (key ${track.key})`);
        return lookupTrack(track, {
          cache: await this.cache,
          client,
          now: () => Date.now(),
          signal,
          warn: logWarn,
          preferLatin: this.preferLatin,
        });
      },
      onChange: (state) => this.onTrackState(state),
    });
  }

  async start(): Promise<void> {
    const keep = async (p: Promise<() => void>) => {
      const unlisten = await p;
      if (this.disposed) unlisten();
      else this.unlisteners.push(unlisten);
    };

    await Promise.all([
      keep(listen<NowPlaying | null>("now-playing", (e) => this.onNowPlaying(e.payload))),
      keep(listen(OverlayEvents.ready, () => this.resendToOverlay())),
      keep(listen<OverlaySettings>(OverlayEvents.settings, (e) => this.onSettings(e.payload))),
    ]);

    const [np, settings] = await Promise.all([
      invoke<NowPlaying | null>("get_now_playing"),
      invoke<OverlaySettings>(Commands.getOverlaySettings),
    ]);
    if (this.disposed) return;
    this.preferLatin = settings.romanize;
    this.patch({ offsetMs: settings.offsetMs, romanize: settings.romanize });
    this.onNowPlaying(np);
  }

  dispose(): void {
    this.disposed = true;
    this.controller.dispose();
    this.unlisteners.splice(0).forEach((u) => u());
    this.listeners.clear();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.view);
    return () => this.listeners.delete(listener);
  }

  /** In "simulated" mode the dev SimPlayer drives the overlay instead. */
  setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    if (live) this.resendToOverlay();
  }

  // -------------------------------------------------------------------------

  private patch(p: Partial<EngineView>) {
    this.view = { ...this.view, ...p };
    this.listeners.forEach((l) => l(this.view));
  }

  private onNowPlaying(np: NowPlaying | null) {
    if (this.disposed) return;
    this.patch({ nowPlaying: np });
    this.controller.update(np);

    if (!np) return;
    const now = Date.now();
    const snapshot = snapshotFromNowPlaying(np, now);
    if (!snapshot) return;
    // Re-sync on every media-session change (play / pause / seek / timeline update).
    const result = this.clock.update(snapshot, now);
    if (import.meta.env.DEV && result.driftMs !== null) {
      log(
        `sync: drift ${result.driftMs >= 0 ? "+" : ""}${result.driftMs.toFixed(0)} ms → ${result.action} ` +
          `(status ${np.playbackStatus}, pos ${snapshot.positionMs} ms)`,
      );
    }
    this.lastSnapshot = snapshot;
    if (this.live) emit(OverlayEvents.playback, snapshot).catch(console.error);
  }

  private onTrackState(state: TrackState) {
    const prevKey = this.view.track.track?.key ?? null;
    const key = state.track?.key ?? null;
    this.patch({ track: state });
    if (this.live) emit(OverlayEvents.lyrics, state.lyrics).catch(console.error);

    if (key !== prevKey) {
      this.clock.reset();
      void this.applyOffsetFor(key);
    }
    if (state.status !== "searching" && state.status !== "idle") {
      log(`lyrics: ${state.track?.query ?? "?"} → ${describeMatch(state)}`);
    }
  }

  private async applyOffsetFor(key: string | null) {
    const cache = await this.cache;
    let offsetMs = 0;
    if (key !== null) {
      try {
        offsetMs = (await cache.getOffset(key)) ?? 0;
      } catch (err) {
        logWarn(`reading offset failed: ${String(err)}`);
      }
    }
    // The track may have changed while we were reading.
    if ((this.view.track.track?.key ?? null) !== key || this.disposed) return;
    this.appliedOffset = { key, offsetMs };
    if (this.live && this.view.offsetMs !== offsetMs) {
      invoke(Commands.updateOverlaySettings, { patch: { offsetMs } }).catch(console.error);
    }
  }

  private onSettings(settings: OverlaySettings) {
    this.preferLatin = settings.romanize;
    this.patch({ offsetMs: settings.offsetMs, romanize: settings.romanize });
    const key = this.view.track.track?.key ?? null;
    if (!this.live || key === null || this.appliedOffset.key !== key) return;
    if (settings.offsetMs === this.appliedOffset.offsetMs) return;
    // The user changed the offset for this song (hotkey or main window): remember it.
    this.appliedOffset = { key, offsetMs: settings.offsetMs };
    void this.cache
      .then((c) => c.setOffset(key, settings.offsetMs, Date.now()))
      .catch((err: unknown) => logWarn(`saving offset failed: ${String(err)}`));
  }

  private resendToOverlay() {
    if (!this.live) return;
    emit(OverlayEvents.lyrics, this.view.track.lyrics).catch(console.error);
    if (this.lastSnapshot) emit(OverlayEvents.playback, this.lastSnapshot).catch(console.error);
  }
}
