/**
 * Live lyrics engine (runs in the main window):
 *   media session (`now-playing`) + extension (`extension-playback`)
 *     → source arbiter → track controller → cache / LRCLIB → overlay events.
 * Also turns the active source's playback into clock snapshots for the overlay, hides
 * lyrics during ads, keeps a per-song offset and applies user corrections ("Wrong
 * lyrics?", "No lyrics for this one").
 */
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { info, warn } from "@tauri-apps/plugin-log";
import {
  IDLE_STATE,
  NO_SOURCE,
  createClock,
  createLrclibClient,
  createSourceArbiter,
  createTrackController,
  lookupTrack,
  snapshotFromNowPlaying,
  snapshotFromPlayback,
  trackFromNowPlaying,
  trackFromPlayback,
  type AppSettings,
  type LrclibClient,
  type LrclibTrack,
  type LyricsCache,
  type NowPlaying,
  type OverlayLyrics,
  type OverlaySettings,
  type PlaybackSnapshot,
  type PlaybackUpdate,
  type SearchParams,
  type SourceArbiter,
  type SourceChoice,
  type TabEntry,
  type TrackController,
  type TrackInfo,
  type TrackState,
} from "@lyriclens/core";
import { AppCommands, AppEvents, Commands, LyricsEvents, OverlayEvents } from "../events";
import { ExtensionEvents, type PlaybackEvent, type TabGoneEvent } from "../control/extensionTypes";
import { SqliteLyricsCache, type CorrectionStore, type OffsetStore } from "./cache";

export interface EngineView {
  /** Latest media session (whether or not it is the active source). */
  nowPlaying: NowPlaying | null;
  /** Which source the lyrics follow (debounced). */
  source: SourceChoice;
  /** The active extension tab, when `source` is the extension. */
  sourceTab: TabEntry | null;
  /** An ad is playing in the active tab: lyrics hidden, clock paused. */
  isAd: boolean;
  /** "Pause lyrics" (tray / hotkey): the overlay shows nothing. */
  paused: boolean;
  track: TrackState;
  offsetMs: number;
  cacheError: string | null;
  /** OverlaySettings.romanize */
  romanize: boolean;
}

type Listener = (view: EngineView) => void;
type Store = LyricsCache & OffsetStore & CorrectionStore;

/** Re-evaluate the arbiter this often, so staleness and the debounce take effect. */
const TICK_MS = 250;

const log = (message: string) => void info(message).catch(() => undefined);
const logWarn = (message: string) => void warn(message).catch(() => undefined);

/** Used when the database cannot be opened: lookups still work, nothing is cached. */
const NO_CACHE: Store = {
  getManualMatch: () => Promise.resolve(null),
  getLyrics: () => Promise.resolve(null),
  putLyrics: () => Promise.resolve(),
  getNotFound: () => Promise.resolve(null),
  putNotFound: () => Promise.resolve(),
  getOffset: () => Promise.resolve(null),
  setOffset: () => Promise.resolve(),
  setManualMatch: () => Promise.reject(new Error("the lyrics database is unavailable")),
  isSuppressed: () => Promise.resolve(false),
  setSuppressed: () => Promise.reject(new Error("the lyrics database is unavailable")),
};

function describeMatch(s: TrackState): string {
  if (s.status !== "found" || !s.match) return s.status;
  const m = s.match;
  return `found "${m.trackName}" by ${m.artistName} via ${m.strategy} (score ${m.score.toFixed(2)}, ${m.source})`;
}

function describeSource(source: SourceChoice, tab: TabEntry | null, np: NowPlaying | null) {
  if (source.kind === "extension") return `extension (tab ${tab?.update.tabId ?? "?"})`;
  if (source.kind === "media-session") return `media session (${np?.sourceAppId ?? "?"})`;
  return "none";
}

export const INITIAL_VIEW: EngineView = {
  nowPlaying: null,
  source: NO_SOURCE,
  sourceTab: null,
  isAd: false,
  paused: false,
  track: IDLE_STATE,
  offsetMs: 0,
  cacheError: null,
  romanize: true,
};

export class LyricsEngine {
  private view: EngineView = INITIAL_VIEW;
  private readonly listeners = new Set<Listener>();
  private readonly unlisteners: (() => void)[] = [];
  private readonly client: LrclibClient;
  private readonly controller: TrackController;
  private readonly arbiter: SourceArbiter = createSourceArbiter();
  private readonly clock = createClock();
  private readonly cache: Promise<Store>;
  /** The real database, for the Settings page (null when it could not be opened). */
  private readonly db: Promise<SqliteLyricsCache | null>;
  /** AppSettings.extensionEnabled: ignore extension updates when off. */
  private extensionEnabled = true;
  private lastSnapshot: PlaybackSnapshot | null = null;
  /** The playback input last turned into a snapshot (to feed each update only once). */
  private lastFed: NowPlaying | PlaybackUpdate | null = null;
  /** Offset we applied (or saved) for the current track key; avoids save loops. */
  private appliedOffset: { key: string | null; offsetMs: number } = { key: null, offsetMs: 0 };
  private live = true;
  /** Mirrors OverlaySettings.romanize: prefer romanized LRCLIB uploads when looking up. */
  private preferLatin = true;
  private disposed = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    this.client = createLrclibClient({ fetch: tauriFetch });

    this.db = SqliteLyricsCache.open().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      logWarn(`lyrics cache unavailable, continuing without it: ${message}`);
      this.patch({ cacheError: message });
      return null;
    });
    this.cache = this.db.then((db) => db ?? NO_CACHE);

    this.controller = createTrackController({
      lookup: async (track, signal) => {
        log(`lyrics: looking up "${track.query}" (key ${track.key})`);
        return lookupTrack(track, {
          cache: await this.cache,
          client: this.client,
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
      keep(listen<PlaybackEvent>(ExtensionEvents.playback, (e) => this.onPlayback(e.payload))),
      keep(listen<TabGoneEvent>(ExtensionEvents.tabGone, (e) => this.onTabGone(e.payload))),
      keep(listen(OverlayEvents.ready, () => this.resendToOverlay())),
      keep(listen<AppSettings>(AppEvents.settings, (e) => this.onAppSettings(e.payload))),
      keep(listen<boolean>(LyricsEvents.paused, (e) => this.setPaused(e.payload))),
      keep(listen<OverlaySettings>(OverlayEvents.settings, (e) => this.onSettings(e.payload))),
    ]);

    const [np, settings, app, paused] = await Promise.all([
      invoke<NowPlaying | null>("get_now_playing"),
      invoke<OverlaySettings>(Commands.getOverlaySettings),
      invoke<AppSettings>(AppCommands.getSettings),
      invoke<boolean>(AppCommands.getPaused),
    ]);
    if (this.disposed) return;
    this.onAppSettings(app);
    this.setPaused(paused);
    this.preferLatin = settings.romanize;
    this.patch({ offsetMs: settings.offsetMs, romanize: settings.romanize });
    this.onNowPlaying(np);
    this.timer = setInterval(() => this.evaluate(), TICK_MS);
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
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
  // Corrections ("Wrong lyrics?")

  /** The lyrics database for cache management (null when it is unavailable). */
  database(): Promise<SqliteLyricsCache | null> {
    return this.db;
  }

  /** LRCLIB search for the dialog. */
  search(params: SearchParams): Promise<LrclibTrack[]> {
    return this.client.search(params);
  }

  /** Uses this LRCLIB record for the current track from now on, and reloads. */
  async chooseMatch(lrclibId: number): Promise<void> {
    const key = this.currentKey();
    if (key === null) throw new Error("nothing is playing");
    const cache = await this.cache;
    await cache.setManualMatch(key, lrclibId);
    await cache.setSuppressed(key, false, Date.now());
    log(`lyrics: manual match ${lrclibId} saved for ${key}`);
    this.reloadIfStill(key);
  }

  /** "No lyrics for this one" (or undo it): stops / resumes lookups for this key. */
  async setSuppressed(suppressed: boolean): Promise<void> {
    const key = this.currentKey();
    if (key === null) throw new Error("nothing is playing");
    await (await this.cache).setSuppressed(key, suppressed, Date.now());
    log(`lyrics: ${suppressed ? "suppressed" : "unsuppressed"} ${key}`);
    this.reloadIfStill(key);
  }

  currentTrack(): TrackInfo | null {
    return this.view.track.track;
  }

  private currentKey(): string | null {
    return this.view.track.track?.key ?? null;
  }

  private reloadIfStill(key: string) {
    if (this.currentKey() === key && !this.disposed) this.controller.reload();
  }

  // -------------------------------------------------------------------------

  private patch(p: Partial<EngineView>) {
    this.view = { ...this.view, ...p };
    this.listeners.forEach((l) => l(this.view));
  }

  private onNowPlaying(np: NowPlaying | null) {
    if (this.disposed) return;
    this.arbiter.updateMedia(np, Date.now());
    this.patch({ nowPlaying: np });
    this.evaluate();
  }

  private onPlayback(e: PlaybackEvent) {
    if (this.disposed || !this.extensionEnabled) return;
    this.arbiter.updateTab(e.clientId, e.update, Date.now());
    this.evaluate();
  }

  private onAppSettings(s: AppSettings) {
    if (this.extensionEnabled === s.extensionEnabled) return;
    this.extensionEnabled = s.extensionEnabled;
    log(`source: browser extension ${s.extensionEnabled ? "enabled" : "disabled"}`);
    if (!s.extensionEnabled) this.arbiter.clearTabs();
    this.evaluate();
  }

  private onTabGone(e: TabGoneEvent) {
    if (this.disposed) return;
    if (e.tabId === null) this.arbiter.removeClient(e.clientId);
    else this.arbiter.removeTab(e.clientId, e.tabId);
    this.evaluate();
  }

  /** Picks the source, updates the track and feeds the clock. */
  private evaluate() {
    if (this.disposed) return;
    const now = Date.now();
    const { active, changed } = this.arbiter.evaluate(now);
    if (changed) {
      log(`source: → ${describeSource(active, this.arbiter.activeTab(), this.view.nowPlaying)}`);
    }

    let input: NowPlaying | PlaybackUpdate | null = null;
    let track: TrackInfo | null = null;
    let snapshot: PlaybackSnapshot | null = null;
    let isAd = false;
    const tab = this.arbiter.activeTab();

    if (active.kind === "extension" && tab) {
      input = tab.update;
      isAd = tab.update.isAd;
      track = trackFromPlayback(tab.update);
      snapshot = snapshotFromPlayback(tab.update, now);
    } else if (active.kind === "media-session") {
      const np = this.arbiter.inputs().media?.np ?? null;
      input = np;
      track = trackFromNowPlaying(np);
      snapshot = np ? snapshotFromNowPlaying(np, now) : null;
    }

    // An ad is never a new track: keep the current one (and its lookup) as it is.
    if (!isAd) this.controller.setTrack(track);
    this.setAd(isAd);

    if (input !== this.lastFed || changed) {
      this.lastFed = input;
      if (snapshot) this.feed(snapshot, now);
      this.patch({ source: active, sourceTab: tab });
    }
  }

  private feed(snapshot: PlaybackSnapshot, now: number) {
    const result = this.clock.update(snapshot, now);
    if (import.meta.env.DEV && result.driftMs !== null && Math.abs(result.driftMs) >= 300) {
      log(
        `sync: drift ${result.driftMs >= 0 ? "+" : ""}${result.driftMs.toFixed(0)} ms → ${result.action} ` +
          `(pos ${snapshot.positionMs.toFixed(0)} ms, rate ${snapshot.rate})`,
      );
    }
    this.lastSnapshot = snapshot;
    if (this.live) emit(OverlayEvents.playback, snapshot).catch(console.error);
  }

  /** What the overlay shows: nothing while paused, "Ad" during ads, else the lyrics. */
  private overlayLyrics(): OverlayLyrics {
    if (this.view.paused) return { kind: "idle" };
    if (this.view.isAd) return { kind: "ad" };
    return this.view.track.lyrics;
  }

  private setAd(isAd: boolean) {
    if (this.view.isAd === isAd) return;
    this.patch({ isAd });
    log(isAd ? "source: ad playing, lyrics hidden" : "source: ad finished");
    if (this.live) emit(OverlayEvents.lyrics, this.overlayLyrics()).catch(console.error);
  }

  private setPaused(paused: boolean) {
    if (this.view.paused === paused) return;
    this.patch({ paused });
    if (this.live) emit(OverlayEvents.lyrics, this.overlayLyrics()).catch(console.error);
  }

  private onTrackState(state: TrackState) {
    const prevKey = this.view.track.track?.key ?? null;
    const key = state.track?.key ?? null;
    this.patch({ track: state });
    if (this.live && !this.view.isAd && !this.view.paused) {
      emit(OverlayEvents.lyrics, state.lyrics).catch(console.error);
    }

    if (key !== prevKey) {
      this.clock.reset();
      this.lastFed = null; // feed the new track's position on the next evaluation
      void this.applyOffsetFor(key);
    }
    if (state.status !== "searching" && state.status !== "idle") {
      log(`lyrics: ${state.track?.query ?? "?"} (${key ?? "-"}) → ${describeMatch(state)}`);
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
    emit(OverlayEvents.lyrics, this.overlayLyrics()).catch(console.error);
    if (this.lastSnapshot) emit(OverlayEvents.playback, this.lastSnapshot).catch(console.error);
  }
}
