//! Importing one TXT or Markdown file as an ordinary document.

use std::path::Path;

use lore_core::read_text_file;

use super::Imported;
use crate::error::VaultError;
use crate::{VaultWriter, ops::publish_document, paths::clean_title};

use super::report::base_report;
use super::{extension, source_stem};

/// Import one TXT or Markdown file as an ordinary document.
pub(crate) fn import_document(
    writer: &VaultWriter,
    source_path: &Path,
    parent_rel: Option<&str>,
    name: Option<&str>,
) -> Result<Imported, VaultError> {
    let ext = extension(source_path);
    if ext != "txt" && ext != "md" {
        return Err(VaultError::UnsupportedFormat(
            "普通文档只支持导入 TXT 或 Markdown 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let requested = match name {
        Some(value) if !value.trim().is_empty() => clean_title(value, "文档")?,
        _ => source_stem(source_path),
    };
    let rel_path = publish_document(
        &writer.lock()?,
        parent_rel,
        &requested,
        name.is_none(),
        &file.text,
    )?;
    Ok(Imported {
        rel_path,
        report: base_report(&file, 1, 0, false, false),
    })
}
