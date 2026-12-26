#[cfg(not(saf_spike))]
pub mod data;
#[cfg(not(saf_spike))]
pub mod library;
pub mod mods;
#[cfg(any(saf_spike, test))]
pub mod saf;
#[cfg(not(saf_spike))]
pub mod vault;

use lore_core::CoreError;
use lore_mods::ModError;
use lore_vault::VaultError;
use serde::Serialize;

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

impl From<ModError> for CommandError {
    fn from(err: ModError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

fn join_error(err: tauri::Error) -> CommandError {
    CommandError::internal(format!("background task failed: {err}"))
}

fn encode_frame(
    rel_path: &str,
    kind: lore_vault::FileKind,
    file: lore_core::TextFile,
    provider_identity: Option<String>,
) -> Result<Vec<u8>, CommandError> {
    let meta = lore_core::OpenChapterMeta {
        rel_path: rel_path.to_string(),
        kind: kind.as_str().to_string(),
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtime_ms: file.mtime_ms,
        hash: file.hash,
        provider_identity,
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
