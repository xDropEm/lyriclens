//! The lyrics overlay window: creation, placement, click-through mode, settings and
//! persistence. Rust is the source of truth for `OverlaySettings`; every change is saved
//! to the `overlay.json` store and broadcast as the `overlay:settings` event.
//!
//! Platform-neutral (Tauri APIs only).

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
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
/// Moves within this long after we placed the window are ours, not the user's.
const PLACEMENT_GRACE_MS: i64 = 1_500;
const MAX_MONITOR_NAME: usize = 200;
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

/// Where the overlay sits on its monitor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PositionPreset {
    #[default]
    BottomCenter,
    TopCenter,
    /// Wherever the user dragged it (saved geometry).
    Custom,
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
    /// Soft drop shadow behind the text (in addition to the outline).
    pub text_shadow: bool,
    pub position_preset: PositionPreset,
    /// Monitor name (e.g. `\.\DISPLAY2`); None = primary. Kept while unplugged.
    pub monitor: Option<String>,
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
            text_shadow: true,
            position_preset: PositionPreset::BottomCenter,
            monitor: None,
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
        if self
            .monitor
            .as_ref()
            .is_some_and(|m| m.trim().is_empty() || m.len() > MAX_MONITOR_NAME)
        {
            self.monitor = None;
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
    preset_geometry(PositionPreset::BottomCenter, work, scale, None)
}

/// The overlay at a preset position on `work`. `size` keeps the user's size (physical
/// pixels); otherwise the default size. Always fits inside `work`. `Custom` is treated
/// as bottom centre (callers use the saved geometry for it).
pub fn preset_geometry(
    preset: PositionPreset,
    work: Rect,
    scale: f64,
    size: Option<(u32, u32)>,
) -> OverlayGeometry {
    let (w, h) = size.unwrap_or((scaled(DEFAULT_WIDTH, scale), scaled(DEFAULT_HEIGHT, scale)));
    let width = w.max(MIN_SIZE).min(work.width.max(1));
    let height = h.max(MIN_SIZE / 2).min(work.height.max(1));
    let margin = i64::from(scaled(DEFAULT_MARGIN, scale));
    let x = i64::from(work.x) + (i64::from(work.width) - i64::from(width)) / 2;
    let y = match preset {
        PositionPreset::TopCenter => i64::from(work.y) + margin,
        PositionPreset::BottomCenter | PositionPreset::Custom => {
            i64::from(work.y) + i64::from(work.height) - i64::from(height) - margin
        }
    };
    let max_y = i64::from(work.y) + i64::from(work.height) - i64::from(height);
    OverlayGeometry {
        x: clamp_i32(x),
        y: clamp_i32(y.min(max_y).max(i64::from(work.y))),
        width,
        height,
    }
}

/// One monitor as placement sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct MonitorInfo {
    pub name: String,
    pub work: Rect,
    pub scale: f64,
    pub primary: bool,
}

/// The wanted monitor if connected, else the primary, else the first. The flag is true
/// when the wanted monitor is missing (unplugged) and a fallback was used.
pub fn pick_monitor<'a>(
    wanted: Option<&str>,
    monitors: &'a [MonitorInfo],
) -> Option<(&'a MonitorInfo, bool)> {
    if let Some(name) = wanted {
        if let Some(m) = monitors.iter().find(|m| m.name == name) {
            return Some((m, false));
        }
    }
    let fallback = monitors.iter().find(|m| m.primary).or(monitors.first())?;
    Some((fallback, wanted.is_some()))
}

/// Where the overlay goes for these settings. Custom keeps the saved geometry while it is
/// on screen; presets use the chosen monitor (primary while it is unplugged).
pub fn plan_placement(
    settings: &OverlaySettings,
    saved: Option<OverlayGeometry>,
    monitors: &[MonitorInfo],
) -> Option<OverlayGeometry> {
    let areas: Vec<Rect> = monitors.iter().map(|m| m.work).collect();
    if settings.position_preset == PositionPreset::Custom {
        if let Some(g) = saved.filter(|g| is_on_screen(*g, &areas)) {
            return Some(g);
        }
    }
    let (monitor, _) = pick_monitor(settings.monitor.as_deref(), monitors)?;
    let size = saved.map(|g| (g.width, g.height));
    Some(preset_geometry(
        settings.position_preset,
        monitor.work,
        monitor.scale,
        size,
    ))
}

/// "Display 2" from a Windows device name like `\.\DISPLAY2`; otherwise the name, or
/// "Display <n>" for an unnamed monitor.
pub fn monitor_label(name: &str, index: usize) -> String {
    let upper = name.to_ascii_uppercase();
    if let Some(pos) = upper.rfind("DISPLAY") {
        let digits = &name[pos + "DISPLAY".len()..];
        if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
            return format!("Display {digits}");
        }
    }
    if name.trim().is_empty() {
        format!("Display {}", index + 1)
    } else {
        name.to_string()
    }
}

/// Changes when monitors are plugged / unplugged or their work areas change.
pub fn monitor_signature(monitors: &[MonitorInfo]) -> String {
    monitors
        .iter()
        .map(|m| {
            format!(
                "{}@{},{} {}x{} {}{}",
                m.name,
                m.work.x,
                m.work.y,
                m.work.width,
                m.work.height,
                m.scale,
                if m.primary { "*" } else { "" }
            )
        })
        .collect::<Vec<_>>()
        .join(";")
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
    /// Unix ms until which Moved/Resized events come from our own placement.
    placing_until_ms: AtomicI64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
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
        placing_until_ms: AtomicI64::new(0),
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

    place_overlay(app, &window);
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
        let mut signature: Option<String> = None;
        loop {
            tick.tick().await;
            let Some(w) = overlay_window(&handle) else {
                break;
            };
            // Monitor plugged / unplugged / rearranged: place the overlay again (moves it
            // to the primary while its monitor is missing, and back when it returns).
            let now = monitor_signature(&monitor_infos(&w));
            if signature.as_ref().is_some_and(|s| *s != now) {
                log::info!("overlay: monitors changed, re-placing");
                place_overlay(&handle, &w);
            }
            signature = Some(now);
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

/// Connected monitors with their work areas (taskbar excluded).
fn monitor_infos(window: &WebviewWindow) -> Vec<MonitorInfo> {
    let primary = window
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let wa = m.work_area();
            let name = m.name().cloned().unwrap_or_else(|| format!("monitor-{i}"));
            MonitorInfo {
                primary: primary.as_deref() == Some(name.as_str()),
                name,
                work: Rect {
                    x: wa.position.x,
                    y: wa.position.y,
                    width: wa.size.width,
                    height: wa.size.height,
                },
                scale: m.scale_factor(),
            }
        })
        .collect()
}

/// Puts the overlay where its settings say (preset / monitor / saved custom geometry).
fn place_overlay(app: &AppHandle, window: &WebviewWindow) {
    let settings = app
        .try_state::<OverlayState>()
        .map(|s| s.settings())
        .unwrap_or_default();
    let monitors = monitor_infos(window);
    if let Some((m, true)) = pick_monitor(settings.monitor.as_deref(), &monitors) {
        log::info!(
            "overlay: monitor {:?} not connected, using {}",
            settings.monitor,
            m.name
        );
    }
    let saved = store_get::<OverlayGeometry>(app, KEY_GEOMETRY);
    let Some(g) = plan_placement(&settings, saved, &monitors) else {
        log::warn!("overlay: no monitor information, keeping current placement");
        return;
    };
    if let Some(state) = app.try_state::<OverlayState>() {
        state
            .placing_until_ms
            .store(now_ms() + PLACEMENT_GRACE_MS, Ordering::SeqCst);
    }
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

        // Dragged or resized by the user (only possible in edit mode): it is now a custom
        // position on whatever monitor it ended up on.
        let settings = state.settings();
        let ours = now_ms() < state.placing_until_ms.load(Ordering::SeqCst);
        if settings.mode != OverlayMode::Edit || ours {
            return;
        }
        let monitor = w
            .current_monitor()
            .ok()
            .flatten()
            .and_then(|m| m.name().cloned());
        if settings.position_preset != PositionPreset::Custom || settings.monitor != monitor {
            modify(&handle, |s| {
                s.position_preset = PositionPreset::Custom;
                s.monitor = monitor;
            });
        }
    });
}

/// Applies a settings change everywhere: state, store, window mode, and the event.
fn commit(app: &AppHandle, next: OverlaySettings) -> OverlaySettings {
    let Some(state) = app.try_state::<OverlayState>() else {
        return next;
    };
    let prev = state.settings();
    state.set_settings(next.clone());
    if let Some(w) = overlay_window(app) {
        if prev.mode != next.mode {
            apply_mode(&w, next.mode);
        }
        if prev.position_preset != next.position_preset || prev.monitor != next.monitor {
            place_overlay(app, &w);
        }
    }
    store_set(app, KEY_SETTINGS, &next);
    if let Err(e) = app.emit(SETTINGS_EVENT, &next) {
        log::warn!("overlay: emit settings failed: {e}");
    }
    next
}

pub fn current_settings(app: &AppHandle) -> OverlaySettings {
    app.try_state::<OverlayState>()
        .map(|s| s.settings())
        .unwrap_or_default()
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

/// Back to the bottom centre of the primary monitor at the default size.
#[tauri::command]
pub fn reset_overlay_position(app: AppHandle<Wry>) -> Result<(), String> {
    let w = overlay_window(&app).ok_or("overlay window missing")?;
    if let Ok(store) = app.store(STORE_FILE) {
        store.delete(KEY_GEOMETRY);
        if let Err(e) = store.save() {
            log::warn!("overlay: saving store failed: {e}");
        }
    }
    modify(&app, |s| {
        s.position_preset = PositionPreset::BottomCenter;
        s.monitor = None;
    });
    place_overlay(&app, &w);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorSummary {
    pub name: String,
    pub label: String,
    pub primary: bool,
    /// The overlay is on this monitor now.
    pub current: bool,
    pub width: u32,
    pub height: u32,
}

#[tauri::command]
pub fn list_monitors(app: AppHandle<Wry>) -> Result<Vec<MonitorSummary>, String> {
    let w = overlay_window(&app).ok_or("overlay window missing")?;
    let current = w
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    Ok(monitor_infos(&w)
        .into_iter()
        .enumerate()
        .map(|(i, m)| MonitorSummary {
            label: monitor_label(&m.name, i),
            primary: m.primary,
            current: current.as_deref() == Some(m.name.as_str()),
            width: m.work.width,
            height: m.work.height,
            name: m.name,
        })
        .collect())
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

    fn mon(name: &str, x: i32, w: u32, h: u32, primary: bool) -> MonitorInfo {
        MonitorInfo {
            name: name.into(),
            work: Rect {
                x,
                y: 0,
                width: w,
                height: h,
            },
            scale: 1.0,
            primary,
        }
    }

    fn two_monitors() -> Vec<MonitorInfo> {
        vec![
            mon(r"\\.\DISPLAY1", 0, 1920, 1040, true),
            mon(r"\\.\DISPLAY2", 1920, 2560, 1400, false),
        ]
    }

    #[test]
    fn top_preset_sits_below_the_top_edge() {
        let work = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let g = preset_geometry(PositionPreset::TopCenter, work, 1.0, None);
        assert_eq!((g.x, g.y, g.width, g.height), (510, 24, 900, 200));
        let b = preset_geometry(PositionPreset::BottomCenter, work, 1.0, Some((600, 150)));
        assert_eq!(
            (b.x, b.y, b.width, b.height),
            (660, 1040 - 150 - 24, 600, 150)
        );
    }

    #[test]
    fn preset_keeps_user_size_but_fits_the_monitor() {
        let work = Rect {
            x: 0,
            y: 0,
            width: 800,
            height: 600,
        };
        let g = preset_geometry(PositionPreset::BottomCenter, work, 1.0, Some((5000, 5000)));
        assert_eq!((g.width, g.height), (800, 600));
        assert_eq!((g.x, g.y), (0, 0));
        let tiny = preset_geometry(PositionPreset::TopCenter, work, 1.0, Some((10, 10)));
        assert_eq!((tiny.width, tiny.height), (MIN_SIZE, MIN_SIZE / 2));
    }

    #[test]
    fn pick_monitor_prefers_the_wanted_one_and_falls_back_to_primary() {
        let ms = two_monitors();
        let (m, fallback) = pick_monitor(Some(r"\\.\DISPLAY2"), &ms).expect("some");
        assert_eq!((m.name.as_str(), fallback), (r"\\.\DISPLAY2", false));
        // Unplugged: primary, flagged as a fallback.
        let (m, fallback) = pick_monitor(Some(r"\\.\DISPLAY3"), &ms).expect("some");
        assert_eq!((m.name.as_str(), fallback), (r"\\.\DISPLAY1", true));
        let (m, fallback) = pick_monitor(None, &ms).expect("some");
        assert_eq!((m.name.as_str(), fallback), (r"\\.\DISPLAY1", false));
        assert!(pick_monitor(None, &[]).is_none());
        // No monitor marked primary: the first.
        let ms = vec![mon("A", 0, 100, 100, false), mon("B", 100, 100, 100, false)];
        assert_eq!(
            pick_monitor(None, &ms).map(|(m, _)| m.name.as_str()),
            Some("A")
        );
    }

    #[test]
    fn placement_uses_the_chosen_monitor() {
        let ms = two_monitors();
        let s = OverlaySettings {
            monitor: Some(r"\\.\DISPLAY2".into()),
            ..OverlaySettings::default()
        };
        let g = plan_placement(&s, None, &ms).expect("placed");
        assert_eq!(g.x, 1920 + (2560 - 900) / 2);
        assert_eq!(g.y, 1400 - 200 - 24);
    }

    #[test]
    fn placement_moves_to_primary_when_the_monitor_is_unplugged() {
        let only_primary = vec![mon(r"\\.\DISPLAY1", 0, 1920, 1040, true)];
        let s = OverlaySettings {
            monitor: Some(r"\\.\DISPLAY2".into()),
            ..OverlaySettings::default()
        };
        let g = plan_placement(&s, None, &only_primary).expect("placed");
        assert_eq!((g.x, g.y), (510, 1040 - 200 - 24));
    }

    #[test]
    fn custom_keeps_saved_geometry_only_while_it_is_on_screen() {
        let ms = two_monitors();
        let s = OverlaySettings {
            position_preset: PositionPreset::Custom,
            monitor: Some(r"\\.\DISPLAY2".into()),
            ..OverlaySettings::default()
        };
        let saved = OverlayGeometry {
            x: 2500,
            y: 300,
            width: 700,
            height: 180,
        };
        assert_eq!(plan_placement(&s, Some(saved), &ms), Some(saved));
        // Second monitor unplugged: the saved spot is off screen → primary, same size.
        let g = plan_placement(&s, Some(saved), &ms[..1]).expect("placed");
        assert_eq!((g.width, g.height), (700, 180));
        assert!(is_on_screen(g, &[ms[0].work]));
    }

    #[test]
    fn monitor_labels_and_signature() {
        assert_eq!(monitor_label(r"\\.\DISPLAY2", 0), "Display 2");
        assert_eq!(monitor_label("DELL U2720Q", 0), "DELL U2720Q");
        assert_eq!(monitor_label("", 2), "Display 3");
        let ms = two_monitors();
        assert_ne!(monitor_signature(&ms), monitor_signature(&ms[..1]));
        assert_eq!(monitor_signature(&ms), monitor_signature(&two_monitors()));
    }

    #[test]
    fn new_settings_fields_default_and_sanitize() {
        let s = OverlaySettings::default();
        assert!(s.text_shadow);
        assert_eq!(s.position_preset, PositionPreset::BottomCenter);
        let v = serde_json::to_value(&s).unwrap_or_default();
        assert_eq!(v["positionPreset"], "bottom-center");
        assert_eq!(v["monitor"], serde_json::Value::Null);
        let merged = s
            .merged(&json!({ "positionPreset": "top-center", "monitor": "  " }))
            .unwrap_or_default();
        assert_eq!(merged.position_preset, PositionPreset::TopCenter);
        assert_eq!(merged.monitor, None);
        assert!(s.merged(&json!({ "positionPreset": "left" })).is_err());
    }
}
