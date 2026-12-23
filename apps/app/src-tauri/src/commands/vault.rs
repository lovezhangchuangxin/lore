use std::path::{Path, PathBuf};

use lore_core::{OpenChapterMeta, SaveResult, chapter_location, read_text_file, write_text_atomic};
use lore_vault::{VaultTree, scan_vault as scan_vault_impl};
use tauri::Manager;
use tauri::ipc::Response;

use super::{CommandError, join_error};

fn validate_chapter_rel_path(rel_path: &str) -> Result<(), CommandError> {
    let invalid = || CommandError::new("not-a-chapter", format!("not a chapter path: {rel_path}"));
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(rel_path).components() {
        match component {
            std::path::Component::Normal(os) => parts.push(os.to_string_lossy().into_owned()),
            _ => return Err(invalid()),
        }
    }
    // `rel_path` is vault-relative: `<book>/正文/<章>.md` or
    // `<book>/正文/<卷>/<章>.md`.
    if parts.len() < 3 {
        return Err(invalid());
    }
    let book_relative: PathBuf = parts[1..].iter().collect();
    match chapter_location(&book_relative) {
        Some(_) => Ok(()),
        None => Err(invalid()),
    }
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_file())
        .unwrap_or(false)
}

fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_dir())
        .unwrap_or(false)
}

/// Resolve a chapter path inside the vault, rejecting path traversal, missing
/// book markers, and symlinked parents / chapter files.
fn resolve_chapter_path(vault_path: &str, rel_path: &str) -> Result<PathBuf, CommandError> {
    validate_chapter_rel_path(rel_path)?;
    let root = std::fs::canonicalize(vault_path)
        .map_err(|err| CommandError::new("io", format!("cannot open vault: {err}")))?;
    if !root.is_dir() {
        return Err(CommandError::new(
            "not-a-directory",
            format!("vault path is not a directory: {vault_path}"),
        ));
    }
    let book = rel_path
        .split('/')
        .next()
        .ok_or_else(|| CommandError::new("not-a-chapter", "missing book path"))?;
    let lore_dir = root.join(book).join(".lore");
    if !is_real_dir(&lore_dir) || !is_regular_file(&lore_dir.join("book.json")) {
        return Err(CommandError::new(
            "not-a-chapter",
            format!("not a book directory: {book}"),
        ));
    }
    let candidate = root.join(rel_path);
    let parent = candidate.parent().ok_or_else(|| {
        CommandError::new("not-a-chapter", format!("invalid chapter path: {rel_path}"))
    })?;
    let real_parent = std::fs::canonicalize(parent)
        .map_err(|err| CommandError::new("io", format!("cannot open chapter folder: {err}")))?;
    if !real_parent.starts_with(&root) {
        return Err(CommandError::new(
            "not-a-chapter",
            format!("path escapes vault: {rel_path}"),
        ));
    }
    let file_name = candidate.file_name().ok_or_else(|| {
        CommandError::new("not-a-chapter", format!("invalid chapter path: {rel_path}"))
    })?;
    let resolved = real_parent.join(file_name);
    match std::fs::symlink_metadata(&resolved) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(CommandError::new(
                "invalid-path",
                format!("symlinked chapters are not supported: {rel_path}"),
            ));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(CommandError::new(
                "io",
                format!("cannot inspect chapter file: {err}"),
            ));
        }
    }
    Ok(resolved)
}

fn open_frame(vault_path: &str, rel_path: &str) -> Result<Vec<u8>, CommandError> {
    let path = resolve_chapter_path(vault_path, rel_path)?;
    let file = read_text_file(&path)?;
    let meta = OpenChapterMeta {
        rel_path: rel_path.to_string(),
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
        .map_err(|_| CommandError::internal("chapter header is too large"))?;
    let mut frame = Vec::with_capacity(4 + header.len() + file.text.len());
    frame.extend_from_slice(&header_len.to_le_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(file.text.as_bytes());
    Ok(frame)
}

#[tauri::command]
pub async fn scan_vault(vault_path: String) -> Result<VaultTree, CommandError> {
    tauri::async_runtime::spawn_blocking(move || scan_vault_impl(Path::new(&vault_path)))
        .await
        .map_err(join_error)?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn open_chapter(vault_path: String, rel_path: String) -> Result<Response, CommandError> {
    let frame = tauri::async_runtime::spawn_blocking(move || open_frame(&vault_path, &rel_path))
        .await
        .map_err(join_error)??;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn save_chapter(
    vault_path: String,
    rel_path: String,
    content: String,
    // mtime (ms) the file had when opened; `None` skips the change check and overwrites.
    expected_mtime_ms: Option<i64>,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_chapter_path(&vault_path, &rel_path)?;
        write_text_atomic(&path, &content, expected_mtime_ms).map_err(CommandError::from)
    })
    .await
    .map_err(join_error)?
}

/// Phase-0 fallback for Android, where `tauri-plugin-dialog` cannot pick folders.
///
/// Returns (and creates) an app-private `vault` directory. This is a temporary
/// development aid for real-device IME / performance verification; it will be
/// replaced by a proper SAF-backed vault picker (see `docs/architecture/mobile.md`).
#[tauri::command]
pub async fn dev_vault_dir(app: tauri::AppHandle) -> Result<String, CommandError> {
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
