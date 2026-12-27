//! What the tests of more than one module need.

use std::fs;
use std::path::PathBuf;

pub(crate) fn temp_vault(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lore-vault-test-{tag}-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    dir
}

use crate::{MutationReceipt, VaultError, VaultMutation, VaultWriter};
use std::path::Path;

/// Each unit test that only exercises publication gets a private registry
/// outside the vault. Tests involving associations pass the same data root
/// through all operations instead.
pub(crate) struct TestWriter(VaultWriter, PathBuf);

impl std::ops::Deref for TestWriter {
    type Target = VaultWriter;
    fn deref(&self) -> &VaultWriter {
        &self.0
    }
}

impl Drop for TestWriter {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.1).unwrap();
    }
}

pub(crate) fn writer(root: &Path) -> TestWriter {
    let data = temp_vault("registry");
    let id = crate::register_vault(&data, root).unwrap().vault_id;
    TestWriter(VaultWriter::new(&data, root, &id, &[]), data)
}

pub(crate) fn rename(
    data: &Path,
    root: &Path,
    id: &str,
    rel: &str,
    name: &str,
) -> Result<MutationReceipt, VaultError> {
    let writer = VaultWriter::new(data, root, id, &[]);
    writer.apply(VaultMutation::Rename {
        rel_path: rel.into(),
        new_name: name.into(),
        expected: writer.review(rel, &[])?,
    })
}

pub(crate) fn draft(
    data: &Path,
    root: &Path,
    id: &str,
    rel: &str,
    text: &str,
) -> Result<String, VaultError> {
    // Some tests model a draft after its source has disappeared or the path
    // has become invalid. Do not follow a test symlink to obtain a baseline.
    let baseline = crate::resolve_content_path(root, rel)
        .ok()
        .and_then(|(p, _)| lore_core::read_text_file(&p).ok())
        .map(|f| f.version())
        .unwrap_or_else(|| lore_core::SaveResult {
            mtime_ms: 1,
            hash: "0".repeat(64),
            file_key: cfg!(unix).then(|| "1".repeat(64)),
        });
    crate::write_recovery(data, root, id, rel, text, &baseline)
}
