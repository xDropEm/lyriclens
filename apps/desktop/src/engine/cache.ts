/**
 * SQLite-backed lyrics cache (tauri-plugin-sql). Schema and migrations live in
 * src-tauri/src/db.rs; this file only reads and writes rows.
 */
import Database from "@tauri-apps/plugin-sql";
import type { CachedLyrics, LyricsCache } from "@lyriclens/core";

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

export class SqliteLyricsCache implements LyricsCache, OffsetStore {
  private constructor(private readonly db: Database) {}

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
