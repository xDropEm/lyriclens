//! Global hotkeys. Defaults live in one table so they can be made configurable later.

use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

use crate::overlay::{self, OverlayMode, OFFSET_STEP_MS};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    ToggleOverlay,
    ToggleMode,
    OffsetLater,
    OffsetEarlier,
    ResetOffset,
}

const CTRL_ALT: Modifiers = Modifiers::CONTROL.union(Modifiers::ALT);

/// Default bindings: (action, key, label for logs).
const DEFAULTS: [(Action, Code, &str); 5] = [
    (Action::ToggleOverlay, Code::KeyL, "Ctrl+Alt+L"),
    (Action::ToggleMode, Code::KeyE, "Ctrl+Alt+E"),
    (Action::OffsetLater, Code::ArrowUp, "Ctrl+Alt+Up"),
    (Action::OffsetEarlier, Code::ArrowDown, "Ctrl+Alt+Down"),
    (Action::ResetOffset, Code::Digit0, "Ctrl+Alt+0"),
];

fn shortcut(code: Code) -> Shortcut {
    Shortcut::new(Some(CTRL_ALT), code)
}

fn action_for(s: &Shortcut) -> Option<Action> {
    DEFAULTS
        .iter()
        .find(|(_, code, _)| shortcut(*code) == *s)
        .map(|(action, _, _)| *action)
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
    for (_, code, label) in DEFAULTS {
        match app.global_shortcut().register(shortcut(code)) {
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
        Action::ResetOffset => overlay::modify(app, |s| s.offset_ms = 0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_default_maps_back_to_its_action() {
        for (action, code, _) in DEFAULTS {
            assert_eq!(action_for(&shortcut(code)), Some(action));
        }
    }

    #[test]
    fn other_shortcuts_are_ignored() {
        assert_eq!(
            action_for(&Shortcut::new(Some(Modifiers::CONTROL), Code::KeyL)),
            None
        );
        assert_eq!(action_for(&shortcut(Code::KeyQ)), None);
    }
}
