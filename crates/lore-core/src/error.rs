use std::path::PathBuf;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("path is not a chapter path: {0}")]
    NotAChapter(String),
    #[error("file changed on disk (expected mtime {expected_ms}, actual {actual_ms})")]
    Conflict { expected_ms: i64, actual_ms: i64 },
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("{0}")]
    Unconfirmed(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
}

impl CoreError {
    pub fn code(&self) -> &'static str {
        match self {
            CoreError::Io(_) => "io",
            CoreError::NotAChapter(_) => "not-a-chapter",
            CoreError::Conflict { .. } => "conflict",
            CoreError::InvalidPath(_) => "invalid-path",
            CoreError::Unconfirmed(_) => "unconfirmed",
            CoreError::AlreadyExists(_) => "already-exists",
        }
    }

    pub fn with_path(self, path: &std::path::Path) -> Self {
        match self {
            CoreError::Io(err) => CoreError::Io(std::io::Error::new(
                err.kind(),
                format!("{} ({})", err, path.display()),
            )),
            other => other,
        }
    }

    pub fn path_buf(path: &std::path::Path) -> PathBuf {
        path.to_path_buf()
    }
}
