//! Provider-independent rules for the opt-in Android SAF backend.
//! Provider reads and writes are supplied by the host. Local recovery files
//! belong to the app data directory and never use filesystem-vault identities.
use crate::VaultError;

pub mod journal;
pub mod source;
pub mod tree;

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct SafError {
    pub code: String,
    pub message: String,
}

impl SafError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
        }
    }
}

impl From<VaultError> for SafError {
    fn from(err: VaultError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}
