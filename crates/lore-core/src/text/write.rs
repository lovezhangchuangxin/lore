//! Writing text files so that a crash never leaves a partial file under
//! its final name.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{SaveResult, mtime_ms, read_text_file, sha256_hex};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

fn temp_name(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{}-{nanos}-{seq}.tmp", std::process::id())
}

fn temp_sibling(path: &Path) -> Result<std::path::PathBuf, crate::CoreError> {
    let parent = path
        .parent()
        .ok_or_else(|| crate::CoreError::InvalidPath(path.display().to_string()))?;
    if path.file_name().is_none() {
        return Err(crate::CoreError::InvalidPath(path.display().to_string()));
    }
    Ok(parent.join(temp_name(".lore-")))
}

/// Publish `text` as UTF-8 without BOM and LF line endings, failing with
/// `CoreError::AlreadyExists` when `path` already exists.
///
/// The normal path writes and syncs a sibling temporary file, then hard-links
/// it under the final name (an atomic create-if-absent operation). Filesystems
/// without hard-link support fall back to exclusive creation of the final
/// path, cleaning up a partial file if writing fails.
pub fn write_text_new(path: &Path, text: &str) -> Result<SaveResult, crate::CoreError> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let tmp_path = temp_sibling(path)?;
    let write_result = (|| -> Result<bool, std::io::Error> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match fs::hard_link(&tmp_path, path) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                Err(std::io::Error::new(err.kind(), "target already exists"))
            }
            // FAT/exFAT and some FUSE-backed Android storage reject hard links.
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::Unsupported | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                Ok(false)
            }
            Err(err) => Err(err),
        }
    })();
    let _ = fs::remove_file(&tmp_path);
    match write_result {
        Ok(true) => {}
        Ok(false) => {
            let fallback = (|| -> Result<(), std::io::Error> {
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(path)?;
                file.write_all(bytes)?;
                file.sync_all()
            })();
            if let Err(err) = fallback {
                if err.kind() == std::io::ErrorKind::AlreadyExists {
                    return Err(crate::CoreError::AlreadyExists(path.display().to_string()));
                }
                let _ = fs::remove_file(path);
                return Err(crate::CoreError::Io(err).with_path(path));
            }
        }
        Err(err) => {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(crate::CoreError::AlreadyExists(path.display().to_string()));
            }
            return Err(crate::CoreError::Io(err).with_path(path));
        }
    }
    if let Some(parent) = path.parent()
        && let Ok(dir) = fs::File::open(parent)
    {
        let _ = dir.sync_all();
    }
    let mtime = mtime_ms(path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    Ok(SaveResult {
        mtime_ms: mtime,
        hash: sha256_hex(bytes),
    })
}

/// Atomically write `text` as UTF-8 without BOM, with LF line endings.
///
/// If `expected_mtime_ms` is given, the write fails with `CoreError::Conflict`
/// when the file on disk has changed since it was opened.
pub fn write_text_atomic(
    path: &Path,
    text: &str,
    expected_mtime_ms: Option<i64>,
) -> Result<SaveResult, crate::CoreError> {
    write_text_atomic_checked(path, text, expected_mtime_ms, None)
}

/// Atomically write `text`, checking both the modification time and (when
/// provided) the SHA-256 hash of the normalized decoded on-disk text.
///
/// A `None` `expected_mtime_ms` keeps the overwrite semantics: no on-disk
/// check is performed at all (the hash is then ignored as well).
pub fn write_text_atomic_checked(
    path: &Path,
    text: &str,
    expected_mtime_ms: Option<i64>,
    expected_hash: Option<&str>,
) -> Result<SaveResult, crate::CoreError> {
    if let Some(expected) = expected_mtime_ms {
        let actual_ms = match mtime_ms(path) {
            Ok(actual) => actual,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(crate::CoreError::Conflict {
                    expected_ms: expected,
                    actual_ms: 0,
                });
            }
            Err(err) => return Err(crate::CoreError::Io(err).with_path(path)),
        };
        if actual_ms != expected {
            return Err(crate::CoreError::Conflict {
                expected_ms: expected,
                actual_ms,
            });
        }
        if let Some(expected_hash) = expected_hash {
            let current = match read_text_file(path) {
                Ok(file) => file,
                Err(crate::CoreError::Io(err)) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err(crate::CoreError::Conflict {
                        expected_ms: expected,
                        actual_ms: 0,
                    });
                }
                Err(err) => return Err(err),
            };
            if current.hash != expected_hash {
                return Err(crate::CoreError::Conflict {
                    expected_ms: expected,
                    actual_ms: current.mtime_ms,
                });
            }
        }
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let parent = path
        .parent()
        .ok_or_else(|| crate::CoreError::InvalidPath(path.display().to_string()))?;
    if path.file_name().is_none() {
        return Err(crate::CoreError::InvalidPath(path.display().to_string()));
    }
    let existing_permissions = fs::metadata(path).ok().map(|meta| meta.permissions());

    // `create_new` + a per-process counter keeps concurrent atomic writers in
    // the same directory from ever truncating or adopting each other's temp file.
    let (tmp_path, mut file) = {
        let mut attempts = 0;
        loop {
            let candidate = parent.join(temp_name(".lore-"));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => break (candidate, file),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && attempts < 8 => {
                    attempts += 1;
                    continue;
                }
                Err(err) => return Err(crate::CoreError::Io(err).with_path(path)),
            }
        }
    };

    let write_result = (|| -> Result<(), std::io::Error> {
        file.write_all(bytes)?;
        if let Some(permissions) = existing_permissions {
            fs::set_permissions(&tmp_path, permissions)?;
        }
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        // Best-effort directory fsync so the rename survives a crash.
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(crate::CoreError::Io(err).with_path(path));
    }

    let mtime = mtime_ms(path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    Ok(SaveResult {
        mtime_ms: mtime,
        hash: sha256_hex(bytes),
    })
}
