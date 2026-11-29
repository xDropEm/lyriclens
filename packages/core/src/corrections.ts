/**
 * Export / import format for the user's corrections: per-track offsets, manual matches
 * ("Wrong lyrics?") and "No lyrics for this one". The lyrics themselves are not
 * exported (they can always be fetched again).
 */

export const CORRECTIONS_FORMAT = "lyriclens-corrections";
export const CORRECTIONS_VERSION = 1;

/** Keys are track keys ("yt:<videoId>" or the media-session key); capped for sanity. */
const MAX_KEY_LENGTH = 1_000;
const MAX_ENTRIES = 100_000;
/** Mirrors OFFSET_LIMIT_MS in overlay.ts / overlay.rs. */
const MAX_OFFSET_MS = 300_000;

export interface OffsetEntry {
  key: string;
  offsetMs: number;
}

export interface ManualMatchEntry {
  key: string;
  lrclibId: number;
}

export interface CorrectionsFile {
  format: typeof CORRECTIONS_FORMAT;
  version: typeof CORRECTIONS_VERSION;
  /** ISO 8601. */
  exportedAt: string;
  offsets: OffsetEntry[];
  manualMatches: ManualMatchEntry[];
  /** Keys with "No lyrics for this one". */
  suppressed: string[];
}

export function buildCorrectionsFile(
  data: { offsets: OffsetEntry[]; manualMatches: ManualMatchEntry[]; suppressed: string[] },
  now: Date,
): CorrectionsFile {
  return {
    format: CORRECTIONS_FORMAT,
    version: CORRECTIONS_VERSION,
    exportedAt: now.toISOString(),
    offsets: data.offsets,
    manualMatches: data.manualMatches,
    suppressed: data.suppressed,
  };
}

export type ParseResult =
  { ok: true; file: CorrectionsFile; skipped: number } | { ok: false; error: string };

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isKey(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "" && v.length <= MAX_KEY_LENGTH;
}

/**
 * Parses and validates an exported file. Invalid entries are skipped (and counted);
 * the file is rejected only when it is not a corrections file at all.
 */
export function parseCorrectionsFile(text: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "The file is not valid JSON." };
  }
  if (!isObject(value) || value["format"] !== CORRECTIONS_FORMAT) {
    return { ok: false, error: "This is not a LyricLens corrections file." };
  }
  if (value["version"] !== CORRECTIONS_VERSION) {
    return { ok: false, error: `Unsupported file version ${String(value["version"])}.` };
  }
  const list = (k: string): unknown[] => {
    const v = value[k];
    return Array.isArray(v) ? v.slice(0, MAX_ENTRIES) : [];
  };

  let skipped = 0;
  const offsets: OffsetEntry[] = [];
  for (const e of list("offsets")) {
    const offset = isObject(e) ? e["offsetMs"] : undefined;
    if (
      isObject(e) &&
      isKey(e["key"]) &&
      typeof offset === "number" &&
      Number.isFinite(offset) &&
      Math.abs(offset) <= MAX_OFFSET_MS
    ) {
      offsets.push({ key: e["key"], offsetMs: Math.round(offset) });
    } else skipped++;
  }
  const manualMatches: ManualMatchEntry[] = [];
  for (const e of list("manualMatches")) {
    const id = isObject(e) ? e["lrclibId"] : undefined;
    if (
      isObject(e) &&
      isKey(e["key"]) &&
      typeof id === "number" &&
      Number.isSafeInteger(id) &&
      id > 0
    ) {
      manualMatches.push({ key: e["key"], lrclibId: id });
    } else skipped++;
  }
  const suppressed: string[] = [];
  for (const e of list("suppressed")) {
    if (isKey(e)) suppressed.push(e);
    else skipped++;
  }

  const exportedAt = typeof value["exportedAt"] === "string" ? value["exportedAt"] : "";
  return {
    ok: true,
    skipped,
    file: {
      format: CORRECTIONS_FORMAT,
      version: CORRECTIONS_VERSION,
      exportedAt,
      offsets,
      manualMatches,
      suppressed,
    },
  };
}

/** "12.3 MB", "512 KB", "800 B". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
