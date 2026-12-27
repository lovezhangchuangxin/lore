mod checkpoints;
mod identity;
mod private_writes;
mod provider;

use super::checkpoint::CheckpointRevision;
use super::*;
use crate::{RecoveryInfo, register_tree_uri};
use std::cell::RefCell;
use std::sync::atomic::{AtomicUsize, Ordering};

const TREE: &str = "content://documents/tree/opaque%2Fid";
const REL: &str = "书/正文/一.md";
pub(super) fn fixture() -> (PathBuf, Journal) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let data = std::env::temp_dir().join(format!(
        "lore-saf-{}-{}-{}",
        std::process::id(),
        now().as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&data).unwrap();
    register_tree_uri(&data, TREE).unwrap();
    let journal = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
    (data, journal)
}

impl Journal {
    pub(super) fn new(
        data: &Path,
        tree: &str,
        rel: &str,
        kind: FileKind,
    ) -> Result<Self, SafError> {
        let vault_id = registered_tree_uri(data, tree)?.vault_id;
        Self::bind(
            data,
            tree,
            rel,
            kind,
            &vault_id,
            &sha256_hex(b"uri"),
            &version(b"original"),
        )
    }
    pub(super) fn read(&self) -> Result<Option<RecoveryInfo>, SafError> {
        Ok(self.read_checkpoint()?.info)
    }
    pub(super) fn write_draft(
        &self,
        content: &str,
        preserve: bool,
    ) -> Result<CheckpointRevision, SafError> {
        self.write_checkpoint(&self.read_checkpoint()?.revision, content, preserve)
    }
    pub(super) fn clear(&self) -> Result<bool, SafError> {
        self.clear_checkpoint(&self.read_checkpoint()?.revision)
    }
    pub(super) fn archive_pending(&self) -> Result<(), SafError> {
        let p = self.load("pending.lore")?.unwrap();
        p.archive()
    }
    pub(super) fn write(&self, text: &str) -> Result<RecoveryLog, SafError> {
        self.write_draft(text, false)?;
        self.load("draft.lore")?.unwrap().log()
    }
    pub(super) fn persist(
        &self,
        name: &str,
        text: &str,
        before: Option<Vec<u8>>,
        prior: Option<RecoveryLog>,
    ) -> Result<(), SafError> {
        self.check_dir(true)?;
        let previous = prior.map(|p| {
            let r = self.load("draft.lore").unwrap().unwrap();
            assert_eq!(r.log().unwrap().content, p.content);
            r
        });
        Record::create(self, name, text, before.as_deref(), previous.as_ref(), None)?;
        Ok(())
    }
}

fn version(bytes: &[u8]) -> SaveResult {
    SaveResult {
        mtime_ms: 0,
        file_key: None,
        hash: sha256_hex(bytes),
    }
}
