use std::path::{Path, PathBuf};

use lore_core::{
    CoreError, OpenChapterMeta, SaveResult, chapter_location, read_text_file, write_text_atomic,
};
use lore_vault::{VaultError, VaultTree, scan_vault as scan_vault_impl};
use serde::Serialize;
use tauri::Manager;
use tauri::ipc::Response;

#[derive(Debug, Serialize)]
pub struct CommandError {
    code: String,
    message: String,
}

impl CommandError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message)
    }
}

impl From<CoreError> for CommandError {
    fn from(err: CoreError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

impl From<VaultError> for CommandError {
    fn from(err: VaultError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

fn join_error(err: tauri::Error) -> CommandError {
    CommandError::internal(format!("background task failed: {err}"))
}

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
    expected_mtime_ms: i64,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_chapter_path(&vault_path, &rel_path)?;
        write_text_atomic(&path, &content, Some(expected_mtime_ms)).map_err(CommandError::from)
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
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "lore-app-cmd-test-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn open_chapter_returns_binary_frame() {
        let vault = temp_dir("open");
        let chapter_dir = vault.join("示例书/正文");
        std::fs::create_dir_all(&chapter_dir).unwrap();
        std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
        std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
        let rel = "示例书/正文/第1章 初入.md";
        std::fs::write(vault.join(rel), "# 初入\n\n正文").unwrap();

        let frame = open_frame(vault.to_str().unwrap(), rel).unwrap();
        let header_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
        let meta: OpenChapterMeta = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
        assert_eq!(meta.rel_path, rel);
        assert_eq!(meta.encoding, "UTF-8");
        assert_eq!(meta.newline, lore_core::NewlineKind::Lf);
        assert_eq!(&frame[4 + header_len..], "# 初入\n\n正文".as_bytes());

        std::fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn rejects_paths_outside_chapter_rules() {
        assert!(validate_chapter_rel_path("示例书/正文/第1章.md").is_ok());
        assert!(validate_chapter_rel_path("示例书/设定/人物.md").is_err());
        assert!(validate_chapter_rel_path("示例书/正文/../逃逸.md").is_err());
        assert!(validate_chapter_rel_path("示例书/正文/卷/深层/第1章.md").is_err());
        assert!(validate_chapter_rel_path("/etc/passwd").is_err());
    }

    #[test]
    fn rejects_unmarked_books_and_symlinked_chapters() {
        let vault = temp_dir("boundary");
        let chapter_dir = vault.join("示例书/正文");
        std::fs::create_dir_all(&chapter_dir).unwrap();
        let rel = "示例书/正文/第1章 初入.md";
        std::fs::write(vault.join(rel), "# 初入").unwrap();
        assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_err());

        std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
        std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
        assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_ok());

        #[cfg(unix)]
        {
            let outside = temp_dir("outside");
            let target = outside.join("outside.md");
            std::fs::write(&target, "outside").unwrap();
            let link_rel = "示例书/正文/链接.md";
            std::os::unix::fs::symlink(&target, vault.join(link_rel)).unwrap();
            let err = resolve_chapter_path(vault.to_str().unwrap(), link_rel).unwrap_err();
            assert_eq!(err.code, "invalid-path");
            std::fs::remove_dir_all(outside).unwrap();
        }
        std::fs::remove_dir_all(vault).unwrap();
    }
}
