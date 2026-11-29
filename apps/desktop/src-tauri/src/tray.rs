//! System tray icon. Left-click toggles the overlay; the menu has Show overlay, Lock
//! overlay, Open LyricLens, Settings, Pause lyrics and Quit. The check marks follow the
//! real state (hotkeys and the main window change it too) by listening to the events.

use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Listener, Manager, Wry};

use crate::app_settings;
use crate::overlay::{self, OverlayMode, OverlaySettings};

/// main ← Rust: which page to show ("settings", "now-playing").
pub const NAVIGATE_EVENT: &str = "app:navigate";

const ID_SHOW: &str = "show-overlay";
const ID_LOCK: &str = "lock-overlay";
const ID_OPEN: &str = "open";
const ID_SETTINGS: &str = "settings";
const ID_PAUSE: &str = "pause-lyrics";
const ID_QUIT: &str = "quit";

struct TrayItems {
    show: CheckMenuItem<Wry>,
    lock: CheckMenuItem<Wry>,
    pause: CheckMenuItem<Wry>,
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let settings = overlay_settings(app);
    let show = CheckMenuItem::with_id(
        app,
        ID_SHOW,
        "Show overlay",
        true,
        overlay::is_visible(app),
        None::<&str>,
    )?;
    let lock = CheckMenuItem::with_id(
        app,
        ID_LOCK,
        "Lock overlay (click-through)",
        true,
        settings.mode == OverlayMode::Locked,
        None::<&str>,
    )?;
    let pause = CheckMenuItem::with_id(
        app,
        ID_PAUSE,
        "Pause lyrics",
        true,
        app_settings::is_paused(app),
        None::<&str>,
    )?;
    let open = MenuItem::with_id(app, ID_OPEN, "Open LyricLens", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, ID_SETTINGS, "Settings…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, ID_QUIT, "Quit LyricLens", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &lock,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &settings_item,
            &pause,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("LyricLens")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(on_menu)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                overlay::toggle_visible(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;

    app.manage(TrayItems { show, lock, pause });

    // Keep the check marks in sync with changes made elsewhere.
    let h = app.clone();
    app.listen_any(overlay::VISIBILITY_EVENT, move |_| sync(&h));
    let h = app.clone();
    app.listen_any(overlay::SETTINGS_EVENT, move |_| sync(&h));
    let h = app.clone();
    app.listen_any(app_settings::PAUSED_EVENT, move |_| sync(&h));
    Ok(())
}

fn overlay_settings(app: &AppHandle) -> OverlaySettings {
    overlay::current_settings(app)
}

fn sync(app: &AppHandle) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    let locked = overlay_settings(app).mode == OverlayMode::Locked;
    let _ = items.show.set_checked(overlay::is_visible(app));
    let _ = items.lock.set_checked(locked);
    let _ = items.pause.set_checked(app_settings::is_paused(app));
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        ID_SHOW => overlay::toggle_visible(app),
        ID_LOCK => overlay::modify(app, |s| {
            s.mode = match s.mode {
                OverlayMode::Locked => OverlayMode::Edit,
                OverlayMode::Edit => OverlayMode::Locked,
            };
        }),
        ID_OPEN => {
            crate::show_main_window(app);
            let _ = app.emit(NAVIGATE_EVENT, "now-playing");
        }
        ID_SETTINGS => {
            crate::show_main_window(app);
            let _ = app.emit(NAVIGATE_EVENT, "settings");
        }
        ID_PAUSE => app_settings::toggle_paused(app),
        ID_QUIT => {
            log::info!("quit from tray");
            app.exit(0);
        }
        _ => {}
    }
    // A CheckMenuItem toggles itself on click; put it back to the real state.
    sync(app);
}
