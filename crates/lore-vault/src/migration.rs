//! Same-parent moves for a vault entry and its path-keyed data (ADR-0014).

use std::fs;
use std::path::{Path, PathBuf};

use lore_core::chapter_location;

use crate::VaultError;
use crate::ops::FileKind;
use crate::paths::{CONTENT_DIR, LORE_DIR, book_data_exists, check_no_symlink};

#[cfg(test)]
mod tests;

pub(crate) fn validate_vault_id(vault_id: &str) -> Result<(), VaultError> {
    if vault_id.is_empty()
        || vault_id.len() > 128
        || vault_id
            .chars()
            .any(|ch| !(ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
    {
        return Err(VaultError::InvalidPath(format!(
            "invalid vault id: {vault_id}"
        )));
    }
    Ok(())
}

/// A hidden directory per Markdown file cannot collide with a visible subtree.
pub(crate) struct DataPaths<'a> {
    pub app_data: &'a Path,
    pub root: &'a Path,
    pub vault_id: &'a str,
    pub folder: &'a str,
}

impl DataPaths<'_> {
    // A missing book.json must not redirect existing chapter logs to app data.
    fn in_book(&self, parts: &[String]) -> Result<bool, VaultError> {
        if parts.len() < 3 || parts[1] != CONTENT_DIR {
            return Ok(false);
        }
        let book = check_no_symlink(self.root, &parts[..1])?;
        book_data_exists(&book)
    }

    pub fn file_kind(&self, parts: &[String]) -> Result<FileKind, VaultError> {
        if self.in_book(parts)? && chapter_location(Path::new(&parts[1..].join("/"))).is_some() {
            Ok(FileKind::Chapter)
        } else {
            Ok(FileKind::Document)
        }
    }

    /// Return the data root (cleanup boundary) and the actual file or subtree.
    pub fn location(
        &self,
        parts: &[String],
        kind: FileKind,
        directory: bool,
    ) -> Result<(PathBuf, PathBuf), VaultError> {
        validate_vault_id(self.vault_id)?;
        let (anchor, prefix, relative) = match kind {
            FileKind::Chapter => (
                self.root.join(&parts[0]),
                [LORE_DIR, self.folder],
                &parts[2..],
            ),
            FileKind::Document => (
                self.app_data.to_owned(),
                [self.folder, self.vault_id],
                parts,
            ),
        };
        let data_root = anchor.join(prefix[0]).join(prefix[1]);
        let mut components = Vec::from(prefix.map(str::to_owned));
        components.extend_from_slice(relative);
        if !directory {
            components.last_mut().expect("nonempty path").insert(0, '.');
        }
        let path = check_no_symlink(&anchor, &components)?;
        Ok((data_root, path))
    }

    /// The same slots are checked for creation, relocation, deletion and
    /// interrupted relocation, even when no source association exists.
    pub fn slots(
        &self,
        parts: &[String],
        directory: bool,
    ) -> Result<Vec<(FileKind, PathBuf)>, VaultError> {
        let kinds = if (!directory && self.file_kind(parts)? == FileKind::Chapter)
            || (directory && parts.len() == 3 && self.in_book(parts)?)
        {
            // A volume may contain deeper ordinary documents. The same chapter
            // may also have been an ordinary document before .lore arrived.
            vec![FileKind::Chapter, FileKind::Document]
        } else {
            // The book's own .lore moves with the book.
            vec![FileKind::Document]
        };
        kinds
            .into_iter()
            .map(|kind| {
                let (_, path) = self.location(parts, kind, directory)?;
                Ok((kind, path))
            })
            .collect()
    }
}

#[derive(PartialEq, Eq)]
pub(crate) struct PathMove {
    pub from: PathBuf,
    pub to: PathBuf,
}

/// True only for a case-only rename resolving to the same directory entry.
pub(crate) fn check_destination(from: &Path, to: &Path) -> Result<bool, VaultError> {
    match fs::symlink_metadata(to) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.into()),
        // Case-only rename on a case-insensitive volume. Never follow a link
        // back to the source and mistake it for the same directory entry.
        Ok(meta)
            if !meta.is_symlink()
                && fs::canonicalize(from)
                    .is_ok_and(|path| fs::canonicalize(to).is_ok_and(|target| path == target)) =>
        {
            Ok(true)
        }
        Ok(_) => Err(VaultError::AlreadyExists(to.display().to_string())),
    }
}

impl PathMove {
    /// The source path and new leaf name have already been validated by the
    /// caller. Check the destination even for missing data (an orphan draft).
    pub fn sibling(from: PathBuf, name: &str) -> Result<Self, VaultError> {
        let to = from.with_file_name(name);
        check_destination(&from, &to)?;
        Ok(Self { from, to })
    }

    /// Claim one immutable draft under a fresh, still discoverable record ID.
    /// A crash leaves it readable. Only a verified claim may be unlinked, and
    /// any failure returns it to its original ID only if that ID is free.
    /// Multi-location moves belong to the durable rename journal.
    pub fn claim_and_remove(
        self,
        verify: impl FnOnce(&Path) -> Result<(), VaultError>,
    ) -> Result<(), VaultError> {
        move_path(&self.from, &self.to)?;
        let remove = verify(&self.to).and_then(|()| fs::remove_file(&self.to).map_err(Into::into));
        if let Err(error) = remove {
            if let Err(undo) = move_path(&self.to, &self.from) {
                return Err(VaultError::Unconfirmed(format!(
                    "{error}。未能撤销草稿认领，请核对 {} → {} ({undo})",
                    self.to.display(),
                    self.from.display()
                )));
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(crate) fn move_path(from: &Path, to: &Path) -> Result<(), VaultError> {
    // The preflight check alone cannot exclude a competing external writer.
    // Only a case-only rename of the same entry may use an existing target.
    if !check_destination(from, to)? {
        #[cfg(any(target_vendor = "apple", target_os = "linux", target_os = "android"))]
        {
            use rustix::fs::{CWD, RenameFlags, renameat_with};
            renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)
                .map_err(std::io::Error::from)?;
            return Ok(());
        }
    }
    fs::rename(from, to)?;
    Ok(())
}
