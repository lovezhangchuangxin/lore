use std::path::{Path, PathBuf};
#[cfg(target_os = "android")]
use std::time::{SystemTime, UNIX_EPOCH};

use super::{CommandError, write_task};
use lore_vault::{MutationReceipt, VaultMutation, VaultWriter, WriteOutcome};

/// Android's document picker returns `content://` URIs. Copy those bytes to a
/// cache file the vault importer can read; desktop paths pass through.
#[cfg(target_os = "android")]
fn materialize_import_source(
    app: &tauri::AppHandle,
    source_path: &str,
    kind: &str,
) -> Result<(PathBuf, Option<PathBuf>), CommandError> {
    use std::str::FromStr;
    use tauri::Manager;
    use tauri_plugin_fs::{FilePath, FsExt};

    if !source_path.starts_with("content://") && !source_path.starts_with("file://") {
        return Ok((PathBuf::from(source_path), None));
    }
    let path = FilePath::from_str(source_path)
        .map_err(|_| CommandError::new("unsupported-format", "无法读取所选文件地址"))?;
    let bytes = app
        .fs()
        .read(path)
        .map_err(|err| CommandError::new("io", format!("无法读取所选文件：{err}")))?;
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve cache dir: {err}")))?;
    std::fs::create_dir_all(&base)
        .map_err(|err| CommandError::new("io", format!("无法创建导入缓存目录：{err}")))?;
    let ext = if kind == "document" && source_path.to_ascii_lowercase().ends_with(".md") {
        "md"
    } else {
        "txt"
    };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp = base.join(format!(".lore-import-{}-{nanos}.{ext}", std::process::id()));
    lore_core::text::write_bytes_new(&temp, &bytes)
        .map_err(|err| CommandError::new("io", format!("无法缓存所选文件：{err}")))?;
    Ok((temp.clone(), Some(temp)))
}

#[cfg(not(target_os = "android"))]
fn materialize_import_source(
    _app: &tauri::AppHandle,
    source_path: &str,
    _kind: &str,
) -> Result<(PathBuf, Option<PathBuf>), CommandError> {
    Ok((PathBuf::from(source_path), None))
}

#[tauri::command]
pub async fn source_token(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    selection: lore_vault::SourceSelection,
    accepted: Vec<lore_vault::SourceVersion>,
) -> Result<String, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let data = super::data::app_data_dir(&app)?;
        VaultWriter::new(&data, Path::new(&vault_path), &vault_id, &[])
            .source_token(&selection, &accepted)
            .map_err(Into::into)
    })
    .await
    .map_err(super::join_error)?
}

#[tauri::command]
pub async fn mutate_vault(
    request: lore_core::ipc::Request,
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    mut change: VaultMutation,
    open_paths: Vec<String>,
) -> lore_core::ipc::Reply<WriteOutcome<MutationReceipt>> {
    let target = None;
    if let VaultMutation::SaveDocumentAs { content, .. } = &change
        && let Err(error) = crate::commands::check_content(&request, content)
    {
        return request.reply(target, error.rejected());
    }
    let result = write_task(move || {
        let data = match super::data::app_data_dir(&app) {
            Ok(data) => data,
            Err(err) => return err.rejected(),
        };
        let source = match &mut change {
            VaultMutation::ImportBook { source_path, .. } => Some((source_path, "book")),
            VaultMutation::ImportDocument { source_path, .. } => Some((source_path, "document")),
            _ => None,
        };
        let mut cache = None;
        if let Some((source, kind)) = source {
            match materialize_import_source(&app, source, kind) {
                Ok((path, temp)) => {
                    *source = path.to_string_lossy().into_owned();
                    cache = temp;
                }
                Err(err) => return err.rejected(),
            }
        }
        let mut result =
            VaultWriter::new(&data, Path::new(&vault_path), &vault_id, &open_paths).apply(change);
        if let Some(temp) = cache
            && let Err(err) = std::fs::remove_file(temp)
            && let Ok(receipt) = &mut result
        {
            receipt.warning = Some(format!("导入已完成，导入缓存清理失败：{err}"));
        }
        WriteOutcome::from(result)
    })
    .await;
    request.reply(target, result)
}
