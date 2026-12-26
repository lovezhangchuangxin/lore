use std::path::Path;

use lore_core::{SaveResult, read_text_file};
use lore_vault::{SaveMode, VaultTree, resolve_content_path};
use tauri::ipc::Response;

use super::{CommandError, join_error};

fn open_frame(vault_path: &str, rel_path: &str) -> Result<Vec<u8>, CommandError> {
    let root = Path::new(vault_path);
    let (path, kind) = resolve_content_path(root, rel_path)?;
    let file = read_text_file(&path)?;
    super::encode_frame(rel_path, kind, file, None)
}

#[tauri::command]
pub async fn scan_vault(vault_path: String) -> Result<VaultTree, CommandError> {
    tauri::async_runtime::spawn_blocking(move || lore_vault::scan_vault(Path::new(&vault_path)))
        .await
        .map_err(join_error)?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn open_file(vault_path: String, rel_path: String) -> Result<Response, CommandError> {
    let frame = tauri::async_runtime::spawn_blocking(move || open_frame(&vault_path, &rel_path))
        .await
        .map_err(join_error)??;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn save_file(
    vault_path: String,
    rel_path: String,
    content: String,
    mode: SaveMode,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::save_content(Path::new(&vault_path), &rel_path, &content, mode)
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}

/// Phase-0 fallback for Android, where `tauri-plugin-dialog` cannot pick folders.
#[tauri::command]
pub async fn pick_mobile_vault(app: tauri::AppHandle) -> Result<String, CommandError> {
    use tauri::Manager;
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))?;
    let vault = base.join("vault");
    let display = vault.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || std::fs::create_dir_all(&vault))
        .await
        .map_err(join_error)?
        .map_err(|err| CommandError::new("io", format!("failed to create dev vault: {err}")))?;
    Ok(display)
}

#[cfg(test)]
mod tests;
