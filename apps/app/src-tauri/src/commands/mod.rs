pub mod data;
pub mod library;
pub mod mods;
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
