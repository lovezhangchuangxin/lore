//! A hidden directory is never authority to delete everything under it. Only
//! entries identified when staging or verifying a deletion can be cleaned up.
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use lore_core::text::file_key;
use sha2::{Digest, Sha256};

use super::snapshot::{changed, inspect};
use crate::VaultError;

type Result<T> = std::result::Result<T, VaultError>;

#[derive(PartialEq, Eq)]
struct Entry {
    key: Option<String>,
    body: Option<([u8; 32], SystemTime)>,
}

#[derive(PartialEq, Eq)]
pub(crate) struct Manifest {
    parent: PathBuf,
    parent_key: Option<String>,
    entries: BTreeMap<PathBuf, Entry>,
}

impl Manifest {
    pub(super) fn new(path: &Path) -> Result<Self> {
        let parent = path.parent().expect("hidden sibling").to_owned();
        let metadata = fs::symlink_metadata(&parent)?;
        if !metadata.is_dir() {
            return Err(changed(&parent));
        }
        Ok(Self {
            parent,
            parent_key: file_key(&metadata),
            entries: BTreeMap::new(),
        })
    }

    pub(super) fn record(
        &mut self,
        path: PathBuf,
        metadata: &fs::Metadata,
        digest: Option<[u8; 32]>,
    ) -> Result<()> {
        // Building a directory or retiring its children changes its mtime.
        // A file, by contrast, must retain its full reviewed version.
        let body = digest
            .map(|hash| metadata.modified().map(|modified| (hash, modified)))
            .transpose()?;
        self.entries.insert(
            path,
            Entry {
                key: file_key(metadata),
                body,
            },
        );
        Ok(())
    }

    pub(crate) fn verified(path: &Path, expected: &str) -> Result<Self> {
        let mut manifest = Self::new(path)?;
        if inspect(path, false, HashMap::new(), Some(&mut manifest))? != expected {
            return Err(changed(path));
        }
        Ok(manifest)
    }

    pub(super) fn verify_stage(&self, path: &Path) -> Result<()> {
        self.check_parents(path)?;
        let mut actual = Self::new(path)?;
        inspect(path, false, HashMap::new(), Some(&mut actual))?;
        if self != &actual {
            return Err(changed(path));
        }
        Ok(())
    }

    /// Verify each ancestor starting at the trusted parent. A replacement
    /// directory, even a real one, does not own earlier staging permissions.
    pub(super) fn check_parents(&self, path: &Path) -> Result<()> {
        let mut current = self.parent.clone();
        let metadata = fs::symlink_metadata(&current)?;
        if !metadata.is_dir() || file_key(&metadata) != self.parent_key {
            return Err(changed(&current));
        }
        for part in path
            .strip_prefix(&current)
            .map_err(|_| changed(path))?
            .components()
        {
            let Component::Normal(name) = part else {
                return Err(changed(path));
            };
            current.push(name);
            if current == path {
                return Ok(());
            }
            let metadata = fs::symlink_metadata(&current)?;
            let entry = self
                .entries
                .get(&current)
                .ok_or_else(|| changed(&current))?;
            if !metadata.is_dir() || entry.body.is_some() || file_key(&metadata) != entry.key {
                return Err(changed(&current));
            }
        }
        Err(changed(path))
    }

    pub(super) fn sync(&self) -> Result<()> {
        for (path, entry) in self.entries.iter().rev() {
            self.check_parents(path)?;
            let metadata = fs::symlink_metadata(path)?;
            if file_key(&metadata) != entry.key {
                return Err(changed(path));
            }
            if entry.body.is_some() && metadata.is_file() {
                let file = fs::File::options().write(true).open(path)?;
                if file_key(&file.metadata()?) != entry.key {
                    return Err(changed(path));
                }
                file.sync_all()?;
            } else if entry.body.is_none() && metadata.is_dir() {
                sync_folder(path);
            } else {
                return Err(changed(path));
            }
        }
        Ok(())
    }

    /// Reverse path order visits children before parents. A late addition
    /// makes remove_dir fail. A replacement is preserved under its current name.
    pub(crate) fn clean(self) -> Result<()> {
        let mut buffer = vec![0; 64 * 1024];
        for (path, entry) in self.entries.iter().rev() {
            self.check_parents(path)?;
            let metadata = fs::symlink_metadata(path)?;
            if file_key(&metadata) != entry.key {
                return Err(changed(path));
            }
            match entry.body {
                Some((body, modified))
                    if metadata.is_file() && metadata.modified()? == modified =>
                {
                    let mut file = fs::File::open(path)?;
                    if file_key(&file.metadata()?) != entry.key {
                        return Err(changed(path));
                    }
                    let mut digest = Sha256::new();
                    loop {
                        let count = file.read(&mut buffer)?;
                        if count == 0 {
                            break;
                        }
                        digest.update(&buffer[..count]);
                    }
                    let after = fs::symlink_metadata(path)?;
                    if <[u8; 32]>::from(digest.finalize()) != body
                        || !after.is_file()
                        || after.modified()? != modified
                        || file_key(&after) != entry.key
                    {
                        return Err(changed(path));
                    }
                    fs::remove_file(path)?;
                }
                None if metadata.is_dir() => fs::remove_dir(path)?,
                _ => return Err(changed(path)),
            }
        }
        Ok(())
    }
}

/// Some providers do not support syncing directory handles. The file itself
/// must still have been synced successfully before publication.
pub(super) fn sync_folder(path: &Path) {
    if let Ok(folder) = fs::File::open(path) {
        let _ = folder.sync_all();
    }
}
