use thiserror::Error;

#[derive(Debug, Error)]
pub enum ModError {
    #[error("{0}")]
    Io(String),
    #[error("{0}")]
    InvalidPath(String),
    #[error("{0}")]
    InvalidMod(String),
}

impl ModError {
    pub fn code(&self) -> &'static str {
        match self {
            ModError::Io(_) => "io",
            ModError::InvalidPath(_) => "invalid-path",
            ModError::InvalidMod(_) => "invalid-mod",
        }
    }

    pub(crate) fn io(message: impl Into<String>) -> Self {
        Self::Io(message.into())
    }

    pub(crate) fn invalid_path(message: impl Into<String>) -> Self {
        Self::InvalidPath(message.into())
    }

    pub(crate) fn invalid_mod(message: impl Into<String>) -> Self {
        Self::InvalidMod(message.into())
    }
}
