//! Local publication and recovery contracts using the public Rust API.

use lore_core::{SaveResult, read_text_file};
use lore_vault::{
    DraftState, SaveMode, VaultMutation::*, VaultWriter, clear_recovery, inspect_draft,
    list_drafts, read_recovery, register_vault, write_recovery,
};
use std::fs;
use std::path::PathBuf;

struct Library {
    root: PathBuf,
    data: PathBuf,
    id: String,
}

impl Library {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("lore-contract-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&base).unwrap();
        let root = base.join("书库");
        fs::create_dir(&root).unwrap();
        let data = base.join("应用");
        let id = register_vault(&data, &root).unwrap().vault_id;
        Self { root, data, id }
    }
    fn writer(&self) -> VaultWriter {
        VaultWriter::new(&self.data, &self.root, &self.id, &[])
    }
    fn rename(&self, rel: &str, to: &str) -> lore_vault::VaultMutation {
        Rename {
            rel_path: rel.into(),
            new_name: to.into(),
            expected: self
                .writer()
                .source_token(
                    &lore_vault::SourceSelection::read(&self.root, rel).unwrap(),
                    &[],
                )
                .unwrap(),
        }
    }
    fn delete(&self, rel: &str) -> lore_vault::VaultMutation {
        Delete {
            rel_path: rel.into(),
            expected: self
                .writer()
                .source_token(
                    &lore_vault::SourceSelection::read(&self.root, rel).unwrap(),
                    &[],
                )
                .unwrap(),
        }
    }
    fn put(&self, rel: &str, text: &str) -> SaveResult {
        let path = self.root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        read_text_file(&path).unwrap().version()
    }
    fn book(&self) {
        self.writer()
            .apply(CreateBook { name: "书".into() })
            .unwrap();
    }
    fn draft(&self, rel: &str, text: &str, version: &SaveResult) -> String {
        write_recovery(&self.data, &self.root, &self.id, rel, text, version).unwrap()
    }
    fn inventory(&self) -> lore_vault::DraftCatalog {
        list_drafts(&self.data, &self.root, &self.id).unwrap()
    }
    fn inspect(&self, selection: &str) -> Result<lore_vault::DraftPreview, lore_vault::VaultError> {
        inspect_draft(&self.data, &self.root, &self.id, selection)
    }
    fn write_marker(&self, raw: &[u8]) {
        fs::create_dir_all(self.root.join("书/.lore")).unwrap();
        fs::write(self.root.join("书/.lore/book.json"), raw).unwrap();
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        fs::remove_dir_all(self.root.parent().unwrap()).unwrap();
    }
}

const CHAPTER: &str = "书/正文/章.md";

#[path = "safety_contract/associations.rs"]
mod associations;
#[path = "safety_contract/cleanup.rs"]
mod cleanup;
#[path = "safety_contract/confirmation.rs"]
mod confirmation;
#[path = "safety_contract/publication.rs"]
mod publication;
