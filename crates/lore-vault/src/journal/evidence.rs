//! A move preserves its directory entries, bytes and (on Unix) file identities.
//! Book metadata is the only file whose bytes can legitimately change.

use std::fs;
use std::path::Path;

use lore_core::{SaveResult, read_text_file, text::sha256_hex, write_bytes_atomic};
use serde::{Deserialize, Serialize};

use super::{Result, changed};
use crate::VaultError;
use crate::migration::PathMove;
use crate::paths::LORE_DIR;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(super) enum Side {
    Old,
    New,
}

fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() || metadata.is_file() => Ok(true),
        Ok(_) => Err(changed(path)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// Both names can resolve after a case-only rename. Ask the filesystem for the
/// spelling of the actual directory entry. A second hard link is a conflict.
pub(super) fn side(item: &PathMove) -> Result<Option<Side>> {
    match (exists(&item.from)?, exists(&item.to)?) {
        (false, false) => Ok(None),
        (true, false) => Ok(Some(Side::Old)),
        (false, true) => Ok(Some(Side::New)),
        (true, true) => {
            let real = fs::canonicalize(&item.from)?;
            if real != fs::canonicalize(&item.to)? {
                return Err(changed(&item.to));
            }
            if real.file_name() == item.from.file_name() {
                Ok(Some(Side::Old))
            } else if real.file_name() == item.to.file_name() {
                Ok(Some(Side::New))
            } else {
                Err(changed(&real))
            }
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct BookUpdate {
    before: SaveResult,
    after_hash: String,
}

/// Keep unknown extension data, large numbers, whitespace and ordering verbatim.
/// The borrowed RawValue identifies exactly the title string in the old bytes.
fn retitle(bytes: &[u8], title: &str) -> Result<String> {
    #[derive(Deserialize)]
    struct Marker<'a> {
        version: u32,
        #[serde(borrow)]
        title: &'a serde_json::value::RawValue,
    }
    let unsupported =
        || VaultError::UnsupportedFormat("书籍标记损坏或版本不支持，已保留原件".into());
    let source = std::str::from_utf8(bytes).map_err(|_| unsupported())?;
    let marker: Marker<'_> = serde_json::from_str(source).map_err(|_| unsupported())?;
    let raw = marker.title.get();
    if marker.version != 1
        || !source.trim_start().starts_with('{')
        || !serde_json::from_str::<String>(raw).is_ok_and(|title| !title.trim().is_empty())
    {
        return Err(unsupported());
    }
    let start = (raw.as_ptr() as usize)
        .checked_sub(source.as_ptr() as usize)
        .ok_or_else(unsupported)?;
    let end = start.checked_add(raw.len()).ok_or_else(unsupported)?;
    if source.get(start..end) != Some(raw) {
        return Err(unsupported());
    }
    let mut result = source.to_owned();
    result.replace_range(
        start..end,
        &serde_json::to_string(title).map_err(std::io::Error::other)?,
    );
    Ok(result)
}

impl BookUpdate {
    pub(super) fn prepare(book: &Path, title: &str) -> Result<(Self, String)> {
        let path = book.join(LORE_DIR).join("book.json");
        let bytes = fs::read(&path)?;
        let text = retitle(&bytes, title)?;
        let before = read_text_file(&path)?.version();
        if before.hash != sha256_hex(&bytes) {
            return Err(changed(&path));
        }
        let after_hash = sha256_hex(text.as_bytes());
        let update = Self { before, after_hash };
        Ok((update, text))
    }

    pub(super) fn apply(&self, book: &Path, text: &str) -> Result<()> {
        let path = book.join(LORE_DIR).join("book.json");
        if self.before.hash != self.after_hash {
            write_bytes_atomic(&path, text.as_bytes(), &self.before)?;
        }
        Ok(())
    }

    pub(super) fn committed(&self, book: &Path, moved: bool) -> Result<bool> {
        let path = book.join(LORE_DIR).join("book.json");
        if !crate::has_book_marker(book) {
            return Err(changed(&path));
        }
        let actual = read_text_file(&path)?.version();
        if moved && actual.hash == self.after_hash {
            return Ok(true);
        }
        if actual != self.before {
            return Err(changed(&path));
        }
        Ok(false)
    }
}
