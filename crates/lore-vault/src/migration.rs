//! Same-parent moves for a vault entry and its path-keyed data (ADR-0014).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use lore_core::chapter_location;

use crate::VaultError;
use crate::ops::FileKind;
use crate::paths::{CONTENT_DIR, LORE_DIR, check_no_symlink, is_real_dir};

#[cfg(test)]
mod tests;

// Host commands run on different blocking threads. Protect the whole interval
// from resolving the old paths through committing or undoing their moves.
pub(crate) fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|err| err.into_inner())
}

fn validate_vault_id(vault_id: &str) -> Result<(), VaultError> {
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

/// A path-keyed store, e.g. one JSON file per Markdown file (suffix ".json")
/// or one directory per Markdown file (empty suffix). The host owns the layout.
pub(crate) struct DataPaths<'a> {
    pub app_data: &'a Path,
    pub root: &'a Path,
    pub vault_id: &'a str,
    pub folder: &'a str,
    pub suffix: &'a str,
}

impl DataPaths<'_> {
    // A missing book.json must not redirect existing chapter logs to app data.
    fn in_book(&self, parts: &[String]) -> bool {
        let book = self.root.join(&parts[0]);
        parts.len() >= 3
            && parts[1] == CONTENT_DIR
            && is_real_dir(&book)
            && is_real_dir(&book.join(LORE_DIR))
    }

    pub fn file_kind(&self, parts: &[String]) -> FileKind {
        if self.in_book(parts) && chapter_location(Path::new(&parts[1..].join("/"))).is_some() {
            FileKind::Chapter
        } else {
            FileKind::Document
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
            components
                .last_mut()
                .expect("nonempty path")
                .push_str(self.suffix);
        }
        let path = check_no_symlink(&anchor, &components)?;
        Ok((data_root, path))
    }

    pub fn moves(
        &self,
        parts: &[String],
        new_name: &str,
        directory: bool,
    ) -> Result<Vec<(FileKind, PathMove)>, VaultError> {
        // Book-local data travels with the book. A volume can also contain
        // deeper ordinary documents, so both roots must be checked.
        let kinds = if !directory {
            vec![self.file_kind(parts)]
        } else if parts.len() == 3 && self.in_book(parts) {
            vec![FileKind::Chapter, FileKind::Document]
        } else {
            vec![FileKind::Document]
        };
        let mut moves = Vec::new();
        let suffix = if directory { "" } else { self.suffix };
        for kind in kinds {
            let (_, path) = self.location(parts, kind, directory)?;
            let item = PathMove::sibling(path, &format!("{new_name}{suffix}"))?;
            if item.from.try_exists()? {
                moves.push((kind, item));
            }
        }
        Ok(moves)
    }
}

pub(crate) struct PathMove {
    pub from: PathBuf,
    pub to: PathBuf,
}

/// True only for a case-only rename resolving to the same directory entry.
fn check_destination(from: &Path, to: &Path) -> Result<bool, VaultError> {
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
}

fn move_path(from: &Path, to: &Path) -> Result<(), VaultError> {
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

/// Data roots may be on different volumes. Each individual move stays within
/// its own parent. A failure in the final metadata update also undoes moves.
pub(crate) fn apply(
    moves: &[PathMove],
    finish: impl FnOnce() -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    let mut completed = 0;
    let result = moves
        .iter()
        .try_for_each(|item| {
            move_path(&item.from, &item.to)?;
            completed += 1;
            Ok(())
        })
        .and_then(|()| finish());
    if let Err(error) = result {
        let mut failures = Vec::new();
        for item in moves[..completed].iter().rev() {
            if let Err(err) = move_path(&item.to, &item.from) {
                failures.push(format!(
                    "{} → {} ({err})",
                    item.to.display(),
                    item.from.display()
                ));
            }
        }
        if failures.is_empty() {
            return Err(error);
        }
        return Err(std::io::Error::other(format!(
            "{error}。部分改名未能撤销，请核对：{}",
            failures.join("、")
        ))
        .into());
    }
    Ok(())
}
