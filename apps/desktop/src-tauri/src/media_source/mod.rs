//! Platform boundary for detecting the currently playing media.
//!
//! Everything OS-specific lives in a child module behind `#[cfg(...)]` (today only
//! `windows`, using GlobalSystemMediaTransportControls). This file is platform-neutral:
//! the payload types, the pure active-session selection and time conversion helpers.

use std::sync::RwLock;

use serde::Serialize;
use tokio::sync::mpsc::UnboundedSender;

#[cfg(windows)]
mod windows;

/// Payload of the `now-playing` event. Serialized with camelCase keys.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    /// App User Model ID of the source, e.g. `Chrome`, `MSEdge`, `Spotify.exe`.
    pub source_app_id: String,
    pub title: String,
    pub artist: String,
    pub album_title: String,
    pub album_artist: String,
    pub duration_ms: Option<i64>,
    pub position_ms: Option<i64>,
    /// Unix ms at which `position_ms` was sampled by the source (`LastUpdatedTime`).
    pub position_updated_at_ms: Option<i64>,
    pub playback_status: PlaybackStatus,
    pub playback_rate: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackStatus {
    Playing,
    Paused,
    Stopped,
    Unknown,
}

/// What the selection logic knows about one media session.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionSnapshot {
    pub now_playing: NowPlaying,
    /// Unix ms when this session last changed to `Playing` (None if not playing).
    pub playing_since_ms: Option<i64>,
    /// Unix ms when anything about this session last changed.
    pub last_active_ms: i64,
}

/// Picks the session to show.
///
/// - the session that is `Playing`; if several, the one that most recently became `Playing`;
/// - if none is playing, the most recently active session;
/// - ties keep the earlier session; an empty list gives `None`.
pub fn select_active(sessions: &[SessionSnapshot]) -> Option<usize> {
    let mut best_playing: Option<(usize, i64)> = None;
    let mut best_any: Option<(usize, i64)> = None;

    for (i, s) in sessions.iter().enumerate() {
        if s.now_playing.playback_status == PlaybackStatus::Playing {
            let since = s.playing_since_ms.unwrap_or(s.last_active_ms);
            if best_playing.is_none_or(|(_, t)| since > t) {
                best_playing = Some((i, since));
            }
        }
        if best_any.is_none_or(|(_, t)| s.last_active_ms > t) {
            best_any = Some((i, s.last_active_ms));
        }
    }

    best_playing.or(best_any).map(|(i, _)| i)
}

/// Which sessions may be shown: the whole source can be off, and apps can be ignored
/// (e.g. Teams / Zoom calls). Set from the app settings; read by the platform worker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFilter {
    pub enabled: bool,
    /// Case-insensitive substrings of the App User Model ID.
    pub ignored_apps: Vec<String>,
}

impl Default for MediaFilter {
    fn default() -> Self {
        Self {
            enabled: true,
            ignored_apps: Vec::new(),
        }
    }
}

static FILTER: RwLock<Option<MediaFilter>> = RwLock::new(None);

/// Replaces the filter; the worker applies it on its next publish (within a second).
pub fn set_filter(filter: MediaFilter) {
    match FILTER.write() {
        Ok(mut g) => *g = Some(filter),
        Err(p) => *p.into_inner() = Some(filter),
    }
}

pub fn current_filter() -> MediaFilter {
    let g = match FILTER.read() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    g.clone().unwrap_or_default()
}

/// True when `source_app_id` contains one of the ignore entries (case-insensitive).
pub fn is_ignored(source_app_id: &str, ignored_apps: &[String]) -> bool {
    let id = source_app_id.to_lowercase();
    ignored_apps
        .iter()
        .map(|e| e.trim().to_lowercase())
        .any(|e| !e.is_empty() && id.contains(&e))
}

/// [`select_active`] over the sessions the filter allows; None when the source is off.
pub fn select_active_filtered(sessions: &[SessionSnapshot], filter: &MediaFilter) -> Option<usize> {
    if !filter.enabled {
        return None;
    }
    let allowed: Vec<usize> = (0..sessions.len())
        .filter(|&i| !is_ignored(&sessions[i].now_playing.source_app_id, &filter.ignored_apps))
        .collect();
    let subset: Vec<SessionSnapshot> = allowed.iter().map(|&i| sessions[i].clone()).collect();
    select_active(&subset).and_then(|j| allowed.get(j).copied())
}

/// 100 ns ticks between 1601-01-01 (Windows FILETIME epoch) and 1970-01-01.
const FILETIME_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
const TICKS_PER_MS: i64 = 10_000;

/// Converts a Windows `DateTime` (100 ns ticks since 1601) to unix ms; 0 means "unset".
pub fn filetime_to_unix_ms(ticks: i64) -> Option<i64> {
    if ticks <= 0 {
        return None;
    }
    Some((ticks - FILETIME_UNIX_EPOCH_TICKS) / TICKS_PER_MS)
}

/// Converts a Windows `TimeSpan` (100 ns ticks) to ms.
pub fn ticks_to_ms(ticks: i64) -> i64 {
    ticks / TICKS_PER_MS
}

/// Track length from timeline start/end ticks; None when the source reports no length.
pub fn duration_ms(start_ticks: i64, end_ticks: i64) -> Option<i64> {
    let ms = ticks_to_ms(end_ticks - start_ticks);
    (ms > 0).then_some(ms)
}

/// Current unix time in ms (0 if the clock is before 1970).
pub fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// Starts watching media sessions on a background thread. Every change of the active
/// session is sent as `Some(NowPlaying)`, or `None` when no session remains. If the
/// platform API is unavailable, an error is logged once and nothing is ever sent.
pub fn spawn(tx: UnboundedSender<Option<NowPlaying>>) {
    #[cfg(windows)]
    windows::spawn(tx);

    #[cfg(not(windows))]
    {
        drop(tx);
        log::warn!("media source: not supported on this platform yet");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(
        status: PlaybackStatus,
        playing_since: Option<i64>,
        last_active: i64,
    ) -> SessionSnapshot {
        SessionSnapshot {
            now_playing: NowPlaying {
                source_app_id: format!("app-{last_active}"),
                title: "Song".into(),
                artist: "Artist".into(),
                album_title: String::new(),
                album_artist: String::new(),
                duration_ms: Some(200_000),
                position_ms: Some(1_000),
                position_updated_at_ms: Some(1_700_000_000_000),
                playback_status: status,
                playback_rate: Some(1.0),
            },
            playing_since_ms: playing_since,
            last_active_ms: last_active,
        }
    }

    use PlaybackStatus::{Paused, Playing, Stopped, Unknown};

    #[test]
    fn empty_list_selects_nothing() {
        assert_eq!(select_active(&[]), None);
    }

    #[test]
    fn single_paused_session_is_selected() {
        assert_eq!(select_active(&[snap(Paused, None, 10)]), Some(0));
    }

    #[test]
    fn playing_session_wins_among_paused() {
        let s = [
            snap(Paused, None, 10),
            snap(Playing, Some(5), 5),
            snap(Stopped, None, 1),
        ];
        assert_eq!(select_active(&s), Some(1));
    }

    #[test]
    fn most_recently_started_playing_session_wins() {
        let s = [
            snap(Playing, Some(100), 300),
            snap(Playing, Some(200), 200),
            snap(Playing, Some(150), 400),
        ];
        assert_eq!(select_active(&s), Some(1));
    }

    #[test]
    fn playing_beats_more_recently_active_paused() {
        let s = [snap(Playing, Some(1), 1), snap(Paused, None, 999)];
        assert_eq!(select_active(&s), Some(0));
    }

    #[test]
    fn without_playing_sessions_most_recently_active_wins() {
        let s = [
            snap(Paused, None, 10),
            snap(Stopped, None, 30),
            snap(Unknown, None, 20),
        ];
        assert_eq!(select_active(&s), Some(1));
    }

    #[test]
    fn ties_keep_the_first_session() {
        assert_eq!(
            select_active(&[snap(Playing, Some(5), 5), snap(Playing, Some(5), 5)]),
            Some(0)
        );
        assert_eq!(
            select_active(&[snap(Paused, None, 7), snap(Paused, None, 7)]),
            Some(0)
        );
    }

    #[test]
    fn playing_without_since_falls_back_to_last_active() {
        let s = [snap(Playing, Some(50), 50), snap(Playing, None, 80)];
        assert_eq!(select_active(&s), Some(1));
    }

    #[test]
    fn filetime_conversion() {
        assert_eq!(filetime_to_unix_ms(0), None);
        assert_eq!(filetime_to_unix_ms(FILETIME_UNIX_EPOCH_TICKS), Some(0));
        // 2024-01-01T00:00:00Z = 1_704_067_200_000 unix ms
        assert_eq!(
            filetime_to_unix_ms(133_485_408_000_000_000),
            Some(1_704_067_200_000)
        );
    }

    #[test]
    fn duration_and_ticks() {
        assert_eq!(ticks_to_ms(2_680_000_000), 268_000);
        assert_eq!(duration_ms(0, 2_680_000_000), Some(268_000));
        assert_eq!(duration_ms(0, 0), None);
        assert_eq!(duration_ms(100, 50), None);
    }

    #[test]
    fn serializes_camel_case_and_lowercase_status() {
        let json = serde_json::to_value(&snap(Playing, Some(1), 1).now_playing).unwrap_or_default();
        assert_eq!(json["sourceAppId"], "app-1");
        assert_eq!(json["albumArtist"], "");
        assert_eq!(json["durationMs"], 200_000);
        assert_eq!(json["positionUpdatedAtMs"], 1_700_000_000_000_i64);
        assert_eq!(json["playbackStatus"], "playing");
        assert_eq!(json["playbackRate"], 1.0);
        let paused = serde_json::to_value(PlaybackStatus::Paused).unwrap_or_default();
        assert_eq!(paused, "paused");
    }

    #[test]
    fn now_is_after_2020() {
        assert!(now_unix_ms() > 1_577_836_800_000);
    }

    fn named(app: &str, status: PlaybackStatus, since: Option<i64>, last: i64) -> SessionSnapshot {
        let mut s = snap(status, since, last);
        s.now_playing.source_app_id = app.into();
        s
    }

    #[test]
    fn ignore_list_matches_case_insensitive_substrings() {
        let list = vec!["teams".to_string(), " Zoom ".to_string(), String::new()];
        assert!(is_ignored("MSTeams_8wekyb3d8bbwe!MSTeams", &list));
        assert!(is_ignored("zoom.us.Zoom Video Meetings", &list));
        assert!(!is_ignored("Spotify.exe", &list));
        assert!(!is_ignored("Spotify.exe", &[]));
    }

    #[test]
    fn filtered_selection_skips_ignored_sessions() {
        let sessions = vec![
            named("Spotify.exe", PlaybackStatus::Playing, Some(10), 10),
            named("MSTeams", PlaybackStatus::Playing, Some(20), 20),
        ];
        let all = MediaFilter::default();
        assert_eq!(select_active_filtered(&sessions, &all), Some(1));
        let no_teams = MediaFilter {
            enabled: true,
            ignored_apps: vec!["teams".into()],
        };
        // Teams is newer but ignored: Spotify (index 0 in the full list) wins.
        assert_eq!(select_active_filtered(&sessions, &no_teams), Some(0));
    }

    #[test]
    fn disabled_source_selects_nothing() {
        let sessions = vec![named("Spotify.exe", PlaybackStatus::Playing, Some(1), 1)];
        let off = MediaFilter {
            enabled: false,
            ignored_apps: vec![],
        };
        assert_eq!(select_active_filtered(&sessions, &off), None);
        let only_ignored = MediaFilter {
            enabled: true,
            ignored_apps: vec!["spotify".into()],
        };
        assert_eq!(select_active_filtered(&sessions, &only_ignored), None);
    }
}
