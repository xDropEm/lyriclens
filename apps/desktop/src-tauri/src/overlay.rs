//! The lyrics overlay window: creation, placement, click-through mode, settings and
//! persistence. Rust is the source of truth for `OverlaySettings`; every change is saved
//! to the `overlay.json` store and broadcast as the `overlay:settings` event.
//!
//! Platform-neutral (Tauri APIs only).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Wry,
};
use tauri_plugin_store::StoreExt;

pub const OVERLAY_LABEL: &str = "overlay";
pub const SETTINGS_EVENT: &str = "overlay:settings";
pub const VISIBILITY_EVENT: &str = "overlay:visibility";

const STORE_FILE: &str = "overlay.json";
const KEY_SETTINGS: &str = "settings";
const KEY_GEOMETRY: &str = "geometry";
const KEY_VISIBLE: &str = "visible";

const DEFAULT_WIDTH: f64 = 900.0;
const DEFAULT_HEIGHT: f64 = 200.0;
const DEFAULT_MARGIN: f64 = 24.0;
const MIN_SIZE: u32 = 120;
const GEOMETRY_SAVE_DELAY: Duration = Duration::from_millis(500);
const TOPMOST_REASSERT: Duration = Duration::from_secs(2);
pub const OFFSET_STEP_MS: i64 = 250;
pub const OFFSET_COARSE_STEP_MS: i64 = 5_000;
/// Wide enough for music videos with long spoken / instrumental intros.
const OFFSET_LIMIT_MS: i64 = 300_000;

// ---------------------------------------------------------------------------
// Settings

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OverlayMode {
    /// Click-through, nothing interactive.
    #[default]
    Locked,
    /// Cursor events on; the overlay can be moved and resized.
    Edit,
}

/// Mirrors `OverlaySettings` in packages/core/src/overlay.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OverlaySettings {
    pub mode: OverlayMode,
    /// Positive = lyrics later.
    pub offset_ms: i64,
    pub lines_before: u8,
    pub lines_after: u8,
    pub font_size_px: f64,
    pub font_family: String,
    pub text_color: String,
    pub highlight_color: String,
    pub background_opacity: f64,
    /// Show lyrics in English letters (romanized LRCLIB uploads / transliteration).
    pub romanize: bool,
}

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            mode: OverlayMode::Locked,
            offset_ms: 0,
            lines_before: 1,
            lines_after: 1,
            font_size_px: 34.0,
            font_family: "\"Segoe UI\", system-ui, sans-serif".into(),
            text_color: "#ffffff".into(),
            highlight_color: "#ffd54a".into(),
            background_opacity: 0.35,
            romanize: true,
        }
    }
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

impl OverlaySettings {
    /// Clamps every field into its valid range; invalid values fall back to defaults.
    pub fn sanitized(mut self) -> Self {
        let d = Self::default();
        self.offset_ms = self.offset_ms.clamp(-OFFSET_LIMIT_MS, OFFSET_LIMIT_MS);
        self.lines_before = self.lines_before.min(2);
        self.lines_after = self.lines_after.min(2);
        self.font_size_px = if self.font_size_px.is_finite() {
            self.font_size_px.clamp(14.0, 96.0)
        } else {
            d.font_size_px
        };
        self.background_opacity = if self.background_opacity.is_finite() {
            self.background_opacity.clamp(0.0, 1.0)
        } else {
            d.background_opacity
        };
        if self.font_family.trim().is_empty() || self.font_family.len() > 200 {
            self.font_family = d.font_family;
        }
        if !is_hex_color(&self.text_color) {
            self.text_color = d.text_color;
        }
        if !is_hex_color(&self.highlight_color) {
            self.highlight_color = d.highlight_color;
        }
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
                if obj.contains_key(key) {
                    obj.insert(key.clone(), v.clone());
                }
            }
        }
        serde_json::from_value::<Self>(value)
            .map(Self::sanitized)
            .map_err(|e| format!("invalid overlay settings: {e}"))
    }
}

// ---------------------------------------------------------------------------
// Geometry (pure helpers, unit-tested)

/// Outer position and inner size of the overlay, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct OverlayGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// A monitor work area (excludes the taskbar), physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn scaled(logical: f64, scale: f64) -> u32 {
    let px = (logical * scale).round();
    if px.is_finite() && px > 0.0 {
        px.min(f64::from(u32::MAX)) as u32
    } else {
        1
    }
}

/// 900×200 (logical) at the bottom centre of `work`, `DEFAULT_MARGIN` above its bottom edge.
pub fn default_geometry(work: Rect, scale: f64) -> OverlayGeometry {
    let width = scaled(DEFAULT_WIDTH, scale).min(work.width.max(1));
    let height = scaled(DEFAULT_HEIGHT, scale).min(work.height.max(1));
    let margin = i64::from(scaled(DEFAULT_MARGIN, scale));
    let x = i64::from(work.x) + (i64::from(work.width) - i64::from(width)) / 2;
    let y = i64::from(work.y) + i64::from(work.height) - i64::from(height) - margin;
    OverlayGeometry {
        x: clamp_i32(x),
        y: clamp_i32(y.max(i64::from(work.y))),
        width,
        height,
    }
}

fn clamp_i32(v: i64) -> i32 {
    v.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

/// True when the saved geometry is usable: a sane size and its centre on some work area.
pub fn is_on_screen(g: OverlayGeometry, work_areas: &[Rect]) -> bool {
    if g.width < MIN_SIZE || g.height < MIN_SIZE / 2 {
        return false;
    }
    let cx = i64::from(g.x) + i64::from(g.width) / 2;
    let cy = i64::from(g.y) + i64::from(g.height) / 2;
    work_areas.iter().any(|r| {
        let (rx, ry) = (i64::from(r.x), i64::from(r.y));
        cx >= rx && cx < rx + i64::from(r.width) && cy >= ry && cy < ry + i64::from(r.height)
    })
}

// ---------------------------------------------------------------------------
// Runtime state

pub struct OverlayState {
    settings: Mutex<OverlaySettings>,
    geometry_generation: AtomicU64,
}

impl OverlayState {
    fn settings(&self) -> OverlaySettings {
        match self.settings.lock() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        }
    }

    fn set_settings(&self, s: OverlaySettings) {
        match self.settings.lock() {
            Ok(mut g) => *g = s,
            Err(p) => *p.into_inner() = s,
        }
    }
}

fn overlay_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(OVERLAY_LABEL)
}

fn store_get<T: for<'de> Deserialize<'de>>(app: &AppHandle, key: &str) -> Option<T> {
    let store = app
        .store(STORE_FILE)
        .map_err(|e| log::warn!("overlay: cannot open store: {e}"))
        .ok()?;
    let value = store.get(key)?;
    serde_json::from_value(value)
        .map_err(|e| log::warn!("overlay: ignoring invalid stored {key}: {e}"))
        .ok()
}

fn store_set<T: Serialize>(app: &AppHandle, key: &str, value: &T) {
    let store = match app.store(STORE_FILE) {
        Ok(s) => s,
        Err(e) => {
            log::warn!("overlay: cannot open store: {e}");
            return;
        }
    };
    match serde_json::to_value(value) {
        Ok(v) => store.set(key, v),
        Err(e) => {
            log::warn!("overlay: cannot serialize {key}: {e}");
            return;
        }
    }
    if let Err(e) = store.save() {
        log::warn!("overlay: saving store failed: {e}");
    }
}

/// Loads settings, creates the overlay window, and starts the topmost watchdog.
pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let settings = store_get::<OverlaySettings>(app, KEY_SETTINGS)
        .unwrap_or_default()
        .sanitized();
    app.manage(OverlayState {
        settings: Mutex::new(settings.clone()),
        geometry_generation: AtomicU64::new(0),
    });

    let window =
        WebviewWindowBuilder::new(app, OVERLAY_LABEL, WebviewUrl::App("index.html".into()))
            .title("LyricLens Overlay")
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(true)
            .shadow(false)
            .focusable(false)
            .focused(false)
            .visible(false)
            .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
            .build()?;

    place(&window, store_get::<OverlayGeometry>(app, KEY_GEOMETRY));
    apply_mode(&window, settings.mode);
    if store_get::<bool>(app, KEY_VISIBLE).unwrap_or(true) {
        if let Err(e) = window.show() {
            log::warn!("overlay: show failed: {e}");
        }
    }
    log::info!("overlay: window created (mode {:?})", settings.mode);

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(TOPMOST_REASSERT);
        loop {
            tick.tick().await;
            let Some(w) = overlay_window(&handle) else {
                break;
            };
            // A fullscreen browser that gets activated can be raised above other topmost
            // windows; re-asserting puts the overlay back on top without activating it.
            if w.is_visible().unwrap_or(false) {
                if let Err(e) = w.set_always_on_top(true) {
                    log::debug!("overlay: re-assert topmost failed: {e}");
                }
            }
        }
    });
    Ok(())
}

fn work_areas(window: &WebviewWindow) -> Vec<Rect> {
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let wa = m.work_area();
            Rect {
                x: wa.position.x,
                y: wa.position.y,
                width: wa.size.width,
                height: wa.size.height,
            }
        })
        .collect()
}

fn primary_default(window: &WebviewWindow) -> Option<OverlayGeometry> {
    let monitor = window.primary_monitor().ok().flatten()?;
    let wa = monitor.work_area();
    Some(default_geometry(
        Rect {
            x: wa.position.x,
            y: wa.position.y,
            width: wa.size.width,
            height: wa.size.height,
        },
        monitor.scale_factor(),
    ))
}

/// Applies saved geometry if it is still on screen, else the default position.
fn place(window: &WebviewWindow, saved: Option<OverlayGeometry>) {
    let areas = work_areas(window);
    let geometry = saved
        .filter(|g| is_on_screen(*g, &areas))
        .or_else(|| primary_default(window));
    let Some(g) = geometry else {
        log::warn!("overlay: no monitor information, keeping default placement");
        return;
    };
    if let Err(e) = window.set_size(PhysicalSize::new(g.width, g.height)) {
        log::warn!("overlay: set_size failed: {e}");
    }
    if let Err(e) = window.set_position(PhysicalPosition::new(g.x, g.y)) {
        log::warn!("overlay: set_position failed: {e}");
    }
}

fn apply_mode(window: &WebviewWindow, mode: OverlayMode) {
    if let Err(e) = window.set_ignore_cursor_events(mode == OverlayMode::Locked) {
        log::warn!("overlay: set_ignore_cursor_events failed: {e}");
    }
}

/// Called for Moved/Resized events of the overlay: saves geometry after it settles.
pub fn on_geometry_changed(app: &AppHandle) {
    let Some(state) = app.try_state::<OverlayState>() else {
        return;
    };
    let generation = state.geometry_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(GEOMETRY_SAVE_DELAY).await;
        let Some(state) = handle.try_state::<OverlayState>() else {
            return;
        };
        if state.geometry_generation.load(Ordering::SeqCst) != generation {
            return; // superseded by a later move/resize
        }
        let Some(w) = overlay_window(&handle) else {
            return;
        };
        let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else {
            return;
        };
        if w.is_minimized().unwrap_or(false) {
            return;
        }
        let g = OverlayGeometry {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        };
        store_set(&handle, KEY_GEOMETRY, &g);
        log::debug!("overlay: saved geometry {g:?}");
    });
}

/// Applies a settings change everywhere: state, store, window mode, and the event.
fn commit(app: &AppHandle, next: OverlaySettings) -> OverlaySettings {
    let Some(state) = app.try_state::<OverlayState>() else {
        return next;
    };
    let prev = state.settings();
    state.set_settings(next.clone());
    if prev.mode != next.mode {
        if let Some(w) = overlay_window(app) {
            apply_mode(&w, next.mode);
        }
    }
    store_set(app, KEY_SETTINGS, &next);
    if let Err(e) = app.emit(SETTINGS_EVENT, &next) {
        log::warn!("overlay: emit settings failed: {e}");
    }
    next
}

/// Changes settings with a closure (used by hotkeys).
pub fn modify(app: &AppHandle, f: impl FnOnce(&mut OverlaySettings)) {
    let Some(state) = app.try_state::<OverlayState>() else {
        return;
    };
    let mut s = state.settings();
    f(&mut s);
    commit(app, s.sanitized());
}

pub fn set_visible(app: &AppHandle, visible: bool) -> Result<bool, String> {
    let w = overlay_window(app).ok_or("overlay window missing")?;
    let result = if visible { w.show() } else { w.hide() };
    result.map_err(|e| e.to_string())?;
    store_set(app, KEY_VISIBLE, &visible);
    if let Err(e) = app.emit(VISIBILITY_EVENT, visible) {
        log::warn!("overlay: emit visibility failed: {e}");
    }
    Ok(visible)
}

pub fn is_visible(app: &AppHandle) -> bool {
    overlay_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

pub fn toggle_visible(app: &AppHandle) {
    if let Err(e) = set_visible(app, !is_visible(app)) {
        log::warn!("overlay: toggle visibility failed: {e}");
    }
}

// ---------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn get_overlay_settings(app: AppHandle<Wry>) -> OverlaySettings {
    app.try_state::<OverlayState>()
        .map(|s| s.settings())
        .unwrap_or_default()
}

#[tauri::command]
pub fn update_overlay_settings(
    app: AppHandle<Wry>,
    patch: serde_json::Value,
) -> Result<OverlaySettings, String> {
    let state = app
        .try_state::<OverlayState>()
        .ok_or("overlay not initialised")?;
    let next = state.settings().merged(&patch)?;
    Ok(commit(&app, next))
}

#[tauri::command]
pub fn set_overlay_visible(app: AppHandle<Wry>, visible: bool) -> Result<bool, String> {
    set_visible(&app, visible)
}

#[tauri::command]
pub fn get_overlay_visible(app: AppHandle<Wry>) -> bool {
    is_visible(&app)
}

#[tauri::command]
pub fn reset_overlay_position(app: AppHandle<Wry>) -> Result<(), String> {
    let w = overlay_window(&app).ok_or("overlay window missing")?;
    place(&w, None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_serialize_camel_case() {
        let v = serde_json::to_value(OverlaySettings::default()).unwrap_or_default();
        assert_eq!(v["mode"], "locked");
        assert_eq!(v["offsetMs"], 0);
        assert_eq!(v["linesBefore"], 1);
        assert_eq!(v["highlightColor"], "#ffd54a");
        assert_eq!(v["backgroundOpacity"], 0.35);
        assert_eq!(v["romanize"], true);
    }

    #[test]
    fn sanitize_clamps_ranges() {
        let s = OverlaySettings {
            offset_ms: 999_999,
            lines_before: 9,
            lines_after: 3,
            font_size_px: 500.0,
            background_opacity: -1.0,
            ..OverlaySettings::default()
        }
        .sanitized();
        assert_eq!(s.offset_ms, 300_000);
        assert_eq!(s.lines_before, 2);
        assert_eq!(s.lines_after, 2);
        assert_eq!(s.font_size_px, 96.0);
        assert_eq!(s.background_opacity, 0.0);
    }

    #[test]
    fn sanitize_rejects_bad_strings_and_nan() {
        let s = OverlaySettings {
            text_color: "red".into(),
            highlight_color: "#12345g".into(),
            font_family: "   ".into(),
            font_size_px: f64::NAN,
            background_opacity: f64::INFINITY,
            ..OverlaySettings::default()
        }
        .sanitized();
        let d = OverlaySettings::default();
        assert_eq!(s.text_color, d.text_color);
        assert_eq!(s.highlight_color, d.highlight_color);
        assert_eq!(s.font_family, d.font_family);
        assert_eq!(s.font_size_px, d.font_size_px);
        assert_eq!(s.background_opacity, d.background_opacity);
    }

    #[test]
    fn merge_applies_known_fields_only() {
        let s = OverlaySettings::default().merged(
            &json!({ "mode": "edit", "offsetMs": 500, "bogus": 1, "textColor": "#ABCDEF" }),
        );
        let s = s.unwrap_or_default();
        assert_eq!(s.mode, OverlayMode::Edit);
        assert_eq!(s.offset_ms, 500);
        assert_eq!(s.text_color, "#ABCDEF");
    }

    #[test]
    fn merge_rejects_non_objects_and_wrong_types() {
        assert!(OverlaySettings::default().merged(&json!(5)).is_err());
        assert!(OverlaySettings::default()
            .merged(&json!({ "mode": "floating" }))
            .is_err());
        assert!(OverlaySettings::default()
            .merged(&json!({ "linesBefore": -1 }))
            .is_err());
    }

    #[test]
    fn missing_fields_deserialize_to_defaults() {
        let s: OverlaySettings =
            serde_json::from_value(json!({ "offsetMs": 250 })).unwrap_or_default();
        assert_eq!(s.offset_ms, 250);
        assert_eq!(s.lines_after, 1);
        // settings saved before `romanize` existed default to romanizing
        assert!(s.romanize);
    }

    const WORK: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1032, // 1080 minus a 48 px taskbar
    };

    #[test]
    fn default_geometry_is_bottom_centre_above_taskbar() {
        let g = default_geometry(WORK, 1.0);
        assert_eq!(
            g,
            OverlayGeometry {
                x: 510,
                y: 1032 - 200 - 24,
                width: 900,
                height: 200
            }
        );
    }

    #[test]
    fn default_geometry_scales_with_dpi() {
        let work = Rect {
            x: 0,
            y: 0,
            width: 2880,
            height: 1728,
        };
        let g = default_geometry(work, 1.5);
        assert_eq!((g.width, g.height), (1350, 300));
        assert_eq!(g.x, (2880 - 1350) / 2);
        assert_eq!(g.y, 1728 - 300 - 36);
    }

    #[test]
    fn default_geometry_respects_monitor_offset_and_small_screens() {
        let work = Rect {
            x: -1280,
            y: 100,
            width: 800,
            height: 150,
        };
        let g = default_geometry(work, 1.0);
        assert_eq!((g.width, g.height), (800, 150));
        assert_eq!(g.x, -1280);
        assert_eq!(g.y, 100);
    }

    #[test]
    fn on_screen_checks_centre_and_size() {
        let ok = OverlayGeometry {
            x: 510,
            y: 808,
            width: 900,
            height: 200,
        };
        assert!(is_on_screen(ok, &[WORK]));
        let off = OverlayGeometry { x: 5000, ..ok };
        assert!(!is_on_screen(off, &[WORK]));
        let tiny = OverlayGeometry { width: 10, ..ok };
        assert!(!is_on_screen(tiny, &[WORK]));
        assert!(!is_on_screen(ok, &[]));
        let second = Rect { x: 1920, ..WORK };
        let on_second = OverlayGeometry { x: 2400, ..ok };
        assert!(is_on_screen(on_second, &[WORK, second]));
    }
}
