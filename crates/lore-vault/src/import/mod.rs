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

pub(crate) use document::import_document;

use crate::error::VaultError;
use crate::paths::validate_entry_name;
use crate::{ImportReport, MutationEffect, MutationReceipt, VaultWriter};

use book::split_txt;
use report::base_report;
use write::write_book;

#[derive(Debug)]
pub(crate) struct Imported {
    pub rel_path: String,
    pub report: ImportReport,
}

impl From<Imported> for MutationReceipt {
    fn from(imported: Imported) -> Self {
        Self::new(
            imported.rel_path,
            MutationEffect::Imported {
                report: imported.report,
            },
        )
    }
}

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
pub(crate) fn import_book_from_txt(
    writer: &VaultWriter,
    source_path: &Path,
    name: &str,
) -> Result<Imported, VaultError> {
    let name = validate_entry_name(name)?;
    if extension(source_path) != "txt" {
        return Err(VaultError::UnsupportedFormat(
            "导入为书目前只支持 TXT 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let source_title = source_stem(source_path);
    let parsed = split_txt(&file.text, &source_title);
    let volume_count = write_book(writer, &parsed, &name)?;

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
    Ok(Imported {
        rel_path: name,
        report,
    })
}
