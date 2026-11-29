//! App-wide settings (everything that is not overlay appearance): startup, enabled
//! sources, the media-session ignore list, hotkey bindings and the first-run flag.
//! Persisted in the `settings.json` store; every change is broadcast as `app:settings`.
//! Also holds the runtime-only "Pause lyrics" flag.
//!
//! Platform-neutral (Tauri APIs only).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_store::StoreExt;

use crate::media_source::{self, MediaFilter};

pub const SETTINGS_EVENT: &str = "app:settings";
pub const PAUSED_EVENT: &str = "lyrics:paused";

const STORE_FILE: &str = "settings.json";
const KEY_SETTINGS: &str = "settings";
const MAX_IGNORED: usize = 50;
const MAX_ENTRY_LEN: usize = 100;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// Start hidden in the tray (the first run always shows the window).
    pub start_minimized: bool,
    /// Use playback updates from the browser extension.
    pub extension_enabled: bool,
    /// Use the Windows media session (Spotify, other players).
    pub media_session_enabled: bool,
    /// Media sessions to ignore: case-insensitive substrings of the app id.
    pub ignored_apps: Vec<String>,
    /// Hotkey overrides: action id → accelerator ("" = unbound). Missing = default.
    pub hotkeys: BTreeMap<String, String>,
    /// The first-run screen was dismissed.
    pub first_run_done: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            start_minimized: false,
            extension_enabled: true,
            media_session_enabled: true,
            ignored_apps: vec!["Teams".into(), "Zoom".into()],
            hotkeys: BTreeMap::new(),
            first_run_done: false,
        }
    }
}

impl AppSettings {
    /// Trims and de-duplicates the ignore list and bounds every string.
    pub fn sanitized(mut self) -> Self {
        let mut seen: Vec<String> = Vec::new();
        let mut ignored = Vec::new();
        for entry in self.ignored_apps {
            let e: String = entry.trim().chars().take(MAX_ENTRY_LEN).collect();
            let lower = e.to_lowercase();
            if e.is_empty() || seen.contains(&lower) {
                continue;
            }
            seen.push(lower);
            ignored.push(e);
            if ignored.len() >= MAX_IGNORED {
                break;
            }
        }
        self.ignored_apps = ignored;
        self.hotkeys
            .retain(|k, v| k.len() <= MAX_ENTRY_LEN && v.len() <= MAX_ENTRY_LEN);
        self
    }

    /// Applies a partial JSON object of camelCase fields (unknown keys are ignored).
    pub fn merged(&self, patch: &serde_json::Value) -> Result<Self, String> {
        let patch = patch
            .as_object()
            .ok_or("settings patch must be an object")?;
        let mut value = serde_json::to_value(self).map_err(|e| e.to_string())?;
        if let Some(obj) = value.as_object_mut() {
            for (key, v) in patch {
                // Hotkeys change only through set_hotkey (it validates and registers).
                if obj.contains_key(key) && key != "hotkeys" {
                    obj.insert(key.clone(), v.clone());
                }
            }
        }
        serde_json::from_value::<Self>(value)
            .map(Self::sanitized)
            .map_err(|e| format!("invalid settings: {e}"))
    }

    pub fn media_filter(&self) -> MediaFilter {
        MediaFilter {
            enabled: self.media_session_enabled,
            ignored_apps: self.ignored_apps.clone(),
        }
    }
}

pub struct AppSettingsState {
    settings: Mutex<AppSettings>,
    paused: AtomicBool,
}

impl AppSettingsState {
    pub fn get(&self) -> AppSettings {
        match self.settings.lock() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        }
    }

    fn set(&self, s: AppSettings) {
        match self.settings.lock() {
            Ok(mut g) => *g = s,
            Err(p) => *p.into_inner() = s,
        }
    }
}

fn load(app: &AppHandle) -> AppSettings {
    let Ok(store) = app.store(STORE_FILE) else {
        log::warn!("settings: cannot open store, using defaults");
        return AppSettings::default();
    };
    store
        .get(KEY_SETTINGS)
        .and_then(|v| {
            serde_json::from_value::<AppSettings>(v)
                .map_err(|e| log::warn!("settings: ignoring invalid stored settings: {e}"))
                .ok()
        })
        .unwrap_or_default()
        .sanitized()
}

fn save(app: &AppHandle, s: &AppSettings) {
    let store = match app.store(STORE_FILE) {
        Ok(store) => store,
        Err(e) => {
            log::warn!("settings: cannot open store: {e}");
            return;
        }
    };
    match serde_json::to_value(s) {
        Ok(v) => store.set(KEY_SETTINGS, v),
        Err(e) => {
            log::warn!("settings: cannot serialize: {e}");
            return;
        }
    }
    if let Err(e) = store.save() {
        log::warn!("settings: saving failed: {e}");
    }
}

/// Loads the settings and applies the media filter. Call before anything reads them.
pub fn init(app: &AppHandle) -> AppSettings {
    let settings = load(app);
    media_source::set_filter(settings.media_filter());
    app.manage(AppSettingsState {
        settings: Mutex::new(settings.clone()),
        paused: AtomicBool::new(false),
    });
    settings
}

pub fn get(app: &AppHandle) -> AppSettings {
    app.try_state::<AppSettingsState>()
        .map(|s| s.get())
        .unwrap_or_default()
}

/// Stores, applies and broadcasts new settings.
pub fn commit(app: &AppHandle, next: AppSettings) -> AppSettings {
    let next = next.sanitized();
    if let Some(state) = app.try_state::<AppSettingsState>() {
        state.set(next.clone());
    }
    media_source::set_filter(next.media_filter());
    save(app, &next);
    if let Err(e) = app.emit(SETTINGS_EVENT, &next) {
        log::warn!("settings: emit failed: {e}");
    }
    next
}

pub fn is_paused(app: &AppHandle) -> bool {
    app.try_state::<AppSettingsState>()
        .is_some_and(|s| s.paused.load(Ordering::SeqCst))
}

/// "Pause lyrics": the overlay shows nothing until resumed. Not persisted.
pub fn set_paused(app: &AppHandle, paused: bool) {
    if let Some(state) = app.try_state::<AppSettingsState>() {
        state.paused.store(paused, Ordering::SeqCst);
    }
    log::info!("lyrics {}", if paused { "paused" } else { "resumed" });
    if let Err(e) = app.emit(PAUSED_EVENT, paused) {
        log::warn!("settings: emit paused failed: {e}");
    }
}

pub fn toggle_paused(app: &AppHandle) {
    set_paused(app, !is_paused(app));
}

// ---------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn get_app_settings(app: AppHandle<Wry>) -> AppSettings {
    get(&app)
}

#[tauri::command]
pub fn update_app_settings(
    app: AppHandle<Wry>,
    patch: serde_json::Value,
) -> Result<AppSettings, String> {
    let next = get(&app).merged(&patch)?;
    Ok(commit(&app, next))
}

#[tauri::command]
pub fn get_lyrics_paused(app: AppHandle<Wry>) -> bool {
    is_paused(&app)
}

#[tauri::command]
pub fn set_lyrics_paused(app: AppHandle<Wry>, paused: bool) {
    set_paused(&app, paused);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_have_both_sources_on_and_ignore_calls() {
        let s = AppSettings::default();
        assert!(s.extension_enabled && s.media_session_enabled);
        assert!(!s.start_minimized && !s.first_run_done);
        assert_eq!(s.ignored_apps, vec!["Teams", "Zoom"]);
        let v = serde_json::to_value(&s).unwrap_or_default();
        assert_eq!(v["mediaSessionEnabled"], true);
        assert_eq!(v["ignoredApps"][0], "Teams");
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s: AppSettings =
            serde_json::from_value(json!({ "startMinimized": true })).unwrap_or_default();
        assert!(s.start_minimized);
        assert!(s.extension_enabled);
    }

    #[test]
    fn ignore_list_is_trimmed_deduplicated_and_bounded() {
        let s = AppSettings {
            ignored_apps: vec![
                " Teams ".into(),
                "teams".into(),
                String::new(),
                "x".repeat(300),
            ],
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(s.ignored_apps.len(), 2);
        assert_eq!(s.ignored_apps[0], "Teams");
        assert_eq!(s.ignored_apps[1].len(), MAX_ENTRY_LEN);

        let many = AppSettings {
            ignored_apps: (0..80).map(|i| format!("app{i}")).collect(),
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(many.ignored_apps.len(), MAX_IGNORED);
    }

    #[test]
    fn merge_ignores_unknown_keys_and_hotkeys() {
        let s = AppSettings::default();
        let next = s
            .merged(&json!({
                "mediaSessionEnabled": false,
                "bogus": 1,
                "hotkeys": { "toggle-overlay": "Ctrl+KeyQ" }
            }))
            .unwrap_or_default();
        assert!(!next.media_session_enabled);
        assert!(next.hotkeys.is_empty());
        assert!(s.merged(&json!("nope")).is_err());
        assert!(s.merged(&json!({ "startMinimized": "yes" })).is_err());
    }

    #[test]
    fn media_filter_follows_settings() {
        let s = AppSettings {
            media_session_enabled: false,
            ..AppSettings::default()
        };
        let f = s.media_filter();
        assert!(!f.enabled);
        assert_eq!(f.ignored_apps, vec!["Teams", "Zoom"]);
    }
}
