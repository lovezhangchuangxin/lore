use std::path::{Path, PathBuf};

use lore_core::{OpenChapterMeta, SaveResult, read_text_file, write_text_atomic_checked};
use lore_vault::{VaultTree, resolve_content_path};
use tauri::Manager;
use tauri::ipc::Response;

use super::data::WatchState;
use super::{CommandError, join_error};

fn open_frame(vault_path: &str, rel_path: &str) -> Result<Vec<u8>, CommandError> {
    let root = Path::new(vault_path);
    let (path, kind) = resolve_content_path(root, rel_path)?;
    let file = read_text_file(&path)?;
    let meta = OpenChapterMeta {
        rel_path: rel_path.to_string(),
        kind: kind.as_str().to_string(),
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtime_ms: file.mtime_ms,
        hash: file.hash,
    };
    let header = serde_json::to_vec(&meta)
        .map_err(|err| CommandError::internal(format!("failed to encode header: {err}")))?;
    let header_len = u32::try_from(header.len())
        .map_err(|_| CommandError::internal("document header is too large"))?;
    let mut frame = Vec::with_capacity(4 + header.len() + file.text.len());
    frame.extend_from_slice(&header_len.to_le_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(file.text.as_bytes());
    Ok(frame)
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

pub(crate) fn save_content(
    vault_path: &str,
    rel_path: &str,
    content: String,
    expected_mtime_ms: Option<i64>,
    expected_hash: Option<&str>,
) -> Result<(SaveResult, PathBuf), CommandError> {
    // A guarded save needs the file to still exist; an explicit overwrite
    // (`expected_mtime_ms: None`) skips every on-disk check and may recreate
    // an externally deleted file under its existing parent directory.
    let resolved = if expected_mtime_ms.is_some() {
        resolve_content_path(Path::new(vault_path), rel_path)
    } else {
        lore_vault::resolve_content_path_allow_missing(Path::new(vault_path), rel_path)
    };
    let (path, _) = match resolved {
        Ok(value) => value,
        Err(lore_vault::VaultError::NotFound(_)) => {
            return Err(CommandError::new(
                "conflict",
                "文件已不存在，可能被外部移动或删除。",
            ));
        }
        Err(err) => return Err(CommandError::from(err)),
    };
    let hash = if expected_mtime_ms.is_some() {
        expected_hash
    } else {
        None
    };
    let result = write_text_atomic_checked(&path, &content, expected_mtime_ms, hash)?;
    Ok((result, path))
}

#[tauri::command]
pub async fn save_file(
    app: tauri::AppHandle,
    vault_path: String,
    rel_path: String,
    content: String,
    expected_mtime_ms: Option<i64>,
    expected_hash: Option<String>,
) -> Result<SaveResult, CommandError> {
    let (result, path) = tauri::async_runtime::spawn_blocking(move || {
        save_content(
            &vault_path,
            &rel_path,
            content,
            expected_mtime_ms,
            expected_hash.as_deref(),
        )
    })
    .await
    .map_err(join_error)??;
    app.state::<WatchState>()
        .note_self_write(&path, &result.hash);
    Ok(result)
}

/// Phase-0 fallback for Android, where `tauri-plugin-dialog` cannot pick folders.
#[tauri::command]
pub async fn dev_vault_dir(app: tauri::AppHandle) -> Result<String, CommandError> {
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
