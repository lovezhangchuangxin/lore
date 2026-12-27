//! One small immutable intent per registered vault. A partially written intent
//! never authorizes a move. Retirement claims and verifies the file again.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use lore_core::text::sha256_hex;
use serde::{Deserialize, Serialize};

use super::{Plan, Result, Scope, changed};
use crate::VaultError;
use crate::migration::{move_path, validate_vault_id};

pub(super) const LIMIT: u64 = 64 * 1024;
pub(super) const PREPARING: &str = "preparing.json";
pub(super) const ACTIVE: &str = "plan.json";
pub(super) const RETIRING: &str = "retiring.json";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    format: String,
    version: u32,
    sha256: String,
    plan: T,
}

fn encode(plan: &Plan) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(&Envelope {
        format: "lore.local.rename".into(),
        version: 1,
        sha256: sha256_hex(&serde_json::to_vec(plan).map_err(std::io::Error::other)?),
        plan,
    })
    .map_err(std::io::Error::other)?;
    if bytes.len() as u64 > LIMIT {
        return Err(VaultError::UnsupportedFormat("改名计划超过 64 KiB".into()));
    }
    Ok(bytes)
}

fn unknown(path: &Path) -> VaultError {
    VaultError::UnsupportedFormat(format!(
        "改名计划损坏、版本不支持或归属不明，已保留，请核对 {}",
        path.display()
    ))
}

pub(super) fn directory(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(unknown(path)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn sync_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    fs::File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// With no trustworthy ID, any outstanding operation could belong to this root.
pub(super) fn require_no_intents(data: &Path) -> Result<()> {
    let parent = data.join("rename");
    if !directory(data)? || !directory(&parent)? {
        return Ok(());
    }
    for item in fs::read_dir(parent)? {
        let path = item?.path();
        if !directory(&path)? || fs::read_dir(&path)?.next().is_some() {
            return Err(unknown(&path));
        }
    }
    Ok(())
}

pub(super) struct Intent {
    pub plan: Plan,
    pub(super) bytes: Vec<u8>,
    pub(super) name: &'static str,
}

pub(super) enum SlotEntry {
    Empty,
    File { name: &'static str, path: PathBuf },
    Unrecognized(VaultError),
}

impl Scope<'_> {
    pub(super) fn slot(&self) -> PathBuf {
        self.data.join("rename").join(self.id)
    }

    /// Inspect the private per-vault slot without following links or guessing
    /// that an arbitrary entry belongs to this vault.
    pub(super) fn slot_entry(&self) -> Result<SlotEntry> {
        validate_vault_id(self.id)?;
        let dir = self.slot();
        if !directory(self.data)? || !directory(&self.data.join("rename"))? || !directory(&dir)? {
            return Ok(SlotEntry::Empty);
        }
        let mut entries = fs::read_dir(&dir)?;
        let Some(item) = entries.next().transpose()? else {
            return Ok(SlotEntry::Empty);
        };
        let path = item.path();
        if entries.next().is_some() {
            return Ok(SlotEntry::Unrecognized(unknown(&dir)));
        }
        if !item.file_type()?.is_file() {
            return Ok(SlotEntry::Unrecognized(unknown(&dir)));
        }
        let Some(name) = [PREPARING, ACTIVE, RETIRING]
            .into_iter()
            .find(|name| item.file_name() == *name)
        else {
            return Ok(SlotEntry::Unrecognized(unknown(&path)));
        };
        Ok(SlotEntry::File { name, path })
    }

    pub(super) fn load(&self) -> Result<Option<Intent>> {
        let (name, path) = match self.slot_entry()? {
            SlotEntry::Empty => return Ok(None),
            SlotEntry::File { name, path } => (name, path),
            SlotEntry::Unrecognized(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        fs::File::open(&path)?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(unknown(&path));
        }
        let Envelope::<Plan> { plan, .. } =
            serde_json::from_slice(&bytes).map_err(|_| unknown(&path))?;
        // Exact re-encoding rejects partial files, duplicates, tuple syntax,
        // unknown versions or fields, and any change not covered by the digest.
        if encode(&plan)? != bytes || !plan.valid(self) {
            return Err(unknown(&path));
        }
        Ok(Some(Intent { plan, bytes, name }))
    }

    pub(super) fn publish(&self, plan: Plan) -> Result<Intent> {
        if self.load()?.is_some() {
            return Err(VaultError::Conflict("已有改名计划，请先核对。".into()));
        }
        let bytes = encode(&plan)?;
        let dir = self.slot();
        fs::create_dir_all(&dir)?;
        if !directory(&self.data.join("rename"))? || !directory(&dir)? {
            return Err(unknown(&dir));
        }
        let staging = dir.join(PREPARING);
        let mut file = fs::File::create_new(&staging)?;
        #[cfg(test)]
        super::tests::boundary("staging-created", 0)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        let mut intent = Intent {
            plan,
            bytes,
            name: PREPARING,
        };
        intent.verify(self)?;
        #[cfg(test)]
        super::tests::boundary("prepared", 0)?;
        move_path(&staging, &dir.join(ACTIVE))?;
        intent.name = ACTIVE;
        // The ACTIVE plan is the durable authority read after a crash. Any
        // failure from here on must be reported as uncertain, never rejected.
        #[cfg(test)]
        super::tests::boundary("published", 0).map_err(super::unconfirmed)?;
        sync_directory(&dir).map_err(super::unconfirmed)?;
        sync_directory(&self.data.join("rename")).map_err(super::unconfirmed)?;
        sync_directory(self.data).map_err(super::unconfirmed)?;
        intent.verify(self).map_err(super::unconfirmed)?;
        Ok(intent)
    }
}

impl Intent {
    pub(super) fn allowed(&self, moved: usize, committed: bool) -> bool {
        self.name == ACTIVE || moved == 0 || (self.name == RETIRING && committed)
    }

    pub(super) fn token(&self, moved: usize, committed: bool) -> String {
        let id = format!(
            "{}:{}:{moved}:{committed}",
            self.name,
            sha256_hex(&self.bytes)
        );
        sha256_hex(id.as_bytes())
    }

    pub(super) fn verify(&self, scope: &Scope<'_>) -> Result<()> {
        if !scope
            .load()?
            .is_some_and(|current| current.name == self.name && current.bytes == self.bytes)
        {
            return Err(changed(&scope.slot()));
        }
        Ok(())
    }

    pub(super) fn retire(mut self, scope: &Scope<'_>) -> Result<()> {
        self.verify(scope)?;
        let dir = scope.slot();
        let claim = dir.join(RETIRING);
        if self.name != RETIRING {
            move_path(&dir.join(self.name), &claim)?;
            self.name = RETIRING;
            sync_directory(&dir)?;
        }
        #[cfg(test)]
        super::tests::boundary("retiring", 0)?;
        self.verify(scope)?;
        fs::remove_file(claim)?;
        #[cfg(test)]
        super::tests::boundary("unlinked", 0)?;
        sync_directory(&dir)?;
        fs::remove_dir(&dir)?;
        sync_directory(&scope.data.join("rename"))?;
        #[cfg(test)]
        super::tests::boundary("retired", 0)?;
        Ok(())
    }
}
