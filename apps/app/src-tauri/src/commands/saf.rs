//! IPC and provider callbacks keep the same error code across the SAF boundary.
use super::CommandError;
use lore_vault::saf::SafError;

pub mod android;

impl From<SafError> for CommandError {
    fn from(err: SafError) -> Self {
        Self {
            code: err.code,
            message: err.message,
        }
    }
}

impl From<CommandError> for SafError {
    fn from(err: CommandError) -> Self {
        Self {
            code: err.code,
            message: err.message,
        }
    }
}
