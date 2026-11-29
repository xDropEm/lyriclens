//! Global hotkeys: defaults, user rebinding (stored in the app settings) and conflict
//! detection. A binding conflicts when another LyricLens action already uses the same
//! shortcut (checked here) or when Windows / another app owns it (registration fails).

use std::str::FromStr;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::app_settings;
use crate::overlay::{self, OverlayMode, OFFSET_COARSE_STEP_MS, OFFSET_STEP_MS};

/// Asks the overlay to align the first sung line with the current position.
pub const SYNC_FIRST_LINE_EVENT: &str = "overlay:sync-first-line";
/// Asks the main window to open the "Wrong lyrics?" search dialog.
pub const WRONG_LYRICS_EVENT: &str = "lyrics:wrong-lyrics";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    ToggleOverlay,
    ToggleMode,
    OffsetLater,
    OffsetEarlier,
    OffsetLaterCoarse,
    OffsetEarlierCoarse,
    ResetOffset,
    SyncFirstLine,
    WrongLyrics,
    PauseLyrics,
}

/// (action, stable id, label, default accelerator). Accelerators use KeyboardEvent.code
/// key names, which the global-shortcut parser understands.
pub const ACTIONS: [(Action, &str, &str, &str); 10] = [
    (
        Action::ToggleOverlay,
        "toggle-overlay",
        "Show / hide overlay",
        "Ctrl+Alt+KeyL",
    ),
    (
        Action::ToggleMode,
        "toggle-mode",
        "Lock / unlock overlay",
        "Ctrl+Alt+KeyE",
    ),
    (
        Action::OffsetLater,
        "offset-later",
        "Lyrics later (+0.25 s)",
        "Ctrl+Alt+ArrowUp",
    ),
    (
        Action::OffsetEarlier,
        "offset-earlier",
        "Lyrics earlier (−0.25 s)",
        "Ctrl+Alt+ArrowDown",
    ),
    (
        Action::OffsetLaterCoarse,
        "offset-later-coarse",
        "Lyrics later (+5 s)",
        "Ctrl+Alt+Shift+ArrowUp",
    ),
    (
        Action::OffsetEarlierCoarse,
        "offset-earlier-coarse",
        "Lyrics earlier (−5 s)",
        "Ctrl+Alt+Shift+ArrowDown",
    ),
    (
        Action::ResetOffset,
        "reset-offset",
        "Reset offset",
        "Ctrl+Alt+Digit0",
    ),
    (
        Action::SyncFirstLine,
        "sync-first-line",
        "Singing starts now",
        "Ctrl+Alt+KeyS",
    ),
    (
        Action::WrongLyrics,
        "wrong-lyrics",
        "Wrong lyrics?",
        "Ctrl+Alt+KeyW",
    ),
    (
        Action::PauseLyrics,
        "pause-lyrics",
        "Pause / resume lyrics",
        "Ctrl+Alt+KeyP",
    ),
];

pub fn action_id(action: Action) -> &'static str {
    ACTIONS
        .iter()
        .find(|(a, ..)| *a == action)
        .map_or("", |(_, id, ..)| id)
}

pub fn action_by_id(id: &str) -> Option<Action> {
    ACTIONS.iter().find(|(_, i, ..)| *i == id).map(|(a, ..)| *a)
}

fn default_accelerator(action: Action) -> &'static str {
    ACTIONS
        .iter()
        .find(|(a, ..)| *a == action)
        .map_or("", |(.., d)| d)
}

/// Parses an accelerator ("Ctrl+Alt+KeyL"). Requires a modifier unless the key is F1–F24.
pub fn parse_accelerator(accelerator: &str) -> Result<Shortcut, String> {
    let s = accelerator.trim();
    if s.is_empty() {
        return Err("empty shortcut".into());
    }
    let shortcut =
        Shortcut::from_str(s).map_err(|e| format!("“{s}” is not a valid shortcut: {e}"))?;
    let key = s.rsplit('+').next().unwrap_or("").to_ascii_uppercase();
    let function_key = key.len() >= 2
        && key.starts_with('F')
        && key[1..].parse::<u8>().is_ok_and(|n| (1..=24).contains(&n));
    if shortcut.mods.is_empty() && !function_key {
        return Err("add Ctrl, Alt, Shift or Win (only F1–F24 work alone)".into());
    }
    Ok(shortcut)
}

/// The accelerator for each action: the user's override, else the default. "" = unbound.
pub fn effective_bindings(
    overrides: &std::collections::BTreeMap<String, String>,
) -> Vec<(Action, String)> {
    ACTIONS
        .iter()
        .map(|(action, id, _, default)| {
            let acc = overrides
                .get(*id)
                .cloned()
                .unwrap_or_else(|| (*default).to_string());
            (*action, acc)
        })
        .collect()
}

/// Another action already using `shortcut`, ignoring `except`.
pub fn conflicting_action(
    bindings: &[(Action, Option<Shortcut>)],
    shortcut: &Shortcut,
    except: Action,
) -> Option<Action> {
    bindings
        .iter()
        .find(|(a, s)| *a != except && s.as_ref() == Some(shortcut))
        .map(|(a, _)| *a)
}

// ---------------------------------------------------------------------------
// Runtime state

#[derive(Debug, Clone)]
struct Binding {
    action: Action,
    accelerator: String,
    shortcut: Option<Shortcut>,
    registered: bool,
    error: Option<String>,
}

#[derive(Default)]
pub struct HotkeyState(Mutex<Vec<Binding>>);

impl HotkeyState {
    fn with<T>(&self, f: impl FnOnce(&mut Vec<Binding>) -> T) -> T {
        match self.0.lock() {
            Ok(mut g) => f(&mut g),
            Err(p) => f(&mut p.into_inner()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyInfo {
    pub action: &'static str,
    pub label: &'static str,
    /// "" = unbound.
    pub accelerator: String,
    pub default_accelerator: &'static str,
    pub registered: bool,
    /// Why it is not active (taken by another app, invalid, …).
    pub error: Option<String>,
}

fn info_list(bindings: &[Binding]) -> Vec<HotkeyInfo> {
    bindings
        .iter()
        .map(|b| {
            let (_, id, label, default) = ACTIONS
                .iter()
                .find(|(a, ..)| *a == b.action)
                .copied()
                .unwrap_or((b.action, "", "", ""));
            HotkeyInfo {
                action: id,
                label,
                accelerator: b.accelerator.clone(),
                default_accelerator: default,
                registered: b.registered,
                error: b.error.clone(),
            }
        })
        .collect()
}

pub fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, s, event: ShortcutEvent| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            let action = app.try_state::<HotkeyState>().and_then(|st| {
                st.with(|list| {
                    list.iter()
                        .find(|b| b.shortcut.as_ref() == Some(s))
                        .map(|b| b.action)
                })
            });
            if let Some(action) = action {
                run(app, action);
            }
        })
        .build()
}

fn try_register(app: &AppHandle, shortcut: Shortcut) -> Result<(), String> {
    app.global_shortcut()
        .register(shortcut)
        .map_err(|e| format!("in use by Windows or another app ({e})"))
}

/// Registers the bindings from the app settings. One that is taken by another app or
/// conflicts with an earlier binding is recorded with its error; the others still work.
pub fn register_all(app: &AppHandle) {
    let overrides = app_settings::get(app).hotkeys;
    let mut list: Vec<Binding> = Vec::new();
    for (action, accelerator) in effective_bindings(&overrides) {
        let mut b = Binding {
            action,
            accelerator: accelerator.clone(),
            shortcut: None,
            registered: false,
            error: None,
        };
        if !accelerator.is_empty() {
            match parse_accelerator(&accelerator) {
                Ok(sc) => {
                    let taken: Vec<(Action, Option<Shortcut>)> =
                        list.iter().map(|x| (x.action, x.shortcut)).collect();
                    if let Some(other) = conflicting_action(&taken, &sc, action) {
                        b.error = Some(format!("also bound to “{}”", label_of(other)));
                    } else {
                        b.shortcut = Some(sc);
                        match try_register(app, sc) {
                            Ok(()) => b.registered = true,
                            Err(e) => b.error = Some(e),
                        }
                    }
                }
                Err(e) => b.error = Some(e),
            }
        }
        match (&b.error, b.registered) {
            (_, true) => log::info!("hotkeys: registered {accelerator}"),
            (Some(e), _) => log::warn!("hotkeys: {accelerator} not active: {e}"),
            (None, false) => {}
        }
        list.push(b);
    }
    match app.try_state::<HotkeyState>() {
        Some(state) => state.with(|l| *l = list),
        None => {
            app.manage(HotkeyState(Mutex::new(list)));
        }
    }
}

fn label_of(action: Action) -> &'static str {
    ACTIONS
        .iter()
        .find(|(a, ..)| *a == action)
        .map_or("?", |(_, _, l, _)| l)
}

/// Rebinds one action. "" unbinds it. Errors leave the old binding in place.
fn rebind(app: &AppHandle, action: Action, accelerator: &str) -> Result<(), String> {
    let accelerator = accelerator.trim().to_string();
    let state = app.try_state::<HotkeyState>().ok_or("hotkeys not ready")?;
    let new_shortcut = if accelerator.is_empty() {
        None
    } else {
        Some(parse_accelerator(&accelerator)?)
    };

    let (old, others) = state.with(|list| {
        let old = list.iter().find(|b| b.action == action).cloned();
        let others: Vec<(Action, Option<Shortcut>)> =
            list.iter().map(|b| (b.action, b.shortcut)).collect();
        (old, others)
    });
    if let Some(sc) = &new_shortcut {
        if let Some(other) = conflicting_action(&others, sc, action) {
            return Err(format!("already used by “{}”", label_of(other)));
        }
    }

    let old_shortcut = old.as_ref().and_then(|b| b.shortcut);
    let old_registered = old.as_ref().is_some_and(|b| b.registered);
    let same = old_shortcut.is_some() && old_shortcut == new_shortcut;
    if !same {
        if let (Some(sc), true) = (old_shortcut, old_registered) {
            let _ = app.global_shortcut().unregister(sc);
        }
    }
    let mut registered = same && old_registered;
    if let (Some(sc), false) = (new_shortcut, registered) {
        if let Err(e) = try_register(app, sc) {
            // Put the old one back so a failed change costs nothing.
            if let (Some(old_sc), true) = (old_shortcut, old_registered) {
                let _ = try_register(app, old_sc);
            }
            return Err(e);
        }
        registered = true;
    }
    state.with(|list| {
        if let Some(b) = list.iter_mut().find(|b| b.action == action) {
            b.accelerator = accelerator.clone();
            b.shortcut = new_shortcut;
            b.registered = registered;
            b.error = None;
        }
    });

    let mut settings = app_settings::get(app);
    let id = action_id(action).to_string();
    if accelerator == default_accelerator(action) {
        settings.hotkeys.remove(&id);
    } else {
        settings.hotkeys.insert(id, accelerator.clone());
    }
    app_settings::commit(app, settings);
    log::info!(
        "hotkeys: {} → {}",
        label_of(action),
        if accelerator.is_empty() {
            "(none)"
        } else {
            &accelerator
        }
    );
    Ok(())
}

fn run(app: &AppHandle, action: Action) {
    log::debug!("hotkeys: {action:?}");
    match action {
        Action::ToggleOverlay => overlay::toggle_visible(app),
        Action::ToggleMode => overlay::modify(app, |s| {
            s.mode = match s.mode {
                OverlayMode::Locked => OverlayMode::Edit,
                OverlayMode::Edit => OverlayMode::Locked,
            };
        }),
        Action::OffsetLater => overlay::modify(app, |s| s.offset_ms += OFFSET_STEP_MS),
        Action::OffsetEarlier => overlay::modify(app, |s| s.offset_ms -= OFFSET_STEP_MS),
        Action::OffsetLaterCoarse => {
            overlay::modify(app, |s| s.offset_ms += OFFSET_COARSE_STEP_MS);
        }
        Action::OffsetEarlierCoarse => {
            overlay::modify(app, |s| s.offset_ms -= OFFSET_COARSE_STEP_MS);
        }
        Action::ResetOffset => overlay::modify(app, |s| s.offset_ms = 0),
        // The overlay knows the lyrics and the playback clock, so it computes the offset.
        Action::SyncFirstLine => {
            if let Err(e) = app.emit(SYNC_FIRST_LINE_EVENT, ()) {
                log::warn!("hotkeys: emit {SYNC_FIRST_LINE_EVENT} failed: {e}");
            }
        }
        // The dialog lives in the main window: bring it forward, then ask it to open.
        Action::WrongLyrics => {
            crate::show_main_window(app);
            if let Err(e) = app.emit(WRONG_LYRICS_EVENT, ()) {
                log::warn!("hotkeys: emit {WRONG_LYRICS_EVENT} failed: {e}");
            }
        }
        Action::PauseLyrics => app_settings::toggle_paused(app),
    }
}

// ---------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn get_hotkeys(app: AppHandle<Wry>) -> Vec<HotkeyInfo> {
    app.try_state::<HotkeyState>()
        .map(|s| s.with(|l| info_list(l)))
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_hotkey(
    app: AppHandle<Wry>,
    action: String,
    accelerator: String,
) -> Result<Vec<HotkeyInfo>, String> {
    let action = action_by_id(&action).ok_or("unknown action")?;
    rebind(&app, action, &accelerator)?;
    Ok(get_hotkeys(app))
}

#[tauri::command]
pub fn reset_hotkeys(app: AppHandle<Wry>) -> Vec<HotkeyInfo> {
    if let Some(state) = app.try_state::<HotkeyState>() {
        let registered: Vec<Shortcut> = state.with(|l| {
            l.iter()
                .filter(|b| b.registered)
                .filter_map(|b| b.shortcut)
                .collect()
        });
        for sc in registered {
            let _ = app.global_shortcut().unregister(sc);
        }
    }
    let mut settings = app_settings::get(&app);
    settings.hotkeys.clear();
    app_settings::commit(&app, settings);
    register_all(&app);
    get_hotkeys(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use tauri_plugin_global_shortcut::{Code, Modifiers};

    #[test]
    fn every_default_parses_and_maps_back_to_its_action() {
        for (action, id, _, default) in ACTIONS {
            assert!(parse_accelerator(default).is_ok(), "{default}");
            assert_eq!(action_by_id(id), Some(action));
            assert_eq!(action_id(action), id);
        }
    }

    #[test]
    fn defaults_are_unique() {
        let parsed: Vec<(Action, Option<Shortcut>)> = ACTIONS
            .iter()
            .map(|(a, _, _, d)| (*a, parse_accelerator(d).ok()))
            .collect();
        for (a, s) in &parsed {
            let s = s.as_ref().expect("parses");
            assert_eq!(conflicting_action(&parsed, s, *a), None, "{a:?}");
        }
    }

    #[test]
    fn parses_keyboard_event_codes_and_classic_names() {
        let sc = parse_accelerator("Ctrl+Alt+KeyL").expect("valid");
        assert_eq!(
            sc,
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyL)
        );
        assert_eq!(
            parse_accelerator("ctrl+alt+shift+ArrowUp").ok(),
            Some(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
                Code::ArrowUp
            ))
        );
        assert!(parse_accelerator("Ctrl+Alt+L").is_ok());
    }

    #[test]
    fn rejects_bad_or_modifier_less_shortcuts() {
        assert!(parse_accelerator("").is_err());
        assert!(parse_accelerator("Ctrl+Alt+Nope").is_err());
        assert!(parse_accelerator("KeyL").is_err());
        assert!(parse_accelerator("F9").is_ok());
        assert!(parse_accelerator("F25").is_err());
    }

    #[test]
    fn detects_conflicts_with_other_actions_only() {
        let l = parse_accelerator("Ctrl+Alt+KeyL").ok();
        let e = parse_accelerator("Ctrl+Alt+KeyE").ok();
        let bindings = vec![(Action::ToggleOverlay, l), (Action::ToggleMode, e)];
        let wanted = parse_accelerator("Ctrl+Alt+L").expect("valid");
        assert_eq!(
            conflicting_action(&bindings, &wanted, Action::ToggleMode),
            Some(Action::ToggleOverlay)
        );
        // Rebinding an action to its own shortcut is not a conflict.
        assert_eq!(
            conflicting_action(&bindings, &wanted, Action::ToggleOverlay),
            None
        );
    }

    #[test]
    fn overrides_replace_defaults_and_empty_unbinds() {
        let mut o = BTreeMap::new();
        o.insert("toggle-overlay".to_string(), "Ctrl+Shift+KeyO".to_string());
        o.insert("pause-lyrics".to_string(), String::new());
        let b = effective_bindings(&o);
        assert_eq!(b.len(), ACTIONS.len());
        assert_eq!(b[0], (Action::ToggleOverlay, "Ctrl+Shift+KeyO".to_string()));
        assert!(b
            .iter()
            .any(|(a, acc)| *a == Action::PauseLyrics && acc.is_empty()));
        assert!(b
            .iter()
            .any(|(a, acc)| *a == Action::ToggleMode && acc == "Ctrl+Alt+KeyE"));
    }
}
