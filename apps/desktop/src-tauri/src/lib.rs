pub mod app_settings;
mod db;
pub mod extension_server;
mod hotkeys;
pub mod media_source;
pub mod overlay;
mod system;
mod tray;

use std::sync::Mutex;

use media_source::NowPlaying;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

/// Log files rotate at this size; the newest few are kept (app log dir).
const LOG_FILE_MAX_BYTES: u128 = 2 * 1024 * 1024;
const LOG_FILES_KEPT: usize = 5;

/// Latest value sent on the `now-playing` event, for `get_now_playing`.
#[derive(Default)]
struct NowPlayingState(Mutex<Option<NowPlaying>>);

impl NowPlayingState {
    fn get(&self) -> Option<NowPlaying> {
        match self.0.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    fn set(&self, value: Option<NowPlaying>) {
        match self.0.lock() {
            Ok(mut guard) => *guard = value,
            Err(poisoned) => *poisoned.into_inner() = value,
        }
    }
}

/// Returns the active media session, or null when nothing is playing.
#[tauri::command]
fn get_now_playing(state: tauri::State<'_, NowPlayingState>) -> Option<NowPlaying> {
    state.get()
}

/// Shows, restores and focuses the main (control) window.
pub fn show_main_window(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let builder = tauri_plugin_log::Builder::new()
        .clear_targets()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir {
                file_name: Some("lyriclens".into()),
            }),
        ])
        .max_file_size(LOG_FILE_MAX_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(LOG_FILES_KEPT))
        .level(log::LevelFilter::Info);
    let builder = if cfg!(debug_assertions) {
        builder.level_for("lyriclens_lib", log::LevelFilter::Debug)
    } else {
        builder
    };
    builder.build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(log_plugin())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(db::DB_URL, db::migrations())
                .build(),
        )
        .plugin(hotkeys::plugin())
        // The Run entry is named explicitly: the NSIS uninstall hook removes it by name.
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("LyricLens")
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(NowPlayingState::default())
        .invoke_handler(tauri::generate_handler![
            get_now_playing,
            overlay::get_overlay_settings,
            overlay::update_overlay_settings,
            overlay::set_overlay_visible,
            overlay::get_overlay_visible,
            overlay::reset_overlay_position,
            overlay::list_monitors,
            app_settings::get_app_settings,
            app_settings::update_app_settings,
            app_settings::get_lyrics_paused,
            app_settings::set_lyrics_paused,
            hotkeys::get_hotkeys,
            hotkeys::set_hotkey,
            hotkeys::reset_hotkeys,
            system::get_autostart,
            system::set_autostart,
            system::get_log_dir,
            system::open_logs_folder,
            system::open_extension_guide,
            system::get_cache_file_info,
            system::export_corrections,
            system::import_corrections,
            extension_server::server::get_extension_status,
            extension_server::server::list_extensions,
            extension_server::server::list_extension_pairings,
            extension_server::server::respond_extension_pairing,
            extension_server::server::forget_extension,
        ])
        .on_window_event(|window, event| match (window.label(), event) {
            // Closing the main window hides it to the tray; Quit is in the tray menu.
            ("main", WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                let _ = window.hide();
            }
            (overlay::OVERLAY_LABEL, WindowEvent::Moved(_) | WindowEvent::Resized(_)) => {
                overlay::on_geometry_changed(window.app_handle());
            }
            _ => {}
        })
        .setup(|app| {
            let settings = app_settings::init(app.handle());
            log::info!(
                "LyricLens {} starting (logs in {:?})",
                app.package_info().version,
                app.path().app_log_dir().ok()
            );

            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            media_source::spawn(tx);

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(now_playing) = rx.recv().await {
                    handle.state::<NowPlayingState>().set(now_playing.clone());
                    if let Err(e) = handle.emit("now-playing", &now_playing) {
                        log::warn!("failed to emit now-playing: {e}");
                    }
                }
            });

            if let Err(e) = overlay::init(app.handle()) {
                log::error!("overlay: failed to create window: {e}");
            }
            hotkeys::register_all(app.handle());
            extension_server::start(app.handle());
            if let Err(e) = tray::init(app.handle()) {
                log::error!("tray: failed to create icon: {e}");
            }
            // The main window starts hidden (tauri.conf.json); show it unless the user
            // wants to start in the tray. The first run (and a missing tray) always shows it.
            let has_tray = app.tray_by_id("main").is_some();
            if !settings.start_minimized || !settings.first_run_done || !has_tray {
                show_main_window(app.handle());
            }
            Ok(())
        })
        .run(tauri::generate_context!());
    // Start-up failed (e.g. WebView2 missing or broken): log and exit instead of panicking.
    if let Err(e) = result {
        log::error!("LyricLens failed to start: {e}");
        eprintln!("LyricLens failed to start: {e}");
        std::process::exit(1);
    }
}
