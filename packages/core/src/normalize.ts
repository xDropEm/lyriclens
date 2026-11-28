/**
 * Cleans raw YouTube video titles into a song title (and, when it can tell, an artist).
 *
 * The rules are heuristics tuned for typical uploads:
 *   "Artist - Song (Official Video)"            artist-first, Western style
 *   "Song - Film | Actor | Singer | Composer"   song-first, Indian film labels
 *   "Song | Film | Singer"
 *   "Song (From \"Film\")"                        YouTube Music / Topic channels
 */
import { channelKey, findLabel, type TitleOrder } from "./labels.js";

export type Confidence = "high" | "medium" | "low";

export interface CleanedTitle {
  title: string;
  /** Primary artist, when known. */
  artist?: string;
  /** Film / album name when the title names one ("From \"Film\"" or "Song - Film | ..."). */
  album?: string;
  /** True when the title marks a live performance. */
  isLive: boolean;
  confidence: Confidence;
}

export type ChannelInfo =
  | { kind: "none" }
  | { kind: "label"; titleOrder: TitleOrder }
  /** topic = "Artist - Topic" auto channel, vevo = "ArtistVEVO", channel = any other channel. */
  | { kind: "topic" | "vevo" | "channel"; artist: string };

// ---------------------------------------------------------------------------
// Channels

/** Classifies a YouTube channel name as a label, an artist channel, or nothing. */
export function classifyChannel(channel?: string): ChannelInfo {
  const name = collapse(channel ?? "");
  if (name === "") return { kind: "none" };

  const topic = /^(.*?)\s+-\s+Topic$/i.exec(name);
  if (topic?.[1]) {
    const label = findLabel(topic[1]);
    return label
      ? { kind: "label", titleOrder: label.titleOrder }
      : { kind: "topic", artist: topic[1] };
  }

  const vevo = /^(.*?)\s*VEVO$/i.exec(name);
  if (vevo) {
    const base = collapse((vevo[1] ?? "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"));
    const label = base === "" ? findLabel("VEVO") : findLabel(base);
    if (label) return { kind: "label", titleOrder: label.titleOrder };
    return { kind: "vevo", artist: base };
  }

  const label = findLabel(name);
  if (label) return { kind: "label", titleOrder: label.titleOrder };

  const artist = name.replace(/\s+official(?:\s+channel)?$/i, "").trim();
  return { kind: "channel", artist: artist === "" ? name : artist };
}

// ---------------------------------------------------------------------------
// Artists

const ARTIST_SPLIT = /\s*,\s*|\s*&\s*|\s+(?:x|×|vs\.?|feat\.?|ft\.?|featuring|with)\s+/i;

/** First artist of a list like "A feat. B", "A ft. B", "A x B", "A & B", "A, B". */
export function primaryArtist(artists: string): string {
  const first = artists.split(ARTIST_SPLIT)[0] ?? artists;
  return first.trim() === "" ? artists.trim() : first.trim();
}

function sameArtist(segment: string, artist: string): boolean {
  const target = channelKey(artist);
  if (target === "") return false;
  return channelKey(segment) === target || channelKey(primaryArtist(segment)) === target;
}

// ---------------------------------------------------------------------------
// Noise

const NOISE_PHRASES = [
  String.raw`official\s+(?:4k\s+|hd\s+)?(?:music\s+|lyrics?\s+|lyrical\s+)?(?:video|audio|visuali[sz]er)(?:\s+song)?`,
  String.raw`(?:full\s+)?(?:4k\s+|hd\s+)?video\s+song`,
  String.raw`full\s+(?:audio\s+|video\s+)?song`,
  String.raw`full\s+(?:video|audio)`,
  String.raw`audio\s+song`,
  String.raw`lyrical\s+video`,
  String.raw`lyrics?\s+video`,
  String.raw`with\s+lyrics`,
  String.raw`lyrical`,
  String.raw`lyrics?`,
  String.raw`music\s+video`,
  String.raw`visuali[sz]er`,
  String.raw`(?:\d{4}\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?`,
  String.raw`(?:4k|8k|hd|hq|1080p|720p)(?:\s+(?:video|audio))?`,
  String.raw`m\/v`,
  String.raw`mv`,
  String.raw`official`,
  String.raw`(?:new|latest)\s+(?:hindi\s+|punjabi\s+|bollywood\s+|tamil\s+|telugu\s+)?songs?(?:\s+\d{4})?`,
  String.raw`(?:hindi|punjabi|bollywood)\s+songs?(?:\s+\d{4})?`,
];
const NOISE_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${NOISE_PHRASES.join("|")})(?![\p{L}\p{N}])`,
  "giu",
);
/** A bare trailing "audio"/"video" word in a segment ("Tum Hi Ho Audio"). */
const TRAILING_MEDIA_WORD = /(?:^|\s+)(?:audio|video)$/i;

/** Any of these words inside brackets means the whole bracket is noise. */
const BRACKET_NOISE =
  /(?<![\p{L}\p{N}])(?:official|video|audio|lyrics?|lyrical|visuali[sz]er|hd|hq|4k|8k|1080p|720p|remaster(?:ed)?|full\s+song|jukebox|explicit|m\/v|mv)(?![\p{L}\p{N}])/iu;
const BRACKET_FEAT = /^(?:feat\.?|ft\.?|featuring|with|prod\.?|produced)(?![\p{L}])/iu;
const LIVE_WORD = /(?<![\p{L}])live(?![\p{L}])/iu;
const YEAR_ONLY = /^\d{4}$/;

const QUOTE = `["'“”‘’]`;
const FROM_WHOLE = new RegExp(
  String.raw`^from\s+(?:the\s+)?(?:(?:hindi\s+)?(?:film|movie|album)\s+)?${QUOTE}?(.+?)${QUOTE}?$`,
  "i",
);
const FROM_TAIL = new RegExp(
  String.raw`^(.*?)\s+from\s+(?:the\s+)?(?:(?:film|movie|album)\s+)?["“](.+?)["”]$`,
  "i",
);

const LIVE_SEGMENT =
  /^live(?:\s+(?:at|from|in|on|@)\s+.+|\s+(?:performance|version|session|concert|recording)s?|\s+\d{4})?$/i;
const LIVE_TAIL = /\s+live\s+(?:(?:at|from|in|on|@)\s+.+|performance|version|session|concert)$/i;
const FEAT_TAIL = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

const BRACKET = /[([{【]([^()[\]{}【】]*)[)\]}】]/g;
const SEPARATOR = /(\s+[-–—~]\s+|\s*[–—]\s*|\s*[|｜]\s*|:\s+|\s+\/\/\s+)/;

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function trimJunk(s: string): string {
  let out = collapse(s).replace(/^[\s\-–—|:,~*/\\.]+|[\s\-–—|:,~*/\\]+$/g, "");
  const quoted = /^["“'‘](.*)["”'’]$/.exec(out);
  if (quoted?.[1] !== undefined) out = quoted[1].trim();
  return out;
}

interface Extras {
  album?: string;
  isLive: boolean;
}

function handleBracket(inner: string, extras: Extras): boolean /* keep */ {
  const t = collapse(inner);
  if (t === "") return false;
  const from = FROM_WHOLE.exec(t);
  if (from?.[1]) {
    extras.album ??= trimJunk(from[1]);
    return false;
  }
  if (BRACKET_FEAT.test(t)) return false;
  if (LIVE_WORD.test(t)) {
    extras.isLive = true;
    return false;
  }
  if (BRACKET_NOISE.test(t) || YEAR_ONLY.test(t)) return false;
  return true;
}

function cleanSegment(segment: string, extras: Extras): string {
  let t = collapse(segment);

  const fromWhole = FROM_WHOLE.exec(t);
  if (fromWhole?.[1] && /^from\s/i.test(t)) {
    extras.album ??= trimJunk(fromWhole[1]);
    return "";
  }
  const fromTail = FROM_TAIL.exec(t);
  if (fromTail?.[1] !== undefined && fromTail[2]) {
    extras.album ??= trimJunk(fromTail[2]);
    t = fromTail[1];
  }

  if (LIVE_SEGMENT.test(t)) {
    extras.isLive = true;
    return "";
  }
  if (LIVE_TAIL.test(t)) {
    extras.isLive = true;
    t = t.replace(LIVE_TAIL, "");
  }

  t = t.replace(FEAT_TAIL, "");
  t = t.replace(NOISE_RE, " ");
  t = collapse(t).replace(TRAILING_MEDIA_WORD, "");
  return trimJunk(t);
}

// ---------------------------------------------------------------------------
// Main entry point

export function cleanTitle(rawTitle: string, channelName?: string): CleanedTitle {
  const extras: Extras = { isLive: false };
  const channel = classifyChannel(channelName);
  const channelArtist = "artist" in channel ? channel.artist : undefined;

  let s = rawTitle
    .normalize("NFC")
    .replace(/\u00a0/g, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ");

  s = s.replace(BRACKET, (whole, inner: string) =>
    handleBracket(inner, extras) ? ` ${whole} ` : " ",
  );

  const parts = s.split(SEPARATOR);
  const hasPipe = parts.some((p, i) => i % 2 === 1 && /[|｜]/.test(p));
  // Keep, for every non-empty segment, the separator that preceded it.
  const kept = parts
    .map((text, i) => ({ text, i }))
    .filter(({ i }) => i % 2 === 0)
    .map(({ text, i }) => ({ text: cleanSegment(text, extras), sep: parts[i - 1] ?? "" }))
    .filter(({ text }) => text !== "");
  const segments = kept.map((k) => k.text);

  let title: string;
  let artist: string | undefined;
  let confidence: Confidence = "low";
  let album = extras.album;

  const [first, second] = segments;
  if (first === undefined) {
    title = trimJunk(rawTitle.replace(BRACKET, " ")) || rawTitle.trim();
  } else if (channel.kind === "topic") {
    // Auto-generated channels: the title is the song; later segments are version info.
    title = second !== undefined && sameArtist(first, channel.artist) ? second : first;
    artist = channel.artist;
    confidence = "high";
  } else if (second === undefined) {
    title = first;
    if (channelArtist !== undefined) {
      artist = channelArtist;
      confidence = channel.kind === "vevo" ? "high" : "medium";
    }
  } else {
    const matchIdx =
      channelArtist === undefined
        ? -1
        : segments.findIndex((seg) => sameArtist(seg, channelArtist));
    const songFirstLabel = channel.kind === "label" && channel.titleOrder === "song-first";
    if (matchIdx >= 0) {
      artist = primaryArtist(segments[matchIdx] ?? first);
      title = matchIdx === 0 ? second : first;
      confidence = "high";
    } else if (!hasPipe && !songFirstLabel) {
      artist = primaryArtist(first);
      title = second;
      confidence = "medium";
    } else {
      // "Song - Film | ..." or "Song | Film | Singer" or "Song | Singer"
      title = first;
      const third = segments[2];
      if (segments.length === 2 && /[|｜]/.test(kept[1]?.sep ?? "")) {
        // "Song | X": X is a singer as often as a film; keep it as a weak artist guess.
        artist = primaryArtist(second);
      } else {
        album ??= second;
        if (segments.length === 3 && third !== undefined && !third.includes(",")) {
          // Often the singer, but sometimes an actor: a weak guess.
          artist = primaryArtist(third);
        } else if (channelArtist !== undefined) {
          // A non-label uploader of an Indian-style title is often a production house.
          artist = channelArtist;
        }
      }
    }
  }

  const result: CleanedTitle = { title: collapse(title), isLive: extras.isLive, confidence };
  if (artist !== undefined && artist !== "") result.artist = artist;
  if (album !== undefined && album !== "") result.album = album;
  return result;
}
