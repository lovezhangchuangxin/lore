//! Writing text files so that a crash never leaves a partial file under
//! its final name.

use std::borrow::Cow;
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{SaveResult, same_file_snapshot, sha256_hex};
use crate::CoreError;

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

// The editor normally sends LF. Keep its buffer borrowed even for large saves.
fn normalize(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

/// Publish `text` as UTF-8 without BOM and LF line endings, failing with
/// `CoreError::AlreadyExists` when `path` already exists.
///
/// The normal path writes and syncs a sibling temporary file, then hard-links
/// it under the final name (an atomic create-if-absent operation). Filesystems
/// without hard-link support fall back to exclusive creation of the final
/// path. A failed fallback write may leave a partial file.
pub fn write_text_new(path: &Path, text: &str) -> Result<SaveResult, crate::CoreError> {
    let normalized = normalize(text);
    write_bytes_new(path, normalized.as_bytes())
}

/// Like write_text_new, retaining every byte of an opaque recovery artifact.
pub fn write_bytes_new(path: &Path, bytes: &[u8]) -> Result<SaveResult, crate::CoreError> {
    write_with(path, bytes, None, |_| {}, |_| {})
}

/// Publish one normalized version only if the opened file version still matches.
pub fn write_text_atomic(
    path: &Path,
    text: &str,
    expected: &SaveResult,
) -> Result<SaveResult, CoreError> {
    let normalized = normalize(text);
    write_bytes_atomic(path, normalized.as_bytes(), expected)
}

/// Change a checked file without normalizing unrelated content or line endings.
pub fn write_bytes_atomic(
    path: &Path,
    bytes: &[u8],
    expected: &SaveResult,
) -> Result<SaveResult, CoreError> {
    write_with(path, bytes, Some(expected), |_| {}, |_| {})
}

fn version(file: &fs::File, hash: String) -> io::Result<SaveResult> {
    let meta = file.metadata()?;
    Ok(SaveResult {
        mtime_ms: super::system_time_ms(meta.modified()?),
        file_key: super::file_key(&meta),
        hash,
    })
}

// A missing baseline means exclusive creation. Even a user-approved overwrite
// has a baseline, captured when the target was last checked by the caller.
fn write_with(
    path: &Path,
    bytes: &[u8],
    expected: Option<&SaveResult>,
    before_commit: impl FnOnce(&Path),
    after_commit: impl FnOnce(&Path),
) -> Result<SaveResult, CoreError> {
    let tmp = temp_sibling(path)?;
    let io = |e| CoreError::Io(e).with_path(&tmp);
    let mut file = fs::File::create_new(&tmp).map_err(io)?;
    file.write_all(bytes).map_err(io)?;
    let mut staged = version(&file, sha256_hex(bytes)).map_err(io)?;
    if let Some(old) = expected {
        if let Ok(meta) = fs::symlink_metadata(path)
            && meta.is_file()
        {
            file.set_permissions(meta.permissions()).map_err(io)?;
        }
        // Even identical submissions consume their baseline on coarse clocks.
        if old.mtime_ms == staged.mtime_ms && old.hash == staged.hash {
            let next = UNIX_EPOCH + std::time::Duration::from_millis(staged.mtime_ms as u64 + 1);
            file.set_modified(next).map_err(io)?;
            staged = version(&file, staged.hash).map_err(io)?;
            if staged.mtime_ms == old.mtime_ms {
                return Err(io(std::io::Error::other("无法区分写入前后的文件版本")));
            }
        }
    }
    file.sync_all().map_err(io)?;
    before_commit(&tmp);
    // Keep the descriptor alive to pin the object even if its name is replaced.
    // Serialize check + replace for independent users of the primitive too.
    static COMMIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let guard = expected.map(|_| COMMIT.lock().unwrap_or_else(|error| error.into_inner()));
    let outcome = (|| {
        let target = expected.map(|old| verify_version(path, old)).transpose()?;
        // This check follows the potentially long hash of the old manuscript.
        verify_bytes(&tmp, &staged, bytes).map_err(|error| {
            io(std::io::Error::other(format!(
                "暂存文件无法核对，已停止发布并保留现场（{error}）"
            )))
        })?;
        let destination_io = |err| CoreError::Io(err).with_path(path);
        if let (Some(old), Some(checked)) = (expected, target) {
            verify_unchanged(path, old, &checked)?;
            fs::rename(&tmp, path).map_err(destination_io)?;
        } else {
            match fs::hard_link(&tmp, path) {
                Ok(()) => (),
                Err(err)
                    if matches!(
                        err.kind(),
                        io::ErrorKind::Unsupported | io::ErrorKind::PermissionDenied
                    ) =>
                {
                    // FAT/exFAT and some FUSE mounts do not support hard links.
                    // A short write here has already made a target visible.
                    let mut created =
                        fs::File::create_new(path).map_err(|err| create_error(path, err))?;
                    return finish_exclusive(
                        &mut created,
                        bytes,
                        staged.hash.clone(),
                        path,
                        after_commit,
                    );
                }
                Err(err) => return Err(create_error(path, err)),
            }
        }
        after_commit(path);
        confirm(path, &staged, bytes)?;
        Ok(staged.clone())
    })();
    drop(guard);
    // On successful replacement the temporary name no longer belongs to us.
    // For linked creates or pre-commit failures, retire only our exact bytes.
    if (expected.is_none() || outcome.is_err()) && verify_bytes(&tmp, &staged, bytes).is_ok() {
        let _ = fs::remove_file(&tmp);
    }
    if outcome.is_ok()
        && let Some(parent) = path.parent()
        && let Ok(dir) = fs::File::open(parent)
    {
        let _ = dir.sync_all();
    }
    outcome
}

fn create_error(path: &Path, error: io::Error) -> CoreError {
    if error.kind() == io::ErrorKind::AlreadyExists {
        CoreError::AlreadyExists(path.display().to_string())
    } else {
        CoreError::Io(error).with_path(path)
    }
}

fn finish_exclusive(
    file: &mut fs::File,
    bytes: &[u8],
    hash: String,
    path: &Path,
    after_commit: impl FnOnce(&Path),
) -> Result<SaveResult, CoreError> {
    let written = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .and_then(|()| version(file, hash))
        .map_err(|error| {
            CoreError::Unconfirmed(format!(
                "文件已创建，无法确认内容完整，请核对 {}（{error}）",
                path.display()
            ))
        })?;
    after_commit(path);
    confirm(path, &written, bytes)?;
    Ok(written)
}

fn confirm(path: &Path, written: &SaveResult, bytes: &[u8]) -> Result<(), CoreError> {
    verify_bytes(path, written, bytes).map_err(|error| {
        CoreError::Unconfirmed(format!(
            "文件已发布，无法回读核对 {}（{error}）",
            path.display()
        ))
    })
}

// The expected bytes are already in memory. A bounded comparison avoids
// copying or rehashing the entire new manuscript on each readback.
fn verify_bytes(path: &Path, written: &SaveResult, bytes: &[u8]) -> io::Result<()> {
    let changed = || io::Error::other("文件对象或字节已变化");
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file()
        || meta.len() != bytes.len() as u64
        || super::system_time_ms(meta.modified()?) != written.mtime_ms
        || super::file_key(&meta) != written.file_key
    {
        return Err(changed());
    }
    let mut file = fs::File::open(path)?;
    if !same_file_snapshot(&meta, &file.metadata()?)? {
        return Err(changed());
    }
    let mut buffer = [0_u8; 32768];
    for chunk in bytes.chunks(buffer.len()) {
        let actual = &mut buffer[..chunk.len()];
        file.read_exact(actual)?;
        if actual != chunk {
            return Err(changed());
        }
    }
    if !same_file_snapshot(&meta, &fs::symlink_metadata(path)?)? {
        return Err(changed());
    }
    Ok(())
}

fn verify_version(path: &Path, old: &SaveResult) -> Result<fs::Metadata, CoreError> {
    let conflict = |actual_ms| CoreError::Conflict {
        expected_ms: old.mtime_ms,
        actual_ms,
    };
    let io = |err: io::Error| {
        if err.kind() == io::ErrorKind::NotFound {
            conflict(0)
        } else {
            CoreError::Io(err).with_path(path)
        }
    };
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if !meta.is_file() {
        return Err(conflict(0));
    }
    let actual = super::system_time_ms(meta.modified().map_err(io)?);
    if super::file_key(&meta) != old.file_key
        || actual != old.mtime_ms
        || super::disk_version(path).map_err(io)? != *old
    {
        return Err(conflict(actual));
    }
    Ok(meta)
}

fn verify_unchanged(
    path: &Path,
    old: &SaveResult,
    checked: &fs::Metadata,
) -> Result<(), CoreError> {
    let after = fs::symlink_metadata(path).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            CoreError::Conflict {
                expected_ms: old.mtime_ms,
                actual_ms: 0,
            }
        } else {
            CoreError::Io(e).with_path(path)
        }
    })?;
    if !same_file_snapshot(checked, &after)? {
        return Err(CoreError::Conflict {
            expected_ms: old.mtime_ms,
            actual_ms: super::system_time_ms(after.modified()?),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests;
