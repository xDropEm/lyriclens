pub mod media_source;

use std::sync::Mutex;

use media_source::NowPlaying;
use tauri::{Emitter, Manager};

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

fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let builder = tauri_plugin_log::Builder::new().level(log::LevelFilter::Info);
    let builder = if cfg!(debug_assertions) {
        builder.level_for("lyriclens_lib", log::LevelFilter::Debug)
    } else {
        builder
    };
    builder.build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(log_plugin())
        .manage(NowPlayingState::default())
        .invoke_handler(tauri::generate_handler![get_now_playing])
        .setup(|app| {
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LyricLens");
}
