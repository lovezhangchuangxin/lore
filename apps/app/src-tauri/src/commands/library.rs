use std::path::{Path, PathBuf};
#[cfg(target_os = "android")]
use std::time::{SystemTime, UNIX_EPOCH};

use lore_vault as vault;
use lore_vault::{CreateResult, ImportBookResult, ImportDocumentResult, RenameResult, TreeResult};

use super::{CommandError, join_error};

async fn run<T, F>(task: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, vault::VaultError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(join_error)?
        .map_err(CommandError::from)
}

fn vault(vault_path: &str) -> PathBuf {
    PathBuf::from(vault_path)
}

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
    std::fs::write(&temp, bytes)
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
pub async fn create_book(vault_path: String, name: String) -> Result<CreateResult, CommandError> {
    run(move || vault::create_book(Path::new(&vault_path), &name)).await
}

#[tauri::command]
pub async fn create_volume(
    vault_path: String,
    book_rel_path: String,
    name: String,
) -> Result<CreateResult, CommandError> {
    run(move || vault::create_volume(&vault(&vault_path), &book_rel_path, &name)).await
}

#[tauri::command]
pub async fn create_chapter(
    vault_path: String,
    book_rel_path: String,
    title: String,
    volume: Option<String>,
) -> Result<CreateResult, CommandError> {
    run(move || {
        vault::create_chapter(
            &vault(&vault_path),
            &book_rel_path,
            &title,
            volume.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn create_directory(
    vault_path: String,
    parent_rel_path: Option<String>,
    name: String,
) -> Result<CreateResult, CommandError> {
    run(move || vault::create_directory(&vault(&vault_path), parent_rel_path.as_deref(), &name))
        .await
}

#[tauri::command]
pub async fn create_document(
    vault_path: String,
    parent_rel_path: Option<String>,
    title: String,
) -> Result<CreateResult, CommandError> {
    run(move || vault::create_document(&vault(&vault_path), parent_rel_path.as_deref(), &title))
        .await
}

#[tauri::command]
pub async fn rename_entry(
    vault_path: String,
    rel_path: String,
    new_name: String,
) -> Result<RenameResult, CommandError> {
    run(move || vault::rename_entry(&vault(&vault_path), &rel_path, &new_name)).await
}

#[tauri::command]
pub async fn rename_chapter_title(
    app: tauri::AppHandle,
    vault_path: String,
    rel_path: String,
    title: String,
) -> Result<TreeResult, CommandError> {
    let watch_vault = vault_path.clone();
    let watch_rel = rel_path.clone();
    let result =
        run(move || vault::rename_chapter_title(&vault(&vault_path), &rel_path, &title)).await?;
    // The title rewrite is an app-originated write; record its hash so the
    // watcher does not report it as an external modification.
    if let Ok((path, _)) = vault::resolve_content_path(Path::new(&watch_vault), &watch_rel)
        && let Ok(file) = lore_core::read_text_file(&path)
    {
        use tauri::Manager;
        app.state::<super::data::WatchState>()
            .note_self_write(&path, &file.hash);
    }
    Ok(result)
}

#[tauri::command]
pub async fn delete_entry(
    vault_path: String,
    rel_path: String,
) -> Result<TreeResult, CommandError> {
    run(move || vault::delete_entry(&vault(&vault_path), &rel_path)).await
}

#[tauri::command]
pub async fn import_book_from_txt(
    app: tauri::AppHandle,
    vault_path: String,
    source_path: String,
    name: String,
) -> Result<ImportBookResult, CommandError> {
    let (source, temp) = materialize_import_source(&app, &source_path, "book")?;
    // The book arrives as a folder renamed into the vault. Its path is recorded
    // first, so the watcher does not report that as an outside change and make
    // the tree scan the whole vault a second time.
    {
        use tauri::Manager;
        app.state::<super::data::WatchState>()
            .note_self_write(&vault(&vault_path).join(name.trim()), "");
    }
    let result =
        run(move || vault::import_book_from_txt(&vault(&vault_path), &source, &name)).await;
    if let Some(temp) = temp {
        let _ = std::fs::remove_file(temp);
    }
    result
}

#[tauri::command]
pub async fn import_document(
    app: tauri::AppHandle,
    vault_path: String,
    source_path: String,
    parent_rel_path: Option<String>,
    name: Option<String>,
) -> Result<ImportDocumentResult, CommandError> {
    let (source, temp) = materialize_import_source(&app, &source_path, "document")?;
    let result = run(move || {
        vault::import_document(
            &vault(&vault_path),
            &source,
            parent_rel_path.as_deref(),
            name.as_deref(),
        )
    })
    .await;
    if let Some(temp) = temp {
        let _ = std::fs::remove_file(temp);
    }
    result
}
