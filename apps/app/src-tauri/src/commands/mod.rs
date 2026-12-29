#[cfg(not(saf_spike))]
pub mod data;
pub mod fonts;
#[cfg(not(saf_spike))]
pub mod library;
pub mod mods;
#[cfg(saf_spike)]
pub mod saf;
pub mod search;
#[cfg(not(saf_spike))]
pub mod vault;

use lore_core::CoreError;
use lore_core::FontError;
use lore_mods::ModError;
use lore_vault::VaultError;
use serde::Serialize;

/// WKWebView can keep the system candidate alive after the composing DOM
/// node is gone. Only the window abandoning its preedit may clear it.
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn discard_marked_text(window: tauri::WebviewWindow) -> Result<(), CommandError> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSTextInputContext;

    let main = MainThreadMarker::new()
        .ok_or_else(|| CommandError::internal("输入法操作需要在主线程执行"))?;
    if window.is_focused().map_err(join_error)?
        && let Some(context) = NSTextInputContext::currentInputContext(main)
    {
        context.discardMarkedText();
    }
    Ok(())
}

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

impl From<FontError> for CommandError {
    fn from(err: FontError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

/// Bytes of a file the user just picked; what exceeds the font limit is
/// rejected by the caller with its own message. A desktop path is read only
/// as far as one byte past the limit. Android's picker returns `content://`
/// URIs that only the fs plugin can open, and the plugin reads the whole
/// file, so an oversized pick is paid for in memory before it is rejected.
#[cfg(target_os = "android")]
pub(crate) fn read_selected_file(
    app: &tauri::AppHandle,
    source_path: &str,
) -> Result<Vec<u8>, CommandError> {
    use std::str::FromStr;
    use tauri_plugin_fs::{FilePath, FsExt};

    if !source_path.starts_with("content://") && !source_path.starts_with("file://") {
        return read_capped(source_path);
    }
    let path = FilePath::from_str(source_path)
        .map_err(|_| CommandError::new("unsupported-format", "无法读取所选文件地址"))?;
    app.fs()
        .read(path)
        .map_err(|err| CommandError::new("io", format!("无法读取所选文件：{err}")))
}

#[cfg(not(target_os = "android"))]
pub(crate) fn read_selected_file(
    _app: &tauri::AppHandle,
    source_path: &str,
) -> Result<Vec<u8>, CommandError> {
    read_capped(source_path)
}

fn read_capped(source_path: &str) -> Result<Vec<u8>, CommandError> {
    use std::io::Read;

    let file = std::fs::File::open(source_path)
        .map_err(|err| CommandError::new("io", format!("无法读取所选文件：{err}")))?;
    let mut bytes = Vec::new();
    file.take(lore_core::MAX_FONT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| CommandError::new("io", format!("无法读取所选文件：{err}")))?;
    Ok(bytes)
}

impl From<VaultError> for CommandError {
    fn from(err: VaultError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

impl From<ModError> for CommandError {
    fn from(err: ModError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

fn join_error(err: tauri::Error) -> CommandError {
    CommandError::internal(format!("background task failed: {err}"))
}

/// A failed task join does not tell us how far the worker got. Only an
/// explicit pre-publication error can be reported as a rejection.
#[cfg(not(saf_spike))]
async fn write_task<T: Send + 'static>(
    task: impl FnOnce() -> lore_vault::WriteOutcome<T> + Send + 'static,
) -> lore_vault::WriteOutcome<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .unwrap_or_else(|err| lore_vault::WriteOutcome::Unconfirmed {
            message: join_error(err).message,
        })
}

impl CommandError {
    fn rejected<T>(self) -> lore_vault::WriteOutcome<T> {
        lore_vault::WriteOutcome::Rejected {
            code: self.code,
            message: self.message,
        }
    }
}

fn encode_frame(
    request_id: String,
    rel_path: &str,
    kind: lore_vault::FileKind,
    file: lore_core::TextFile,
    provider_identity: Option<String>,
) -> Result<Vec<u8>, CommandError> {
    lore_core::ipc::encode_frame(request_id, rel_path, kind.as_str(), file, provider_identity)
        .map_err(|err| CommandError::internal(format!("failed to encode document: {err}")))
}

fn check_content(request: &lore_core::ipc::Request, content: &str) -> Result<(), CommandError> {
    if !request.accepts(content) {
        return Err(CommandError::new(
            "protocol",
            "提交正文与请求摘要不符，已停止写入。",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_picked_file_and_reports_a_missing_one() {
        let dir = std::env::temp_dir().join(format!("lore-app-test-pick-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("kai.woff2");
        std::fs::write(&path, b"wOF2-picked").unwrap();
        assert_eq!(read_capped(path.to_str().unwrap()).unwrap(), b"wOF2-picked");
        let error = read_capped(dir.join("missing.woff2").to_str().unwrap()).unwrap_err();
        assert_eq!(error.code, "io");
        assert!(error.message.contains("无法读取所选文件"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn font_errors_keep_their_code_and_message() {
        let error = CommandError::from(FontError::UnsupportedFormat);
        assert_eq!(error.code, "unsupported-format");
        assert!(error.message.contains("TTF"));
    }
}
