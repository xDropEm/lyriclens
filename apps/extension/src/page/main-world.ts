/**
 * MAIN-world content script (runs in YouTube's own JS context, so it can read the player
 * API and page globals). Reads playback state and metadata and posts it to the isolated
 * content script. It has no extension APIs: it only talks through window.postMessage.
 */
import type { CleanMeta } from "@lyriclens/core";
import { RELAY_CHANNEL, type MetaSource, type RelayEnvelope } from "../shared/messages";
import {
  buildPagePlayback,
  findMusicSection,
  initialDataVideoId,
  isAdShowing,
  isVideoId,
  mediaSessionMeta,
  navigateDetailData,
  pickVideo,
  readVideoDetails,
  videoIdFromUrl,
  type PageInfo,
} from "./parse";

interface MoviePlayer extends HTMLElement {
  getVideoData?: () => { video_id?: string; title?: string; author?: string } | undefined;
  getPlayerResponse?: () => unknown;
}

interface YtWindow extends Window {
  ytInitialPlayerResponse?: unknown;
  ytInitialData?: unknown;
}

const PLAYING_INTERVAL_MS = 250;
const PAUSED_INTERVAL_MS = 1_000;
const VIDEO_EVENTS = [
  "play",
  "pause",
  "seeked",
  "ratechange",
  "ended",
  "loadedmetadata",
  "durationchange",
];

const win = window as YtWindow;
let video: HTMLVideoElement | null = null;
/** Page data from the latest in-app navigation (fresher than window.ytInitialData). */
let navData: unknown = null;
let lastMetaKey = "";
let timer: ReturnType<typeof setTimeout> | undefined;

function player(): MoviePlayer | null {
  return document.getElementById("movie_player") as MoviePlayer | null;
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function currentVideoId(p: MoviePlayer | null): string | null {
  const fromPlayer = safe(() => p?.getVideoData?.()?.video_id, undefined);
  if (isVideoId(fromPlayer)) return fromPlayer;
  return videoIdFromUrl(location.href);
}

/** Reads ids and metadata from the best available source. */
function readInfo(): { info: PageInfo; metaSource: MetaSource } {
  const p = player();
  const videoId = currentVideoId(p);
  const session = safe(() => navigator.mediaSession?.metadata ?? null, null);

  // Title / channel: player response for this exact video, else player data, else media session.
  const details =
    readVideoDetails(
      safe(() => p?.getPlayerResponse?.(), undefined),
      videoId,
    ) ??
    readVideoDetails(
      safe(() => win.ytInitialPlayerResponse, undefined),
      videoId,
    );
  const playerData = safe(() => p?.getVideoData?.(), undefined);
  const title =
    details?.title ||
    playerData?.title ||
    session?.title ||
    document.title.replace(/ - YouTube( Music)?$/, "");
  const channel = details?.author || playerData?.author || session?.artist || "";

  let cleanMeta: CleanMeta | null = null;
  let metaSource: MetaSource = details ? "video-details" : "page";

  const fromSession = mediaSessionMeta(session, location.hostname);
  if (fromSession) {
    cleanMeta = fromSession;
    metaSource = "media-session";
  } else if (location.hostname === "www.youtube.com" && videoId) {
    // Description "Music" section, only from data that belongs to this video.
    const candidates = [navData, safe(() => win.ytInitialData, undefined)];
    for (const data of candidates) {
      if (!data || initialDataVideoId(data) !== videoId) continue;
      const music = findMusicSection(data);
      if (music) {
        cleanMeta = music;
        metaSource = "description";
        break;
      }
    }
  }

  return { info: { videoId, url: location.href, title, channel, cleanMeta }, metaSource };
}

function post(): void {
  if (!video) return;
  const { info, metaSource } = readInfo();
  const update = buildPagePlayback(
    info,
    {
      currentTime: video.currentTime,
      duration: video.duration,
      playbackRate: video.playbackRate,
      paused: video.paused,
      ended: video.ended,
    },
    isAdShowing(player()),
    Date.now(),
  );
  if (!update) return;
  lastMetaKey = `${update.videoId}|${update.title}|${update.cleanMeta?.title ?? ""}|${update.isAd}`;
  const envelope: RelayEnvelope = { channel: RELAY_CHANNEL, payload: update, metaSource };
  window.postMessage(envelope, location.origin);
}

/** Posts now if the metadata changed since the last update (title, ad state, …). */
function postIfMetaChanged(): void {
  if (!video) return;
  const { info } = readInfo();
  const key = `${info.videoId}|${info.title}|${info.cleanMeta?.title ?? ""}|${isAdShowing(player())}`;
  if (key !== lastMetaKey) post();
}

function onVideoEvent(): void {
  post();
  schedule();
}

function ensureVideo(): void {
  const next = pickVideo(document);
  if (next === video) return;
  for (const e of VIDEO_EVENTS) video?.removeEventListener(e, onVideoEvent);
  video = next;
  for (const e of VIDEO_EVENTS) video?.addEventListener(e, onVideoEvent);
}

/** 250 ms while playing, 1 s while paused; also picks up a replaced <video> element. */
function schedule(): void {
  clearTimeout(timer);
  const playing = !!video && !video.paused && !video.ended;
  timer = setTimeout(tick, playing ? PLAYING_INTERVAL_MS : PAUSED_INTERVAL_MS);
}

function tick(): void {
  try {
    ensureVideo();
    postIfMetaChanged();
    post();
  } catch {
    // never let an exception stop the loop
  }
  schedule();
}

// YouTube is a single-page app: refresh on in-app navigation.
document.addEventListener("yt-navigate-finish", (event) => {
  navData = safe(() => navigateDetailData((event as CustomEvent).detail), null);
  ensureVideo();
  postIfMetaChanged();
});
document.addEventListener("yt-page-data-updated", () => {
  ensureVideo();
  postIfMetaChanged();
});

ensureVideo();
tick();
