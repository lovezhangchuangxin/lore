use lore_core::CoreError;

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("I/O error: {0}")]
    Io(std::io::Error),
    #[error("vault path is not a directory: {0}")]
    NotADirectory(String),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
    #[error("invalid name: {0}")]
    InvalidName(String),
    #[error("unsupported format: {0}")]
    UnsupportedFormat(String),
    #[error("{0}")]
    Unconfirmed(String),
    #[error("{0}")]
    Conflict(String),
    #[error("needs normalization: {0}")]
    NeedsNormalization(String),
    #[error("{0}")]
    Core(#[from] CoreError),
}

impl VaultError {
    pub fn code(&self) -> &'static str {
        match self {
            VaultError::Io(err) => {
                if err.kind() == std::io::ErrorKind::NotFound {
                    "not-found"
                } else if err.kind() == std::io::ErrorKind::AlreadyExists {
                    "already-exists"
                } else {
                    "io"
                }
            }
            VaultError::Unconfirmed(_) => "unconfirmed",
            VaultError::NotADirectory(_) => "not-a-directory",
            VaultError::InvalidPath(_) => "invalid-path",
            VaultError::NotFound(_) => "not-found",
            VaultError::AlreadyExists(_) => "already-exists",
            VaultError::InvalidName(_) => "invalid-name",
            VaultError::UnsupportedFormat(_) => "unsupported-format",
            VaultError::NeedsNormalization(_) => "needs-normalization",
            VaultError::Conflict(_) | VaultError::Core(CoreError::Conflict { .. }) => "conflict",
            VaultError::Core(err) => err.code(),
        }
    }
}

impl From<std::io::Error> for VaultError {
    fn from(err: std::io::Error) -> Self {
        VaultError::Io(err)
    }
}
