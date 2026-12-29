//! Fonts the user imported. Each copy lives in `<app data>/fonts/` under a
//! UUID and reaches the WebView as plain bytes.

use std::path::PathBuf;

use lore_core::font_file;
use tauri::Manager;
use tauri::ipc::Response;

use super::{CommandError, join_error, read_selected_file};

fn fonts_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))?
        .join("fonts"))
}

/// Copy a font the user picked into the app data directory.
#[tauri::command]
pub async fn import_font(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<font_file::StoredFont, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_selected_file(&app, &source_path)?;
        font_file::import(&fonts_dir(&app)?, &source_path, &bytes).map_err(CommandError::from)
    })
    .await
    .map_err(join_error)?
}

/// The stored bytes, sent as they are so the WebView can hand them to `FontFace`.
#[tauri::command]
pub async fn read_font(app: tauri::AppHandle, id: String) -> Result<Response, CommandError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        font_file::read(&fonts_dir(&app)?, &id).map_err(CommandError::from)
    })
    .await
    .map_err(join_error)??;
    Ok(Response::new(bytes))
}

/// Remove a stored copy. Returns `false` when it was already gone.
#[tauri::command]
pub async fn remove_font(app: tauri::AppHandle, id: String) -> Result<bool, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        font_file::remove(&fonts_dir(&app)?, &id).map_err(CommandError::from)
    })
    .await
    .map_err(join_error)?
}
