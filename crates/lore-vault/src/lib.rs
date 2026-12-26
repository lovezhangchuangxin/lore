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

pub use config::{
    CONFIG_FILE, VaultRegistration, register_tree_uri, register_vault, valid_tree_uri,
};
pub use error::VaultError;
pub use import::{import_book_from_txt, import_document};
pub use model::{
    BookSummary, ChapterSummary, CreateResult, DirectorySummary, DocumentSummary, ImportBookResult,
    ImportDocumentResult, ImportReport, RenameResult, ScanNotice, VaultTree, VolumeSummary,
};
pub use ops::{
    FileKind, SaveMode, content_kind, create_book, create_chapter, create_directory,
    create_document, create_volume, delete_entry, rename_chapter_title, rename_entry,
    resolve_content_path, save_content,
};
pub use paths::{CONTENT_DIR, LORE_DIR, validate_entry_name, validate_rel};
pub use recovery::{
    RecoveryEntry, RecoveryInfo, RecoveryLog, RecoverySet, clear_recovery, read_recovery,
    write_recovery,
};
pub use scan::{has_book_marker, scan_vault};
pub use self_writes::{SelfWrite, note_self_write};
pub use watch::{DEFAULT_DEBOUNCE, VaultChange, VaultChangeKind, VaultChangedEvent, VaultWatcher};

// The desktop and mobile hosts each have one active vault. Keep path resolution,
// publication, rollback and watcher receipts together, never the following scan.
fn mutation_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|err| err.into_inner())
}
