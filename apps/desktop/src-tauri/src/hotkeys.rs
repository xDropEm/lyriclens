//! Global hotkeys. Defaults live in one table so they can be made configurable later.

use tauri::{AppHandle, Emitter, Wry};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

use crate::overlay::{self, OverlayMode, OFFSET_COARSE_STEP_MS, OFFSET_STEP_MS};

/// Asks the overlay to align the first sung line with the current position.
pub const SYNC_FIRST_LINE_EVENT: &str = "overlay:sync-first-line";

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
}

const CTRL_ALT: Modifiers = Modifiers::CONTROL.union(Modifiers::ALT);
const CTRL_ALT_SHIFT: Modifiers = CTRL_ALT.union(Modifiers::SHIFT);

/// Default bindings: (action, modifiers, key, label for logs).
const DEFAULTS: [(Action, Modifiers, Code, &str); 8] = [
    (Action::ToggleOverlay, CTRL_ALT, Code::KeyL, "Ctrl+Alt+L"),
    (Action::ToggleMode, CTRL_ALT, Code::KeyE, "Ctrl+Alt+E"),
    (Action::OffsetLater, CTRL_ALT, Code::ArrowUp, "Ctrl+Alt+Up"),
    (
        Action::OffsetEarlier,
        CTRL_ALT,
        Code::ArrowDown,
        "Ctrl+Alt+Down",
    ),
    (
        Action::OffsetLaterCoarse,
        CTRL_ALT_SHIFT,
        Code::ArrowUp,
        "Ctrl+Alt+Shift+Up",
    ),
    (
        Action::OffsetEarlierCoarse,
        CTRL_ALT_SHIFT,
        Code::ArrowDown,
        "Ctrl+Alt+Shift+Down",
    ),
    (Action::ResetOffset, CTRL_ALT, Code::Digit0, "Ctrl+Alt+0"),
    (Action::SyncFirstLine, CTRL_ALT, Code::KeyS, "Ctrl+Alt+S"),
];

fn action_for(s: &Shortcut) -> Option<Action> {
    DEFAULTS
        .iter()
        .find(|(_, mods, code, _)| Shortcut::new(Some(*mods), *code) == *s)
        .map(|(action, _, _, _)| *action)
}

pub fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, s, event: ShortcutEvent| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if let Some(action) = action_for(s) {
                run(app, action);
            }
        })
        .build()
}

/// Registers the default shortcuts. One that is already taken by another app is logged
/// and skipped; the others still work.
pub fn register_defaults(app: &AppHandle) {
    for (_, mods, code, label) in DEFAULTS {
        match app
            .global_shortcut()
            .register(Shortcut::new(Some(mods), code))
        {
            Ok(()) => log::info!("hotkeys: registered {label}"),
            Err(e) => log::warn!("hotkeys: could not register {label}: {e}"),
        }
    }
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_default_maps_back_to_its_action() {
        for (action, mods, code, _) in DEFAULTS {
            assert_eq!(action_for(&Shortcut::new(Some(mods), code)), Some(action));
        }
    }

    #[test]
    fn shift_selects_the_coarse_step() {
        assert_eq!(
            action_for(&Shortcut::new(Some(CTRL_ALT_SHIFT), Code::ArrowUp)),
            Some(Action::OffsetLaterCoarse)
        );
        assert_eq!(
            action_for(&Shortcut::new(Some(CTRL_ALT), Code::ArrowUp)),
            Some(Action::OffsetLater)
        );
    }

    #[test]
    fn other_shortcuts_are_ignored() {
        assert_eq!(
            action_for(&Shortcut::new(Some(Modifiers::CONTROL), Code::KeyL)),
            None
        );
        assert_eq!(action_for(&Shortcut::new(Some(CTRL_ALT), Code::KeyQ)), None);
    }

    #[test]
    fn defaults_are_unique() {
        for (i, (_, m1, c1, _)) in DEFAULTS.iter().enumerate() {
            for (_, m2, c2, _) in DEFAULTS.iter().skip(i + 1) {
                assert!(!(m1 == m2 && c1 == c2), "duplicate binding {m1:?}+{c1:?}");
            }
        }
    }
}
