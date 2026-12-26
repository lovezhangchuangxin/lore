//! Importing one TXT or Markdown file as an ordinary document.

use std::path::Path;

use lore_core::read_text_file;

use crate::error::VaultError;
use crate::model::ImportDocumentResult;
use crate::ops::{note_entry, ordinary_parent_for_import, unique_document_target};
use crate::paths::{canonical_root, clean_title, exists, sanitize_stem};
use crate::scan::scan_vault;
use crate::self_writes::SelfWrite;

use super::report::base_report;
use super::{extension, source_stem};

/// Import one TXT or Markdown file as an ordinary document.
pub fn import_document(
    root: &Path,
    source_path: &Path,
    parent_rel: Option<&str>,
    name: Option<&str>,
) -> Result<ImportDocumentResult, VaultError> {
    let real_root = canonical_root(root)?;
    let ext = extension(source_path);
    if ext != "txt" && ext != "md" {
        return Err(VaultError::UnsupportedFormat(
            "普通文档只支持导入 TXT 或 Markdown 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let guard = crate::mutation_lock();
    let (parent, mut parts) = ordinary_parent_for_import(&real_root, parent_rel)?;
    let requested = match name {
        Some(value) if !value.trim().is_empty() => clean_title(value, "文档")?,
        _ => source_stem(source_path),
    };
    let target = if name.is_some() {
        let stem = sanitize_stem(&requested, "未命名文档");
        let target = parent.join(format!("{stem}.md"));
        if exists(&target) {
            return Err(VaultError::AlreadyExists(format!(
                "{}/{stem}.md",
                parts.join("/")
            )));
        }
        target
    } else {
        unique_document_target(&parent, &requested)
    };
    let file_name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "未命名文档.md".to_string());
    let saved = lore_core::write_text_new(&target, &file.text)?;
    note_entry(SelfWrite::Content {
        path: &target,
        hash: &saved.hash,
    });
    parts.push(file_name);
    let report = base_report(&file, 1, 0, false, false);
    drop(guard);
    Ok(ImportDocumentResult {
        tree: scan_vault(&real_root)?,
        rel_path: parts.join("/"),
        report,
    })
}
