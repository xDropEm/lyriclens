//! SQLite schema for the lyrics cache (tauri-plugin-sql). The frontend opens
//! [`DB_URL`]; migrations run on first load. A relative `sqlite:` path is resolved
//! against the app config dir, which on Windows is the same folder as the app data dir
//! (`%APPDATA%\app.lyriclens.desktop`).

use tauri_plugin_sql::{Migration, MigrationKind};

pub const DB_URL: &str = "sqlite:lyriclens.db";

const V1_INITIAL: &str = r"
CREATE TABLE IF NOT EXISTS lyrics_cache (
    key          TEXT PRIMARY KEY NOT NULL,
    lrclib_id    INTEGER NOT NULL,
    track_name   TEXT NOT NULL,
    artist_name  TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    synced       TEXT,
    plain        TEXT,
    strategy     TEXT NOT NULL,
    score        REAL NOT NULL,
    fetched_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS not_found (
    key        TEXT PRIMARY KEY NOT NULL,
    query_json TEXT NOT NULL,
    checked_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS offsets (
    key        TEXT PRIMARY KEY NOT NULL,
    offset_ms  INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manual_matches (
    key       TEXT PRIMARY KEY NOT NULL,
    lrclib_id INTEGER NOT NULL
);
";

/// "No lyrics for this one": keys the user told us never to look up.
const V2_SUPPRESSED: &str = r"
CREATE TABLE IF NOT EXISTS suppressed (
    key        TEXT PRIMARY KEY NOT NULL,
    created_at INTEGER NOT NULL
);
";

pub fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "create lyrics cache tables",
            sql: V1_INITIAL,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "create suppressed table",
            sql: V2_SUPPRESSED,
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_ordered_and_create_all_tables() {
        let m = migrations();
        assert!(m.windows(2).all(|w| w[0].version < w[1].version));
        let sql = m.iter().map(|m| m.sql).collect::<String>();
        for table in [
            "lyrics_cache",
            "not_found",
            "offsets",
            "manual_matches",
            "suppressed",
        ] {
            assert!(
                sql.contains(&format!("CREATE TABLE IF NOT EXISTS {table}")),
                "{table}"
            );
        }
    }
}
