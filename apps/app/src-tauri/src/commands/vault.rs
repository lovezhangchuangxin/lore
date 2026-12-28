use std::path::Path;

use lore_core::read_text_file;
use lore_vault::{
    SaveMode, SaveReceipt, VaultTree, VaultWriter, WriteOutcome, resolve_content_path,
};
use tauri::ipc::Response;

use super::{CommandError, join_error};

fn open_frame(
    request_id: String,
    vault_path: &str,
    rel_path: &str,
) -> Result<Vec<u8>, CommandError> {
    let root = Path::new(vault_path);
    let (path, kind) = resolve_content_path(root, rel_path)?;
    let file = read_text_file(&path)?;
    super::encode_frame(request_id, rel_path, kind, file, None)
}

#[tauri::command]
pub async fn scan_vault(vault_path: String) -> Result<VaultTree, CommandError> {
    tauri::async_runtime::spawn_blocking(move || lore_vault::scan_vault(Path::new(&vault_path)))
        .await
        .map_err(join_error)?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn open_file(
    request_id: String,
    vault_path: String,
    rel_path: String,
) -> Result<Response, CommandError> {
    let frame = tauri::async_runtime::spawn_blocking(move || {
        open_frame(request_id, &vault_path, &rel_path)
    })
    .await
    .map_err(join_error)??;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn read_document_image(
    vault_path: String,
    rel_path: String,
) -> Result<Response, CommandError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        lore_vault::read_document_image(Path::new(&vault_path), &rel_path)
    })
    .await
    .map_err(join_error)??;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn save_file(
    request: lore_core::ipc::Request,
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
    content: String,
    mode: SaveMode,
) -> lore_core::ipc::Reply<WriteOutcome<SaveReceipt>> {
    let target = Some(rel_path.clone());
    if let Err(error) = crate::commands::check_content(&request, &content) {
        return request.reply(target, error.rejected());
    }
    let result = super::write_task(move || {
        let data = match super::data::app_data_dir(&app) {
            Ok(data) => data,
            Err(err) => return err.rejected(),
        };
        WriteOutcome::from(
            VaultWriter::new(&data, Path::new(&vault_path), &vault_id, &[])
                .save_content(&rel_path, &content, mode)
                .map(SaveReceipt::from),
        )
    })
    .await;
    request.reply(target, result)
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
