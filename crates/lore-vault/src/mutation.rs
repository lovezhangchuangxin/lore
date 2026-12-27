//! One entry point for structural changes. A receipt is about publication only.
//! Neither scans nor tab management can turn it into a failed write.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use lore_core::SaveResult;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::config::registered_device;
use crate::paths::{canonical_root, check_no_symlink, overlaps, validate_rel};
use crate::{ImportReport, SaveMode, VaultError, import, journal, ops, recovery};

/// The editor's last accepted bytes, checked during the source snapshot.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceVersion {
    pub rel_path: String,
    pub version: SaveResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provider_identity: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum VaultMutation {
    CreateBook {
        name: String,
    },
    CreateVolume {
        book_rel_path: String,
        name: String,
    },
    CreateChapter {
        book_rel_path: String,
        title: String,
        volume: Option<String>,
    },
    CreateDirectory {
        parent_rel_path: Option<String>,
        name: String,
    },
    CreateDocument {
        parent_rel_path: Option<String>,
        title: String,
    },
    ImportBook {
        source_path: String,
        name: String,
    },
    ImportDocument {
        source_path: String,
        parent_rel_path: Option<String>,
        name: Option<String>,
    },
    Rename {
        rel_path: String,
        new_name: String,
        expected: String,
    },
    Retitle {
        rel_path: String,
        title: String,
        expected: SaveResult,
        source_token: String,
    },
    Delete {
        rel_path: String,
        expected: String,
    },
    SaveDraftAs {
        id: String,
        title: String,
    },
    DiscardDraft {
        id: String,
        draft_rel_path: String,
    },
    SaveDocumentAs {
        title: String,
        content: String,
    },
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MutationEffect {
    Created,
    Imported { report: ImportReport },
    Renamed,
    Retitled { version: SaveResult },
    Deleted,
    Exported,
    Discarded,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct MutationReceipt {
    pub rel_path: String,
    pub effect: MutationEffect,
    pub warning: Option<String>,
}

impl MutationReceipt {
    pub fn new(rel_path: String, effect: MutationEffect) -> Self {
        Self {
            rel_path,
            effect,
            warning: None,
        }
    }

    pub(crate) fn created(path: String) -> Self {
        Self::new(path, MutationEffect::Created)
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SaveReceipt {
    pub version: SaveResult,
    pub warning: Option<String>,
}

impl From<SaveResult> for SaveReceipt {
    fn from(version: SaveResult) -> Self {
        Self {
            version,
            warning: None,
        }
    }
}

/// The IPC boundary must explicitly attest a rejection. Missing/malformed
/// replies cannot be inferred to mean that no file was published.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum WriteOutcome<T> {
    Committed { value: T },
    Rejected { code: String, message: String },
    Unconfirmed { message: String },
}

impl<T> From<Result<T, VaultError>> for WriteOutcome<T> {
    fn from(result: Result<T, VaultError>) -> Self {
        match result {
            Ok(value) => Self::Committed { value },
            Err(
                error @ (VaultError::Unconfirmed(_)
                | VaultError::Core(lore_core::CoreError::Unconfirmed(_))),
            ) => Self::Unconfirmed {
                message: error.to_string(),
            },
            Err(error) => Self::Rejected {
                code: error.code().into(),
                message: error.to_string(),
            },
        }
    }
}

/// The host supplies the private data directory. Revalidate the registration
/// and canonical path inside the commit lock, even for a long-running import.
pub struct VaultWriter {
    data: PathBuf,
    root: PathBuf,
    id: String,
    open_paths: Vec<String>,
}

pub(crate) struct WriteScope<'a> {
    _guard: MutexGuard<'static, ()>,
    pub data: &'a Path,
    pub root: PathBuf,
    pub id: &'a str,
    open_paths: &'a [String],
}

impl VaultWriter {
    /// Structural callers must supply the paths of open and opening editors.
    pub fn new(app_data: &Path, root: &Path, vault_id: &str, open_paths: &[String]) -> Self {
        Self {
            data: app_data.into(),
            root: root.into(),
            id: vault_id.into(),
            open_paths: open_paths.to_vec(),
        }
    }

    pub(crate) fn lock(&self) -> Result<WriteScope<'_>, VaultError> {
        let guard = crate::mutation_lock();
        let root = canonical_root(&self.root)?;
        registered_device(&self.data, &root, &self.id)?;
        Ok(WriteScope {
            _guard: guard,
            data: &self.data,
            root,
            id: &self.id,
            open_paths: &self.open_paths,
        })
    }

    /// Take a snapshot before showing a destructive confirmation. The mutation
    /// must still see the same object and associated data at publication time.
    pub fn source_token(
        &self,
        selected: &crate::SourceSelection,
        accepted: &[SourceVersion],
    ) -> Result<String, VaultError> {
        let scope = self.lock()?;
        selected.verify(&scope.root)?;
        let token = ops::source_token(&scope, &selected.rel_path, accepted)?;
        selected.verify(&scope.root)?;
        Ok(token)
    }

    #[cfg(test)]
    pub(crate) fn review(
        &self,
        rel: &str,
        accepted: &[SourceVersion],
    ) -> Result<String, VaultError> {
        self.source_token(&crate::SourceSelection::read(&self.root, rel)?, accepted)
    }

    pub fn apply(&self, change: VaultMutation) -> Result<MutationReceipt, VaultError> {
        use VaultMutation::*;
        match change {
            ImportBook { source_path, name } => {
                import::import_book_from_txt(self, Path::new(&source_path), &name).map(Into::into)
            }
            ImportDocument {
                source_path,
                parent_rel_path,
                name,
            } => import::import_document(
                self,
                Path::new(&source_path),
                parent_rel_path.as_deref(),
                name.as_deref(),
            )
            .map(Into::into),
            CreateBook { name } => ops::create_book(&self.lock()?, &name),
            CreateVolume {
                book_rel_path,
                name,
            } => ops::create_volume(&self.lock()?, &book_rel_path, &name),
            CreateChapter {
                book_rel_path,
                title,
                volume,
            } => ops::create_chapter(&self.lock()?, &book_rel_path, &title, volume.as_deref()),
            CreateDirectory {
                parent_rel_path,
                name,
            } => ops::create_directory(&self.lock()?, parent_rel_path.as_deref(), &name),
            CreateDocument {
                parent_rel_path,
                title,
            } => ops::create_document(&self.lock()?, parent_rel_path.as_deref(), &title),
            Rename {
                rel_path,
                new_name,
                expected,
            } => ops::rename_entry(&self.lock()?, &rel_path, &new_name, &expected),
            Retitle {
                rel_path,
                title,
                expected,
                source_token,
            } => {
                let scope = self.lock()?;
                ops::verify(&scope, &rel_path, &source_token)?;
                let version = ops::rename_chapter_title(&scope, &rel_path, &title, &expected)?;
                Ok(MutationReceipt::new(
                    rel_path,
                    MutationEffect::Retitled { version },
                ))
            }
            Delete { rel_path, expected } => ops::delete_entry(&self.lock()?, &rel_path, &expected),
            SaveDraftAs { id, title } => recovery::save_draft_as(&self.lock()?, &id, &title),
            DiscardDraft { id, draft_rel_path } => {
                recovery::discard_draft(&self.lock()?, &id, &draft_rel_path)
            }
            SaveDocumentAs { title, content } => {
                ops::save_document_as(&self.lock()?, &title, &content)
            }
        }
    }

    pub fn save_content(
        &self,
        rel: &str,
        text: &str,
        mode: SaveMode,
    ) -> Result<SaveResult, VaultError> {
        let guard = crate::mutation_lock();
        let root = canonical_root(&self.root)?;
        // During a registration outage the editor may still save an existing
        // checked file if no journal is at risk. It cannot claim a free name.
        match registered_device(&self.data, &root, &self.id) {
            Ok(_) => {
                journal::guard(&self.data, &root, &self.id, rel)?;
            }
            Err(_)
                if matches!(mode, SaveMode::Checked(_))
                    && crate::config::registration_unavailable(&self.data, &root) =>
            {
                journal::guard_unregistered(&self.data, &root)?;
            }
            Err(error) => return Err(error),
        };
        let scope = WriteScope {
            _guard: guard,
            data: &self.data,
            root,
            id: &self.id,
            open_paths: &self.open_paths,
        };
        ops::save_content(&scope, rel, text, mode)
    }
}

/// Match the final normalized name, including a deleted file that is still open
/// or an in-flight open of a descendant. Also used by the SAF provider adapter.
pub fn require_closed(open_paths: &[String], rel: &str) -> Result<(), VaultError> {
    if let Some(path) = open_paths.iter().find(|p| overlaps(p, rel)) {
        return Err(VaultError::AlreadyExists(format!(
            "“{path}”仍有标签打开或正在读取，请先关闭后再操作。"
        )));
    }
    Ok(())
}

impl WriteScope<'_> {
    pub fn protect(&self, rel: &str) -> Result<(), VaultError> {
        journal::guard(self.data, &self.root, self.id, rel)?;
        require_closed(self.open_paths, rel)
    }

    /// A vacancy includes the visible entry and its associated-data slots.
    /// Only a known occupation is a reason to try the next automatic name.
    pub fn vacant(&self, rel: &str, directory: bool) -> Result<PathBuf, VaultError> {
        let parts = validate_rel(rel)?;
        self.protect(rel)?;
        let path = check_no_symlink(&self.root, &parts)?;
        match fs::symlink_metadata(&path) {
            Ok(_) => return Err(VaultError::AlreadyExists(rel.into())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            Err(err) => return Err(err.into()),
        }
        recovery::require_vacant(self, &parts, directory)?;
        Ok(path)
    }
}
