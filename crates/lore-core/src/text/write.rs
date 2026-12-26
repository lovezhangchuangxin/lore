//! Writing text files so that a crash never leaves a partial file under
//! its final name.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{SaveResult, mtime_ms, sha256_hex};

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
/// path. A failed fallback write may leave a partial file.
pub fn write_text_new(path: &Path, text: &str) -> Result<SaveResult, crate::CoreError> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let tmp_path = temp_sibling(path)?;
    let mut file =
        fs::File::create_new(&tmp_path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    let write_result = (|| -> Result<bool, std::io::Error> {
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
            // Never unlink by path on failure. A provider may already have
            // replaced it. A partial record remains visible as unreadable.
            let mut file = fs::File::create_new(path).map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    crate::CoreError::AlreadyExists(path.display().to_string())
                } else {
                    crate::CoreError::Io(e).with_path(path)
                }
            })?;
            file.write_all(bytes)?;
            file.sync_all()?;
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

/// Publish one normalized version. Only an explicit overwrite may omit the baseline.
pub fn write_text_atomic(
    path: &Path,
    text: &str,
    expected: Option<&SaveResult>,
) -> Result<SaveResult, crate::CoreError> {
    write_with(path, text, expected, || {})
}

fn write_with(
    path: &Path,
    text: &str,
    expected: Option<&SaveResult>,
    before_commit: impl FnOnce(),
) -> Result<SaveResult, crate::CoreError> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let hash = sha256_hex(bytes);
    let tmp = temp_sibling(path)?;
    let io = |e| crate::CoreError::Io(e).with_path(path);
    let mut file = fs::File::create_new(&tmp).map_err(io)?;
    let result = (|| {
        file.write_all(bytes).map_err(io)?;
        if let Ok(meta) = fs::symlink_metadata(path) {
            if !meta.is_file() {
                return Err(crate::CoreError::InvalidPath(path.display().to_string()));
            }
            file.set_permissions(meta.permissions()).map_err(io)?;
        }
        // Even an identical submission must consume its baseline on a coarse clock.
        let mut modified = mtime_ms(&tmp).map_err(io)?;
        if let Some(old) = expected
            && old.mtime_ms == modified
            && old.hash == hash
        {
            let next = UNIX_EPOCH + std::time::Duration::from_millis(modified as u64 + 1);
            file.set_modified(next).map_err(io)?;
            modified = mtime_ms(&tmp).map_err(io)?;
            if modified == old.mtime_ms {
                return Err(io(std::io::Error::other("无法区分写入前后的文件版本")));
            }
        }
        file.sync_all().map_err(io)?;
        drop(file);
        before_commit();
        // Independent callers of the primitive must serialize check + publish too.
        static COMMIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let guard = COMMIT.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(old) = expected {
            verify_version(path, old)?;
        }
        fs::rename(&tmp, path).map_err(io)?;
        drop(guard);
        if let Some(parent) = path.parent()
            && let Ok(dir) = fs::File::open(parent)
        {
            let _ = dir.sync_all();
        }
        Ok(SaveResult {
            mtime_ms: modified,
            hash,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn verify_version(path: &Path, old: &SaveResult) -> Result<(), crate::CoreError> {
    let conflict = |actual_ms| crate::CoreError::Conflict {
        expected_ms: old.mtime_ms,
        actual_ms,
    };
    let io = |err: std::io::Error| {
        if err.kind() == std::io::ErrorKind::NotFound {
            conflict(0)
        } else {
            crate::CoreError::Io(err).with_path(path)
        }
    };
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if !meta.is_file() {
        return Err(conflict(0));
    }
    let actual = super::system_time_ms(meta.modified().map_err(io)?);
    if actual != old.mtime_ms || sha256_hex(&fs::read(path).map_err(io)?) != old.hash {
        return Err(conflict(actual));
    }
    // A sync tool can replace the directory entry while we hash a large file.
    let after = fs::symlink_metadata(path).map_err(io)?;
    if !after.is_file()
        || after.modified().map_err(io)? != meta.modified().map_err(io)?
        || after.len() != meta.len()
    {
        return Err(conflict(super::system_time_ms(
            after.modified().map_err(io)?,
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
            != (after.dev(), after.ino(), after.ctime(), after.ctime_nsec())
        {
            return Err(conflict(actual));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_raw_bytes_after_staging_even_when_decoded_text_and_mtime_match() {
        let path = std::env::temp_dir().join(temp_name("external-"));
        fs::write(&path, "正文\n").unwrap();
        let version = super::super::read_text_file(&path).unwrap().version();
        let result = write_with(&path, "本地", Some(&version), || {
            fs::write(&path, "正文\r\n").unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(
                    UNIX_EPOCH + std::time::Duration::from_millis(version.mtime_ms as u64),
                )
                .unwrap();
        });
        assert!(matches!(result, Err(crate::CoreError::Conflict { .. })));
        assert_eq!(fs::read_to_string(&path).unwrap(), "正文\r\n");
        fs::remove_file(path).unwrap();
    }
}
