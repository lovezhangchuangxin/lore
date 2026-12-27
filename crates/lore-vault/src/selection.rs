//! The tree is evidence of what the user selected. Re-reading just a path
//! before confirmation could turn one document into a recursive deletion.
use std::fs;
use std::path::Path;

use lore_core::{md_stem, read_title, text::file_key};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::paths::{CONTENT_DIR, is_visible_entry, resolve_path};
use crate::{FileKind, VaultError, content_kind, has_book_marker, scan};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub enum SourceKind {
    Book,
    Volume,
    Chapter,
    Directory,
    Document,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceSelection {
    pub kind: SourceKind,
    pub rel_path: String,
    pub entry_key: String,
    pub title: String,
    // A recursive operation includes every manuscript shown below this row.
    pub files: Vec<(String, String)>,
}

fn changed(rel: &str) -> VaultError {
    VaultError::Conflict(format!(
        "所选条目的身份、标题或文稿范围已变化，请刷新书库后重新核对：{rel}"
    ))
}

fn key(path: &Path) -> Result<String, VaultError> {
    let metadata = fs::symlink_metadata(path)?;
    file_key(&metadata).ok_or_else(|| VaultError::Conflict("无法核实文件身份，已暂停操作。".into()))
}

impl SourceSelection {
    /// Programmatic callers can present this observation before asking for
    /// confirmation. GUI callers already have it in the displayed scan.
    pub fn read(root: &Path, rel: &str) -> Result<Self, VaultError> {
        let (entry, parts) = resolve_path(root, rel)?;
        let leaf = parts.last().expect("validated");
        let metadata = fs::symlink_metadata(&entry)?;
        let entry_key = key(&entry)?;
        let mut files = Vec::new();
        let (kind, title) = if metadata.is_dir() {
            let mut dirs = vec![(entry.clone(), rel.to_owned())];
            while let Some((dir, prefix)) = dirs.pop() {
                for child in fs::read_dir(dir)? {
                    let child = child?;
                    let Some(name) = child
                        .file_name()
                        .into_string()
                        .ok()
                        .filter(|s| is_visible_entry(s))
                    else {
                        continue;
                    };
                    let path = format!("{prefix}/{name}");
                    let ty = child.file_type()?;
                    if ty.is_dir() {
                        dirs.push((child.path(), path));
                    } else if ty.is_file() && md_stem(&name).is_some() {
                        files.push((path, key(&child.path())?));
                    }
                }
            }
            if parts.len() == 1 && has_book_marker(&entry) {
                (
                    SourceKind::Book,
                    scan::book_name(&entry).unwrap_or_else(|| leaf.clone()),
                )
            } else if parts.len() == 3
                && parts[1] == CONTENT_DIR
                && has_book_marker(&root.join(&parts[0]))
            {
                (SourceKind::Volume, leaf.clone())
            } else {
                (SourceKind::Directory, leaf.clone())
            }
        } else if metadata.is_file() {
            let stem = md_stem(leaf)
                .ok_or_else(|| VaultError::UnsupportedFormat(format!("不支持的条目：{rel}")))?;
            let kind = match content_kind(root, rel)? {
                FileKind::Chapter => SourceKind::Chapter,
                FileKind::Document => SourceKind::Document,
            };
            (kind, read_title(&entry, &stem)?)
        } else {
            return Err(changed(rel));
        };
        Ok(Self {
            kind,
            title,
            rel_path: rel.to_owned(),
            entry_key,
            files,
        })
    }

    pub(crate) fn verify(&self, root: &Path) -> Result<(), VaultError> {
        // Check the selected object before walking its descendants. Never
        // traverse a replacement directory to authorize a former file row.
        let (entry, _) = resolve_path(root, &self.rel_path)?;
        if key(&entry)? != self.entry_key {
            return Err(changed(&self.rel_path));
        }
        let actual = Self::read(root, &self.rel_path)?;
        if self.entry_key != actual.entry_key
            || self.kind != actual.kind
            || self.title != actual.title
            || self.files.len() != actual.files.len()
            || self.manuscripts() != actual.manuscripts()
        {
            return Err(changed(&self.rel_path));
        }
        Ok(())
    }

    fn manuscripts(&self) -> std::collections::HashSet<&(String, String)> {
        self.files.iter().collect()
    }
}
