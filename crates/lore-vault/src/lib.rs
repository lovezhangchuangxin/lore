mod config;
mod error;
mod image;
mod import;
mod journal;
mod migration;
mod model;
mod mutation;
mod ops;
mod paths;
mod recovery;
#[cfg(any(saf_spike, test))]
pub mod saf;
mod scan;
mod selection;
mod self_writes;
#[cfg(test)]
mod test_support;
mod watch;

pub use config::{
    CONFIG_FILE, VaultRegistration, register_tree_uri, register_vault, registered_search_path,
    registered_tree_uri, valid_tree_uri,
};
pub use error::VaultError;
pub use image::{MAX_IMAGE_BYTES, read_document_image, validate_image_path};
pub use journal::{
    PendingRename, RenameAbandonCatalog, RenameAbandonOffer, RenameAbandonReceipt,
    RenameAbandonRecord, RenameResolution, abandon_rename, list_rename_abandons, pending_rename,
    reconcile_rename,
};
pub use model::{
    BookSummary, ChapterSummary, DirectorySummary, DocumentSummary, ImportReport, ScanNotice,
    VaultTree, VolumeSummary,
};
pub use mutation::{
    MutationEffect, MutationReceipt, SaveReceipt, SourceVersion, VaultMutation, VaultWriter,
    WriteOutcome, require_closed,
};
pub use ops::{FileKind, SaveMode, content_kind, resolve_content_path};
pub use paths::{CONTENT_DIR, LORE_DIR, validate_entry_name, validate_rel};
pub use recovery::{
    DraftCatalog, DraftEntry, DraftPreview, DraftState, RecoveryEntry, RecoveryInfo, RecoveryLog,
    RecoverySet, clear_recovery, inspect_draft, list_drafts, read_recovery, write_recovery,
};
pub use scan::{has_book_marker, scan_vault};
pub use selection::{SourceKind, SourceSelection};
pub use self_writes::{SelfWrite, note_self_write};
pub use watch::{DEFAULT_DEBOUNCE, VaultChange, VaultChangeKind, VaultChangedEvent, VaultWatcher};

// The desktop and mobile hosts each have one active vault. Keep path resolution,
// publication, rollback and watcher receipts together, never the following scan.
fn mutation_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|err| err.into_inner())
}
