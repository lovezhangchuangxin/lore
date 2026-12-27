//! Relocation preserves names below the source, file bytes and local identities.
//! The top-level name is bound separately so a claim can be checked after moving.
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use lore_core::{SaveResult, text::file_key};
use sha2::{Digest, Sha256};

use super::{LORE_DIR, Manifest};
use crate::VaultError;

type Result<T> = std::result::Result<T, VaultError>;

pub(super) fn changed(path: &Path) -> VaultError {
    VaultError::Conflict(format!("位置、内容或类型已变化，请核对 {}", path.display()))
}

fn identity(hash: &mut Sha256, metadata: &fs::Metadata) -> Option<String> {
    let identity = file_key(metadata);
    if let Some(key) = &identity {
        hash.update(key.as_bytes());
    }
    identity
}

/// Domain tags, entry lengths and child counts make the byte stream unambiguous.
/// A wide directory needs one sorted name list. File contents are streamed.
pub(crate) fn snapshot(path: &Path, book: bool) -> Result<String> {
    inspect(path, book, HashMap::new(), None)
}

pub(crate) fn reviewed_snapshot(
    path: &Path,
    versions: HashMap<PathBuf, &SaveResult>,
) -> Result<String> {
    inspect(path, false, versions, None)
}

pub(super) fn inspect(
    path: &Path,
    book: bool,
    mut versions: HashMap<PathBuf, &SaveResult>,
    mut manifest: Option<&mut Manifest>,
) -> Result<String> {
    let mut hash = Sha256::new();
    let marker = book.then(|| path.join(LORE_DIR).join("book.json"));
    let parent = path.parent().expect("sibling");
    let parent_key = identity(&mut hash, &fs::symlink_metadata(parent)?);
    let mut pending = vec![path.to_path_buf()];
    let mut buffer = vec![0; 64 * 1024];
    while let Some(current) = pending.pop() {
        let name = current.file_name().expect("entry").as_encoded_bytes();
        if current != path {
            hash.update((name.len() as u64).to_le_bytes());
            hash.update(name);
        }
        let metadata = fs::symlink_metadata(&current)?;
        if marker.as_ref() == Some(&current) && metadata.is_file() {
            hash.update(b"M");
            continue;
        }
        let original_key = identity(&mut hash, &metadata);
        let mut body = None;
        if metadata.is_dir() {
            hash.update(b"D");
            let start = pending.len();
            for item in fs::read_dir(&current)? {
                pending.push(item?.path());
            }
            pending[start..].sort_unstable();
            hash.update(((pending.len() - start) as u64).to_le_bytes());
        } else if metadata.is_file() {
            hash.update(b"F");
            hash.update(metadata.len().to_le_bytes());
            let time = metadata
                .modified()?
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default();
            hash.update(time.as_nanos().to_le_bytes());
            let mut file = fs::File::open(&current)?;
            if file_key(&file.metadata()?) != original_key {
                return Err(changed(&current));
            }
            // Reuse the bytes being streamed for either an editor baseline
            // or a later unlink. A directory digest alone needs no second hash.
            let expected = versions.remove(&current);
            let mut content = (manifest.is_some() || expected.is_some()).then(Sha256::new);
            let mut read = 0;
            loop {
                let count = file.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                read += count as u64;
                hash.update(&buffer[..count]);
                if let Some(content) = &mut content {
                    content.update(&buffer[..count]);
                }
            }
            body = content.map(|hash| <[u8; 32]>::from(hash.finalize()));
            if let Some(expected) = expected
                && (expected.file_key != original_key
                    || expected.mtime_ms != time.as_millis() as i64
                    || expected.hash != hex(body.as_ref().expect("checked file digest")))
            {
                return Err(changed(&current));
            }
            let after = fs::symlink_metadata(&current)?;
            if read != metadata.len()
                || !after.is_file()
                || file_key(&after) != original_key
                || after.modified()? != metadata.modified()?
            {
                return Err(changed(&current));
            }
        } else {
            return Err(changed(&current));
        }
        if let Some(entries) = &mut manifest {
            entries.record(current, &metadata, body)?;
        }
    }
    if file_key(&fs::symlink_metadata(parent)?) != parent_key {
        return Err(changed(parent));
    }
    if let Some(absent) = versions.keys().next() {
        return Err(changed(absent));
    }
    Ok(hex(&hash.finalize()))
}

pub(super) fn hex(bytes: &[u8]) -> String {
    let mut digest = String::with_capacity(64);
    for byte in bytes {
        write!(&mut digest, "{byte:02x}").expect("write to string");
    }
    digest
}
