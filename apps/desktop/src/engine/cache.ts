/**
 * SQLite-backed lyrics cache (tauri-plugin-sql). Schema and migrations live in
 * src-tauri/src/db.rs; this file only reads and writes rows.
 */
import Database from "@tauri-apps/plugin-sql";
import type { CachedLyrics, LyricsCache, ManualMatchEntry, OffsetEntry } from "@lyriclens/core";

/** Must match `DB_URL` in src-tauri/src/db.rs (migrations are keyed by it). */
export const DB_URL = "sqlite:lyriclens.db";

interface LyricsRow {
  lrclib_id: number;
  track_name: string;
  artist_name: string;
  duration_sec: number;
  synced: string | null;
  plain: string | null;
  strategy: string;
  score: number;
  fetched_at: number;
}

export interface OffsetStore {
  getOffset(key: string): Promise<number | null>;
  setOffset(key: string, offsetMs: number, now: number): Promise<void>;
}

/** User corrections from the "Wrong lyrics?" dialog. */
export interface CorrectionStore {
  setManualMatch(key: string, lrclibId: number): Promise<void>;
  isSuppressed(key: string): Promise<boolean>;
  setSuppressed(key: string, suppressed: boolean, now: number): Promise<void>;
}

export interface CacheStats {
  lyrics: number;
  notFound: number;
  offsets: number;
  manualMatches: number;
  suppressed: number;
}

export interface Corrections {
  offsets: OffsetEntry[];
  manualMatches: ManualMatchEntry[];
  suppressed: string[];
}

export class SqliteLyricsCache implements LyricsCache, OffsetStore, CorrectionStore {
  private constructor(private readonly db: Database) {}

  // -- Settings page: cache management ------------------------------------------

  async stats(): Promise<CacheStats> {
    const count = async (table: string) => {
      const rows = await this.db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`);
      return rows[0]?.n ?? 0;
    };
    const [lyrics, notFound, offsets, manualMatches, suppressed] = await Promise.all([
      count("lyrics_cache"),
      count("not_found"),
      count("offsets"),
      count("manual_matches"),
      count("suppressed"),
    ]);
    return { lyrics, notFound, offsets, manualMatches, suppressed };
  }

  /** Drops downloaded lyrics and "not found" records; keeps the user's corrections. */
  async clearLyrics(): Promise<void> {
    await this.db.execute("DELETE FROM lyrics_cache");
    await this.db.execute("DELETE FROM not_found");
    try {
      await this.db.execute("VACUUM");
    } catch {
      // Shrinking the file is optional (it fails while another statement is open).
    }
  }

  async exportCorrections(): Promise<Corrections> {
    const [offsets, manual, suppressed] = await Promise.all([
      this.db.select<{ key: string; offset_ms: number }[]>(
        "SELECT key, offset_ms FROM offsets ORDER BY key",
      ),
      this.db.select<{ key: string; lrclib_id: number }[]>(
        "SELECT key, lrclib_id FROM manual_matches ORDER BY key",
      ),
      this.db.select<{ key: string }[]>("SELECT key FROM suppressed ORDER BY key"),
    ]);
    return {
      offsets: offsets.map((r) => ({ key: r.key, offsetMs: r.offset_ms })),
      manualMatches: manual.map((r) => ({ key: r.key, lrclibId: r.lrclib_id })),
      suppressed: suppressed.map((r) => r.key),
    };
  }

  /** Upserts imported corrections (existing keys are overwritten). */
  async importCorrections(c: Corrections, now: number): Promise<void> {
    for (const o of c.offsets) await this.setOffset(o.key, o.offsetMs, now);
    for (const m of c.manualMatches) await this.setManualMatch(m.key, m.lrclibId);
    for (const key of c.suppressed) await this.setSuppressed(key, true, now);
  }

  static async open(): Promise<SqliteLyricsCache> {
    return new SqliteLyricsCache(await Database.load(DB_URL));
  }

  async getManualMatch(key: string): Promise<number | null> {
    const rows = await this.db.select<{ lrclib_id: number }[]>(
      "SELECT lrclib_id FROM manual_matches WHERE key = $1",
      [key],
    );
    return rows[0]?.lrclib_id ?? null;
  }

  async getLyrics(key: string): Promise<CachedLyrics | null> {
    const rows = await this.db.select<LyricsRow[]>(
      `SELECT lrclib_id, track_name, artist_name, duration_sec, synced, plain, strategy, score, fetched_at
       FROM lyrics_cache WHERE key = $1`,
      [key],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      lrclibId: r.lrclib_id,
      trackName: r.track_name,
      artistName: r.artist_name,
      durationSec: r.duration_sec,
      synced: r.synced,
      plain: r.plain,
      strategy: r.strategy,
      score: r.score,
      fetchedAt: r.fetched_at,
    };
  }

  async putLyrics(key: string, e: CachedLyrics): Promise<void> {
    await this.db.execute(
      `INSERT INTO lyrics_cache
         (key, lrclib_id, track_name, artist_name, duration_sec, synced, plain, strategy, score, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT(key) DO UPDATE SET
         lrclib_id = excluded.lrclib_id, track_name = excluded.track_name,
         artist_name = excluded.artist_name, duration_sec = excluded.duration_sec,
         synced = excluded.synced, plain = excluded.plain, strategy = excluded.strategy,
         score = excluded.score, fetched_at = excluded.fetched_at`,
      [
        key,
        e.lrclibId,
        e.trackName,
        e.artistName,
        e.durationSec,
        e.synced,
        e.plain,
        e.strategy,
        e.score,
        e.fetchedAt,
      ],
    );
    // A found record supersedes an earlier "not found".
    await this.db.execute("DELETE FROM not_found WHERE key = $1", [key]);
  }

  async getNotFound(key: string): Promise<number | null> {
    const rows = await this.db.select<{ checked_at: number }[]>(
      "SELECT checked_at FROM not_found WHERE key = $1",
      [key],
    );
    return rows[0]?.checked_at ?? null;
  }

  async putNotFound(key: string, query: unknown, checkedAt: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO not_found (key, query_json, checked_at) VALUES ($1, $2, $3)
       ON CONFLICT(key) DO UPDATE SET query_json = excluded.query_json, checked_at = excluded.checked_at`,
      [key, JSON.stringify(query), checkedAt],
    );
  }

  async setManualMatch(key: string, lrclibId: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO manual_matches (key, lrclib_id) VALUES ($1, $2)
       ON CONFLICT(key) DO UPDATE SET lrclib_id = excluded.lrclib_id`,
      [key, lrclibId],
    );
  }

  async isSuppressed(key: string): Promise<boolean> {
    const rows = await this.db.select<{ key: string }[]>(
      "SELECT key FROM suppressed WHERE key = $1",
      [key],
    );
    return rows.length > 0;
  }

  async setSuppressed(key: string, suppressed: boolean, now: number): Promise<void> {
    if (!suppressed) {
      await this.db.execute("DELETE FROM suppressed WHERE key = $1", [key]);
      return;
    }
    await this.db.execute(
      `INSERT INTO suppressed (key, created_at) VALUES ($1, $2)
       ON CONFLICT(key) DO UPDATE SET created_at = excluded.created_at`,
      [key, now],
    );
  }

  async getOffset(key: string): Promise<number | null> {
    const rows = await this.db.select<{ offset_ms: number }[]>(
      "SELECT offset_ms FROM offsets WHERE key = $1",
      [key],
    );
    return rows[0]?.offset_ms ?? null;
  }

  async setOffset(key: string, offsetMs: number, now: number): Promise<void> {
    if (offsetMs === 0) {
      await this.db.execute("DELETE FROM offsets WHERE key = $1", [key]);
      return;
    }
    await this.db.execute(
      `INSERT INTO offsets (key, offset_ms, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT(key) DO UPDATE SET offset_ms = excluded.offset_ms, updated_at = excluded.updated_at`,
      [key, Math.round(offsetMs), now],
    );
  }
}
