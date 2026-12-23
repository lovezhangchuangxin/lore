mod error;
mod import;
mod model;
mod ops;
mod paths;
mod scan;

pub use error::VaultError;
pub use import::{import_book_from_txt, import_document};
pub use model::{
    BookSummary, ChapterSummary, CreateResult, DirectorySummary, DocumentSummary, ImportBookResult,
    ImportDocumentResult, ImportReport, RenameResult, ScanNotice, TreeResult, VaultTree,
    VolumeSummary,
};
pub use ops::{
    FileKind, content_kind, create_book, create_chapter, create_directory, create_document,
    create_volume, delete_entry, rename_chapter_title, rename_entry, resolve_content_path,
};
pub use paths::{CONTENT_DIR, LORE_DIR};
pub use scan::{has_book_marker, scan_vault};

#[cfg(test)]
mod tests;
