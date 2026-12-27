//! Build out of sight, sync completed files together and publish by one
//! exclusive move. A failed build can only retire its own verified entries.
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{Manifest, manifest::sync_folder, snapshot::hex, staging_sibling};
use crate::{SelfWrite, VaultError, migration::move_path, note_self_write};

type Result<T> = std::result::Result<T, VaultError>;

pub(crate) struct Stage {
    root: PathBuf,
    created: Manifest,
}

impl Stage {
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    fn check_path(&self, path: &Path) -> Result<()> {
        if !path.starts_with(&self.root) {
            return Err(VaultError::InvalidPath(path.display().to_string()));
        }
        self.created.check_parents(path)
    }

    pub(crate) fn directory(&mut self, path: &Path) -> Result<()> {
        self.check_path(path)?;
        fs::create_dir(path)?;
        self.created
            .record(path.into(), &fs::symlink_metadata(path)?, None)
    }

    /// The caller supplies the final LF bytes. Import syncs once all chapters
    /// have been produced, so each small write need not wait for the drive.
    pub(crate) fn write(&mut self, path: &Path, content: &str) -> Result<String> {
        self.check_path(path)?;
        let mut file = fs::File::create_new(path)?;
        file.write_all(content.as_bytes())?;
        let hash: [u8; 32] = Sha256::digest(content.as_bytes()).into();
        self.created
            .record(path.into(), &file.metadata()?, Some(hash))?;
        Ok(hex(&hash))
    }
}

/// The caller acquires or reuses the vault lock in the final reservation.
/// Hold that guard through the last verification, move and watcher receipt.
pub(crate) fn staged<T, Guard>(
    target: &Path,
    build: impl FnOnce(&mut Stage) -> Result<T>,
    reserve: impl FnOnce() -> Result<Guard>,
) -> Result<T> {
    let root = staging_sibling(target)?;
    let mut stage = Stage {
        created: Manifest::new(&root)?,
        root: root.clone(),
    };
    stage.directory(&root)?;
    let result = (|| {
        let value = build(&mut stage)?;
        stage.created.sync()?;
        let _guard = reserve()?;
        stage.created.verify_stage(&root)?;
        move_path(&root, target)?;
        note_self_write(SelfWrite::Directory(target));
        sync_folder(target.parent().expect("staging sibling"));
        Ok(value)
    })();
    if let Err(error) = result {
        if let Err(cleanup) = stage
            .created
            .verify_stage(&root)
            .and_then(|()| stage.created.clean())
        {
            return Err(VaultError::Conflict(format!(
                "发布失败（{error}）。暂存内容已保留，请核对 {}（{cleanup}）",
                root.display()
            )));
        }
        return Err(error);
    }
    result
}

#[cfg(test)]
mod tests;
