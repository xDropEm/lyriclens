//! Small OS integrations behind commands: start with Windows, logs folder, the
//! extension guide link, cache database size, and file dialogs for corrections
//! export / import. Everything goes through Tauri plugins (no platform code here).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Where the extension's install / pairing steps are documented.
pub const EXTENSION_GUIDE_URL: &str =
    "https://github.com/xDropEm/lyriclens/blob/main/apps/extension/README.md";
/// Must match `DB_URL` in db.rs (a relative `sqlite:` path lives in the app config dir).
const DB_FILE: &str = "lyriclens.db";
/// Imports larger than this are refused (a corrections file is a few KB).
const MAX_IMPORT_BYTES: u64 = 5 * 1024 * 1024;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub fn get_autostart(app: AppHandle<Wry>) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(err)
}

#[tauri::command]
pub fn set_autostart(app: AppHandle<Wry>, enabled: bool) -> Result<bool, String> {
    let launcher = app.autolaunch();
    if enabled {
        launcher.enable().map_err(err)?;
    } else {
        launcher.disable().map_err(err)?;
    }
    log::info!("start with Windows: {enabled}");
    launcher.is_enabled().map_err(err)
}

fn log_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_log_dir().map_err(err)
}

#[tauri::command]
pub fn get_log_dir(app: AppHandle<Wry>) -> Result<String, String> {
    Ok(log_dir(&app)?.display().to_string())
}

#[tauri::command]
pub fn open_logs_folder(app: AppHandle<Wry>) -> Result<(), String> {
    let dir = log_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    app.opener()
        .open_path(dir.display().to_string(), None::<&str>)
        .map_err(err)
}

#[tauri::command]
pub fn open_extension_guide(app: AppHandle<Wry>) -> Result<(), String> {
    app.opener()
        .open_url(EXTENSION_GUIDE_URL, None::<&str>)
        .map_err(err)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheFileInfo {
    pub path: String,
    /// Database plus its WAL / shared-memory files, in bytes.
    pub bytes: u64,
}

#[tauri::command]
pub fn get_cache_file_info(app: AppHandle<Wry>) -> Result<CacheFileInfo, String> {
    let dir = app.path().app_config_dir().map_err(err)?;
    let db = dir.join(DB_FILE);
    let bytes = ["", "-wal", "-shm"]
        .iter()
        .filter_map(|suffix| std::fs::metadata(dir.join(format!("{DB_FILE}{suffix}"))).ok())
        .map(|m| m.len())
        .sum();
    Ok(CacheFileInfo {
        path: db.display().to_string(),
        bytes,
    })
}

/// Asks where to save and writes `contents`. Returns the path, or None if cancelled.
#[tauri::command]
pub async fn export_corrections(
    app: AppHandle<Wry>,
    contents: String,
) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Export offsets and manual matches")
        .set_file_name("lyriclens-corrections.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file();
    let Some(path) = picked else { return Ok(None) };
    let path = path.into_path().map_err(err)?;
    std::fs::write(&path, contents).map_err(err)?;
    log::info!("exported corrections to {}", path.display());
    Ok(Some(path.display().to_string()))
}

/// Asks for a file and returns its text, or None if cancelled.
#[tauri::command]
pub async fn import_corrections(app: AppHandle<Wry>) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Import offsets and manual matches")
        .add_filter("JSON", &["json"])
        .blocking_pick_file();
    let Some(path) = picked else { return Ok(None) };
    let path = path.into_path().map_err(err)?;
    let size = std::fs::metadata(&path).map_err(err)?.len();
    if size > MAX_IMPORT_BYTES {
        return Err(format!("file is too large ({size} bytes)"));
    }
    let text = std::fs::read_to_string(&path).map_err(err)?;
    log::info!("importing corrections from {}", path.display());
    Ok(Some(text))
}
