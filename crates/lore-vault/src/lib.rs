mod config;
mod error;
mod import;
mod migration;
mod model;
mod ops;
mod paths;
mod recovery;
mod scan;
mod self_writes;
#[cfg(test)]
mod test_support;
mod watch;

pub use config::{CONFIG_FILE, VaultRegistration, register_tree_uri, register_vault};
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
    resolve_content_path_allow_missing,
};
pub use paths::{CONTENT_DIR, LORE_DIR, validate_entry_name, validate_rel};
pub use recovery::{RecoveryInfo, RecoveryLog, clear_recovery, read_recovery, write_recovery};
pub use scan::{has_book_marker, scan_vault};
pub use self_writes::{SelfWrite, note_self_write};
pub use watch::{DEFAULT_DEBOUNCE, VaultChange, VaultChangeKind, VaultChangedEvent, VaultWatcher};
