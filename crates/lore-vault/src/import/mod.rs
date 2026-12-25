//! Importing TXT files: as a book split into volumes and chapters by its
//! headings, or as one ordinary document.

mod book;
mod document;
mod headings;
mod report;
mod write;

#[cfg(test)]
mod tests;

use std::path::Path;

use lore_core::read_text_file;

pub use document::import_document;

use crate::error::VaultError;
use crate::model::ImportBookResult;
use crate::paths::{canonical_root, exists, validate_entry_name};
use crate::scan::scan_vault;
use crate::self_writes::{SelfWrite, note_self_write};

use book::split_txt;
use report::base_report;
use write::write_book;

fn source_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .filter(|stem| !stem.trim().is_empty())
        .unwrap_or_else(|| "导入内容".to_string())
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// Import a TXT file as a new book, splitting volumes and chapters.
pub fn import_book_from_txt(
    root: &Path,
    source_path: &Path,
    name: &str,
) -> Result<ImportBookResult, VaultError> {
    let real_root = canonical_root(root)?;
    let name = validate_entry_name(name)?;
    if extension(source_path) != "txt" {
        return Err(VaultError::UnsupportedFormat(
            "导入为书目前只支持 TXT 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let source_title = source_stem(source_path);
    let parsed = split_txt(&file.text, &source_title);
    let target = real_root.join(&name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name));
    }
    let volume_count = write_book(&parsed, &name, &target)?;
    // The book is in place as soon as `write_book` returns; say so before the scan.
    note_self_write(SelfWrite::Directory(&target));

    let mut report = base_report(
        &file,
        parsed.chapters.len(),
        volume_count,
        true,
        parsed.fallback,
    );
    if parsed.inferred > 0 {
        let names = parsed.volumes[parsed.volumes.len() - parsed.inferred..].join("、");
        report.warnings.push(format!(
            "开头 {} 卷没有卷标题，已按章号重新计数推断分卷：{}。",
            parsed.inferred, names
        ));
    }
    if !parsed.undivided.is_empty() {
        report.warnings.push(format!(
            "开头的目录里列出了卷标题（{}），但其后的章节没有写明卷号，没有按这些卷分卷。",
            parsed.undivided.join("、")
        ));
    }
    report.warnings.extend(parsed.notes.iter().cloned());
    Ok(ImportBookResult {
        tree: scan_vault(&real_root)?,
        rel_path: name,
        report,
    })
}
