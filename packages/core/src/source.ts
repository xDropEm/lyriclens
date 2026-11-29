/**
 * Source arbiter: decides whether the lyrics follow the browser extension (exact YouTube
 * playback) or the Windows media session (Spotify, other players, browsers without the
 * extension).
 *
 * Rules (see docs/decisions.md):
 * 1. A tab is *live* when its last update arrived less than `staleMs` (3 s) ago.
 * 2. If any live tab is playing (an ad counts as playing), follow the extension. Among
 *    playing tabs pick the one whose most recent play event is newest.
 * 3. Otherwise, if the media session is playing something other than a live tab (e.g.
 *    Spotify, or another browser tab), follow the media session.
 * 4. Otherwise (nothing playing) stay with whichever played most recently: a paused
 *    live tab or the paused media session.
 * 5. No live tab: the media session if there is one, else nothing.
 *
 * Switches are debounced (`debounceMs`, 500 ms): a new choice must hold that long before
 * it becomes active, so the overlay does not flicker. The first choice after "none" is
 * immediate.
 *
 * Everything is pure: time is passed in, there are no timers. The engine calls
 * `evaluate(now)` on every input and on a short interval.
 */
import { normalizeForMatch } from "./match.js";
import type { NowPlaying } from "./nowPlaying.js";
import { STALE_AFTER_MS, type PlaybackUpdate } from "./protocol.js";
import { isBrowserSource } from "./track.js";

export const SOURCE_DEBOUNCE_MS = 500;

export interface TabEntry {
  /** `${clientId}:${tabId}`, unique across browsers/extensions. */
  key: string;
  update: PlaybackUpdate;
  /** Desktop clock when the update arrived. */
  receivedAtMs: number;
  /** When this tab last started playing (paused → playing, or a new video playing). */
  lastPlayAtMs: number | null;
}

export interface MediaEntry {
  np: NowPlaying;
  receivedAtMs: number;
  /** When the media session last started playing. */
  lastPlayAtMs: number | null;
}

export type SourceChoice =
  { kind: "extension"; tabKey: string } | { kind: "media-session" } | { kind: "none" };

export const NO_SOURCE: SourceChoice = { kind: "none" };

export interface ArbiterInputs {
  media: MediaEntry | null;
  tabs: readonly TabEntry[];
}

export interface ArbiterOptions {
  staleMs?: number;
  debounceMs?: number;
}

export function tabKey(clientId: number, tabId: number): string {
  return `${clientId}:${tabId}`;
}

export function sameChoice(a: SourceChoice, b: SourceChoice): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "extension" || (b.kind === "extension" && a.tabKey === b.tabKey);
}

export function isTabLive(tab: TabEntry, nowMs: number, staleMs = STALE_AFTER_MS): boolean {
  return nowMs - tab.receivedAtMs < staleMs;
}

function isTabPlaying(tab: TabEntry): boolean {
  return !tab.update.paused;
}

/** Newest play event first; ties broken by the newest update. */
function byRecentPlay(a: TabEntry, b: TabEntry): number {
  return (
    (b.lastPlayAtMs ?? -Infinity) - (a.lastPlayAtMs ?? -Infinity) || b.receivedAtMs - a.receivedAtMs
  );
}

/**
 * True when the media session is (probably) reporting one of the extension's tabs:
 * a browser session whose title is a live tab's video title.
 */
function mediaIsATab(media: MediaEntry, live: readonly TabEntry[]): boolean {
  if (!isBrowserSource(media.np.sourceAppId)) return false;
  const title = normalizeForMatch(media.np.title);
  if (title === "") return false;
  return live.some((t) => {
    const candidates = [t.update.title, t.update.cleanMeta?.title ?? ""];
    return candidates.some((c) => c !== "" && normalizeForMatch(c) === title);
  });
}

/** The undebounced choice for the current inputs. */
export function chooseSource(
  inputs: ArbiterInputs,
  nowMs: number,
  staleMs = STALE_AFTER_MS,
): SourceChoice {
  const live = inputs.tabs.filter((t) => isTabLive(t, nowMs, staleMs));
  const playing = live.filter(isTabPlaying).sort(byRecentPlay);
  const first = playing[0];
  if (first) return { kind: "extension", tabKey: first.key };

  const media = inputs.media;
  if (media && media.np.playbackStatus === "playing" && !mediaIsATab(media, live)) {
    return { kind: "media-session" };
  }

  const pausedTab = [...live].sort(byRecentPlay)[0];
  if (pausedTab) {
    // Nothing plays: keep whichever played last (paused lyrics stay on screen).
    const tabPlay = pausedTab.lastPlayAtMs ?? -Infinity;
    const mediaPlay = media?.lastPlayAtMs ?? -Infinity;
    if (media && !mediaIsATab(media, live) && mediaPlay > tabPlay) {
      return { kind: "media-session" };
    }
    return { kind: "extension", tabKey: pausedTab.key };
  }

  return media ? { kind: "media-session" } : NO_SOURCE;
}

export interface ArbiterResult {
  active: SourceChoice;
  /** True when `active` changed in this call. */
  changed: boolean;
}

export interface SourceArbiter {
  updateMedia(np: NowPlaying | null, nowMs: number): void;
  updateTab(clientId: number, update: PlaybackUpdate, nowMs: number): void;
  removeTab(clientId: number, tabId: number): void;
  /** A client (browser) disconnected: drop all its tabs. */
  removeClient(clientId: number): void;
  /** The extension source was turned off: forget every tab. */
  clearTabs(): void;
  evaluate(nowMs: number): ArbiterResult;
  active(): SourceChoice;
  inputs(): ArbiterInputs;
  /** The active tab's entry, when the extension is active. */
  activeTab(): TabEntry | null;
}

export function createSourceArbiter(options: ArbiterOptions = {}): SourceArbiter {
  const staleMs = options.staleMs ?? STALE_AFTER_MS;
  const debounceMs = options.debounceMs ?? SOURCE_DEBOUNCE_MS;

  let media: MediaEntry | null = null;
  const tabs = new Map<string, TabEntry>();
  let active: SourceChoice = NO_SOURCE;
  let candidate: { choice: SourceChoice; sinceMs: number } | null = null;

  const inputs = (): ArbiterInputs => ({ media, tabs: [...tabs.values()] });

  return {
    updateMedia(np, nowMs) {
      if (!np) {
        media = null;
        return;
      }
      const playing = np.playbackStatus === "playing";
      const wasPlaying = media?.np.playbackStatus === "playing";
      const sameTitle = media !== null && media.np.title === np.title;
      const lastPlayAtMs =
        playing && (!wasPlaying || !sameTitle) ? nowMs : (media?.lastPlayAtMs ?? null);
      media = { np, receivedAtMs: nowMs, lastPlayAtMs };
    },

    updateTab(clientId, update, nowMs) {
      const key = tabKey(clientId, update.tabId);
      const prev = tabs.get(key);
      const started =
        !update.paused && (!prev || prev.update.paused || prev.update.videoId !== update.videoId);
      tabs.set(key, {
        key,
        update,
        receivedAtMs: nowMs,
        lastPlayAtMs: started ? nowMs : (prev?.lastPlayAtMs ?? null),
      });
    },

    removeTab(clientId, tabId) {
      tabs.delete(tabKey(clientId, tabId));
    },

    clearTabs() {
      tabs.clear();
    },

    removeClient(clientId) {
      for (const [key, tab] of tabs) {
        if (key === tabKey(clientId, tab.update.tabId)) tabs.delete(key);
      }
    },

    evaluate(nowMs) {
      // Forget tabs long gone so the map cannot grow without bound.
      for (const [key, tab] of tabs) {
        if (nowMs - tab.receivedAtMs > 10 * 60_000) tabs.delete(key);
      }
      const next = chooseSource(inputs(), nowMs, staleMs);
      if (sameChoice(next, active)) {
        candidate = null;
        return { active, changed: false };
      }
      if (active.kind === "none" || debounceMs <= 0) {
        active = next;
        candidate = null;
        return { active, changed: true };
      }
      if (!candidate || !sameChoice(candidate.choice, next)) {
        candidate = { choice: next, sinceMs: nowMs };
      }
      if (nowMs - candidate.sinceMs >= debounceMs) {
        active = next;
        candidate = null;
        return { active, changed: true };
      }
      return { active, changed: false };
    },

    active: () => active,
    inputs,
    activeTab: () => (active.kind === "extension" ? (tabs.get(active.tabKey) ?? null) : null),
  };
}
