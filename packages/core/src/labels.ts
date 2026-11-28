/**
 * YouTube channels owned by record labels. Their channel name is NOT the artist.
 *
 * `titleOrder` says how the label usually writes titles with a single " - " separator:
 * - "song-first": `Song - Film` (Indian film labels)
 * - "artist-first": `Artist - Song` (most Western uploads)
 *
 * To add a label, append an entry. Matching ignores case, spaces and punctuation,
 * so "T-Series", "TSeries" and "T Series" are the same key.
 */
export type TitleOrder = "song-first" | "artist-first";

export interface LabelChannel {
  name: string;
  aliases?: readonly string[];
  titleOrder: TitleOrder;
}

export const LABEL_CHANNELS: readonly LabelChannel[] = [
  // India
  {
    name: "T-Series",
    aliases: [
      "T-Series Bollywood Classics",
      "T-Series Apna Punjab",
      "T-Series Tamil",
      "T-Series Telugu",
    ],
    titleOrder: "song-first",
  },
  { name: "Sony Music India", aliases: ["Sony Music South"], titleOrder: "song-first" },
  {
    name: "Zee Music Company",
    aliases: ["Zee Music Classic", "Zee Music South"],
    titleOrder: "song-first",
  },
  {
    name: "Saregama Music",
    aliases: ["Saregama", "Saregama Tamil", "Saregama Telugu"],
    titleOrder: "song-first",
  },
  { name: "YRF", aliases: ["Yash Raj Films", "YRF Music"], titleOrder: "song-first" },
  { name: "Tips Official", aliases: ["Tips Music", "Tips Films"], titleOrder: "song-first" },
  { name: "Speed Records", titleOrder: "song-first" },
  { name: "Times Music", aliases: ["Times Music Hindi"], titleOrder: "song-first" },
  {
    name: "Venus",
    aliases: ["Venus Movies", "Venus Worldwide Entertainment"],
    titleOrder: "song-first",
  },
  { name: "Eros Now Music", aliases: ["Eros Now"], titleOrder: "song-first" },
  { name: "Aditya Music", titleOrder: "song-first" },
  { name: "Lahari Music", aliases: ["Lahari Music | T-Series"], titleOrder: "song-first" },
  { name: "Think Music India", aliases: ["Think Music"], titleOrder: "song-first" },
  { name: "Universal Music India", titleOrder: "song-first" },
  { name: "Warner Music India", titleOrder: "song-first" },
  // Global
  {
    name: "UMG",
    aliases: ["Universal Music Group", "Universal Music"],
    titleOrder: "artist-first",
  },
  { name: "Warner Music", aliases: ["Warner Records"], titleOrder: "artist-first" },
  { name: "Sony Music", aliases: ["Sony Music Entertainment"], titleOrder: "artist-first" },
  { name: "VEVO", titleOrder: "artist-first" },
];

/** Lower-case, accent-free, alphanumeric-only key used for channel comparisons. */
export function channelKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const LABELS_BY_KEY = new Map<string, LabelChannel>();
for (const label of LABEL_CHANNELS) {
  for (const n of [label.name, ...(label.aliases ?? [])]) LABELS_BY_KEY.set(channelKey(n), label);
}

/** Returns the label entry when `channelName` is a known label channel. */
export function findLabel(channelName: string): LabelChannel | undefined {
  return LABELS_BY_KEY.get(channelKey(channelName));
}

export function isLabelChannel(channelName: string): boolean {
  return findLabel(channelName) !== undefined;
}
