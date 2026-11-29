/**
 * Pure helpers for reading YouTube / YouTube Music pages. YouTube changes its internal
 * data structures often, so every reader is best-effort: it returns null instead of
 * throwing, and callers fall back to simpler sources.
 */
import { PROTOCOL_VERSION, type CleanMeta } from "@lyriclens/core";
import { LIMITS, type PagePlayback } from "../shared/messages";

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function get(v: unknown, ...path: (string | number)[]): unknown {
  let cur = v;
  for (const key of path) {
    if (Array.isArray(cur) && typeof key === "number") cur = cur[key];
    else if (isObject(cur) && typeof key === "string") cur = cur[key];
    else return undefined;
  }
  return cur;
}

/** Text from YouTube's text objects: "x" | {simpleText} | {runs:[{text}]} | {content}. */
export function textOf(v: unknown): string {
  try {
    if (typeof v === "string") return v.trim();
    if (!isObject(v)) return "";
    if (typeof v["simpleText"] === "string") return v["simpleText"].trim();
    if (typeof v["content"] === "string") return v["content"].trim();
    const runs = v["runs"];
    if (Array.isArray(runs)) {
      return runs
        .map((r) => (isObject(r) && typeof r["text"] === "string" ? r["text"] : ""))
        .join("")
        .trim();
    }
  } catch {
    // fall through
  }
  return "";
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isVideoId(v: unknown): v is string {
  return typeof v === "string" && VIDEO_ID.test(v);
}

/** Video id from youtube.com/watch?v=, /shorts/, /live/, /embed/, youtu.be/, music.youtube.com. */
export function videoIdFromUrl(href: string): string | null {
  try {
    const url = new URL(href);
    const v = url.searchParams.get("v");
    if (isVideoId(v)) return v;
    if (url.hostname === "youtu.be") {
      const id = url.pathname.slice(1).split("/")[0];
      return isVideoId(id) ? id : null;
    }
    const m = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})/.exec(url.pathname);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export interface VideoDetails {
  videoId: string;
  title: string;
  author: string;
  lengthSeconds: number | null;
}

/**
 * `videoDetails` of a player response (ytInitialPlayerResponse / getPlayerResponse()).
 * Returns null when `expectedVideoId` is given and does not match: the initial page
 * globals stay on the first video after in-app (SPA) navigation.
 */
export function readVideoDetails(
  playerResponse: unknown,
  expectedVideoId: string | null,
): VideoDetails | null {
  try {
    const d = get(playerResponse, "videoDetails");
    if (!isObject(d) || !isVideoId(d["videoId"])) return null;
    if (expectedVideoId !== null && d["videoId"] !== expectedVideoId) return null;
    const length = Number(d["lengthSeconds"]);
    return {
      videoId: d["videoId"],
      title: textOf(d["title"]),
      author: textOf(d["author"]),
      lengthSeconds: Number.isFinite(length) && length > 0 ? length : null,
    };
  } catch {
    return null;
  }
}

/** The video id an ytInitialData-like object belongs to, if it says. */
export function initialDataVideoId(data: unknown): string | null {
  const id = get(data, "currentVideoEndpoint", "watchEndpoint", "videoId");
  return isVideoId(id) ? id : null;
}

/** The page data inside a `yt-navigate-finish` event's `detail`. */
export function navigateDetailData(detail: unknown): unknown {
  return get(detail, "response", "response") ?? get(detail, "response") ?? null;
}

/** Depth-first search for objects under `key`, bounded so huge pages cannot hang the tab. */
function findAll(root: unknown, key: string, limit = 50): Json[] {
  const found: Json[] = [];
  const stack: { v: unknown; depth: number }[] = [{ v: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0 && found.length < limit && visited < 200_000) {
    const item = stack.pop();
    if (!item) break;
    visited++;
    const { v, depth } = item;
    if (depth > 80) continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], depth: depth + 1 });
    } else if (isObject(v)) {
      for (const [k, child] of Object.entries(v)) {
        if (k === key && isObject(child)) found.push(child);
        else stack.push({ v: child, depth: depth + 1 });
      }
    }
  }
  return found;
}

function completeMeta(title: string, artist: string, album: string): CleanMeta | null {
  if (!title || !artist) return null;
  const meta: CleanMeta = {
    title: title.slice(0, LIMITS.text),
    artist: artist.slice(0, LIMITS.text),
  };
  if (album) meta.album = album.slice(0, LIMITS.text);
  return meta;
}

/**
 * The description's "Music" section (song / artist / album) from ytInitialData or a
 * navigation response. Understands the current `videoAttributeViewModel` cards and the
 * older `videoDescriptionMusicSectionRenderer` info rows. Null when absent.
 */
export function findMusicSection(data: unknown): CleanMeta | null {
  try {
    // Current layout: horizontalCardListRenderer titled "Music" with attribute cards.
    for (const list of findAll(data, "horizontalCardListRenderer")) {
      const header = textOf(get(list, "header", "richListHeaderRenderer", "title"));
      if (!/music/i.test(header)) continue;
      const cards = list["cards"];
      if (!Array.isArray(cards)) continue;
      for (const card of cards) {
        const vm = get(card, "videoAttributeViewModel");
        if (!isObject(vm)) continue;
        const meta = completeMeta(
          textOf(vm["title"]),
          textOf(vm["subtitle"]),
          textOf(vm["secondarySubtitle"]),
        );
        if (meta) return meta;
      }
    }

    // Older layout: info rows labelled SONG / ARTIST / ALBUM.
    for (const section of findAll(data, "videoDescriptionMusicSectionRenderer")) {
      for (const row of findAll(section, "carouselLockupRenderer")) {
        const fields: Record<string, string> = {};
        for (const info of findAll(row, "infoRowRenderer")) {
          const label = textOf(info["title"]).toUpperCase();
          const value = textOf(info["defaultMetadata"]) || textOf(info["expandedMetadata"]);
          if (label && value) fields[label] = value;
        }
        const meta = completeMeta(
          fields["SONG"] ?? "",
          fields["ARTIST"] ?? "",
          fields["ALBUM"] ?? "",
        );
        if (meta) return meta;
      }
    }
  } catch {
    // best-effort only
  }
  return null;
}

export interface MediaSessionLike {
  title?: string;
  artist?: string;
  album?: string;
}

/**
 * Clean metadata from navigator.mediaSession. Only trusted on music.youtube.com, where it
 * is the actual song / artist / album; on youtube.com it just repeats title and channel.
 */
export function mediaSessionMeta(
  meta: MediaSessionLike | null | undefined,
  hostname: string,
): CleanMeta | null {
  if (hostname !== "music.youtube.com" || !meta) return null;
  return completeMeta(
    (meta.title ?? "").trim(),
    (meta.artist ?? "").trim(),
    (meta.album ?? "").trim(),
  );
}

/** YouTube marks the player while an ad plays. */
export function isAdShowing(player: Element | null): boolean {
  return (
    !!player &&
    (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))
  );
}

/** The main player video: `video.html5-main-video`, else a playing <video>, else any. */
export function pickVideo(doc: Document): HTMLVideoElement | null {
  const main = doc.querySelector<HTMLVideoElement>("video.html5-main-video");
  if (main) return main;
  const videos = [...doc.querySelectorAll<HTMLVideoElement>("video")];
  return videos.find((v) => !v.paused && !v.ended) ?? videos[0] ?? null;
}

export interface VideoState {
  currentTime: number;
  duration: number;
  playbackRate: number;
  paused: boolean;
  ended: boolean;
}

export interface PageInfo {
  videoId: string | null;
  url: string;
  title: string;
  channel: string;
  cleanMeta: CleanMeta | null;
}

/** The update to send, or null when there is nothing sensible to report yet. */
export function buildPagePlayback(
  info: PageInfo,
  video: VideoState,
  isAd: boolean,
  nowMs: number,
): PagePlayback | null {
  if (!info.videoId || !isVideoId(info.videoId)) return null;
  if (!Number.isFinite(video.duration) || video.duration <= 0) return null;
  const position = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
  const rate =
    Number.isFinite(video.playbackRate) && video.playbackRate > 0 && video.playbackRate <= 16
      ? video.playbackRate
      : 1;
  const update: PagePlayback = {
    type: "playback",
    protocolVersion: PROTOCOL_VERSION,
    source: "extension",
    videoId: info.videoId,
    url: info.url.slice(0, LIMITS.url),
    title: info.title.slice(0, LIMITS.text),
    channel: info.channel.slice(0, LIMITS.text),
    durationSec: video.duration,
    positionSec: Math.min(position, video.duration),
    playbackRate: rate,
    paused: video.paused || video.ended,
    isAd,
    sentAtMs: nowMs,
  };
  if (info.cleanMeta) update.cleanMeta = info.cleanMeta;
  return update;
}
