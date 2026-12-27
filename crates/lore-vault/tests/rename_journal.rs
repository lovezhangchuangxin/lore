//! Exercise the registered writer and review commands against the same real files.
use std::fs;
use std::path::PathBuf;

use lore_core::read_text_file;
use lore_vault::{
    SaveMode, VaultMutation, VaultWriter, abandon_rename, clear_recovery, list_rename_abandons,
    pending_rename, read_recovery, reconcile_rename, register_vault, write_recovery,
};

struct Library {
    parent: PathBuf,
    root: PathBuf,
    data: PathBuf,
    id: String,
    writer: VaultWriter,
}

impl Library {
    fn new() -> Self {
        let parent = std::env::temp_dir().join(format!("lore-journal-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&parent).unwrap();
        let root = parent.join("vault");
        let data = parent.join("app");
        fs::create_dir(&root).unwrap();
        let id = register_vault(&data, &root).unwrap().vault_id;
        let writer = VaultWriter::new(&data, &root, &id, &[]);
        Self {
            parent,
            root,
            data,
            id,
            writer,
        }
    }
    fn rename(&self, from: &str, to: &str) -> VaultMutation {
        VaultMutation::Rename {
            rel_path: from.into(),
            new_name: to.into(),
            expected: self
                .writer
                .source_token(
                    &lore_vault::SourceSelection::read(&self.root, from).unwrap(),
                    &[],
                )
                .unwrap(),
        }
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.parent).unwrap();
    }
}

#[test]
fn a_checked_save_and_an_atomic_rename_do_not_write_any_plan() {
    let v = Library::new();
    let path = v.root.join("章节.md");
    fs::write(&path, "原文").unwrap();
    let version = read_text_file(&path).unwrap().version();
    v.writer
        .save_content("章节.md", "保存", SaveMode::Checked(version))
        .unwrap();
    v.writer.apply(v.rename("章节.md", "归档")).unwrap();
    assert_eq!(fs::read_to_string(v.root.join("归档.md")).unwrap(), "保存");
    assert!(pending_rename(&v.data, &v.root, &v.id).unwrap().is_none());
    assert!(!v.data.join("rename").exists());
}

#[test]
fn unknown_slot_is_preserved_and_blocks_the_entire_scope_including_drafts_and_temp_ids() {
    let v = Library::new();
    let path = v.root.join("原件.md");
    fs::write(&path, "旧版").unwrap();
    let version = read_text_file(&path).unwrap().version();
    let draft = || write_recovery(&v.data, &v.root, &v.id, "原件.md", "尚未保存", &version);
    let record = draft().unwrap();
    let expected = v
        .writer
        .source_token(
            &lore_vault::SourceSelection::read(&v.root, "原件.md").unwrap(),
            &[],
        )
        .unwrap();
    let rename = v.rename("原件.md", "副本");
    let dir = v.data.join("rename").join(&v.id);
    fs::create_dir_all(&dir).unwrap();
    let plan = dir.join("plan.json");
    let bytes = b"{\"format\":\"lore.local.rename\",\"version\":99}";
    fs::write(&plan, bytes).unwrap();
    let pending = pending_rename(&v.data, &v.root, &v.id).unwrap().unwrap();
    assert!(pending.token.is_none() && pending.from.is_none() && pending.to.is_none());
    assert!(pending.message.contains("暂停"));
    assert!(reconcile_rename(&v.data, &v.root, &v.id, "stale", &[]).is_err());
    assert!(pending_rename(&v.data, &v.root, "local-unknown").is_err());
    for change in [
        VaultMutation::Delete {
            rel_path: "原件.md".into(),
            expected,
        },
        rename,
        VaultMutation::CreateDirectory {
            parent_rel_path: None,
            name: "目录".into(),
        },
        VaultMutation::CreateBook { name: "书".into() },
    ] {
        assert!(v.writer.apply(change).is_err());
    }
    let unregistered = VaultWriter::new(&v.data, &v.root, "local-unknown", &[]);
    for writer in [&v.writer, &unregistered] {
        assert!(
            writer
                .save_content("原件.md", "新", SaveMode::Checked(version.clone()))
                .is_err()
        );
    }
    assert!(draft().is_err());
    assert!(clear_recovery(&v.data, &v.root, &v.id, "原件.md", &record).is_err());
    let records = read_recovery(&v.data, &v.root, &v.id, "原件.md").unwrap();
    assert_eq!(records.records.len(), 1);
    assert!(!records.records[0].verified && !records.warnings.is_empty());
    assert_eq!(records.records[0].info.log.content, "尚未保存");
    assert_eq!(fs::read(&plan).unwrap(), bytes);
    assert_eq!(fs::read_to_string(&path).unwrap(), "旧版");
    assert_eq!(fs::read_dir(&v.root).unwrap().count(), 1);
}

#[test]
fn refuse_ambiguous_markers_before_moving_files_or_ordinary_drafts() {
    let v = Library::new();
    v.writer
        .apply(VaultMutation::CreateBook { name: "旧".into() })
        .unwrap();
    let path = v.root.join("旧/.lore/book.json");
    let doc = "旧/资料.md";
    fs::write(v.root.join(doc), "初始").unwrap();
    let version = read_text_file(&v.root.join(doc)).unwrap().version();
    let token = write_recovery(&v.data, &v.root, &v.id, doc, "原稿", &version).unwrap();
    for malformed in [
        "{",
        "{}",
        r#"[1,"旧"]"#,
        r#"{"version":1,"title":true}"#,
        r#"{"version":1,"title":"旧","title":"其他"}"#,
        r#"{"version":0,"version":1,"title":"旧"}"#,
        r#"{"version":2,"title":"旧"}"#,
    ] {
        fs::write(&path, malformed).unwrap();
        let error = v.writer.apply(v.rename("旧", "新")).unwrap_err();
        assert_eq!(error.code(), "unsupported-format");
        assert_eq!(fs::read(&path).unwrap(), malformed.as_bytes());
        assert!(!v.root.join("新").exists());
        assert!(pending_rename(&v.data, &v.root, &v.id).unwrap().is_none());
        let drafts = read_recovery(&v.data, &v.root, &v.id, doc).unwrap();
        assert_eq!(drafts.records[0].token, token);
    }
}

#[cfg(unix)]
#[test]
fn symlinked_intent_parent_is_never_used_even_before_first_move() {
    let v = Library::new();
    v.writer
        .apply(VaultMutation::CreateBook {
            name: "原书".into(),
        })
        .unwrap();
    let rename = v.rename("原书", "新书");
    let outside = v.parent.join("outside");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, v.data.join("rename")).unwrap();
    assert!(v.writer.apply(rename.clone()).is_err());
    assert!(v.root.join("原书/.lore/book.json").is_file());
    assert!(!v.root.join("新书").exists());
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
    // A malformed registry root stops even before the plan can be read.
    let error = pending_rename(&v.data, &v.root, &v.id).unwrap_err();
    assert_eq!(error.code(), "unsupported-format");
    assert!(
        fs::symlink_metadata(v.data.join("rename"))
            .unwrap()
            .is_symlink()
    );

    // A foreign entry within an otherwise valid slot is shown as pending,
    // with no authority to resolve, clean up or replace the linked bytes.
    fs::remove_file(v.data.join("rename")).unwrap();
    let slot = v.data.join("rename").join(&v.id);
    fs::create_dir_all(&slot).unwrap();
    let original = outside.join("plan.json");
    fs::write(&original, "外部文件").unwrap();
    std::os::unix::fs::symlink(&original, slot.join("plan.json")).unwrap();
    let blocked = pending_rename(&v.data, &v.root, &v.id).unwrap().unwrap();
    assert!(blocked.token.is_none() && blocked.abandon.is_none());
    assert!(reconcile_rename(&v.data, &v.root, &v.id, "", &[]).is_err());
    assert!(abandon_rename(&v.data, &v.root, &v.id, "any").is_err());
    assert!(v.writer.apply(rename.clone()).is_err());
    assert_eq!(fs::read_to_string(&original).unwrap(), "外部文件");
    assert!(
        fs::symlink_metadata(slot.join("plan.json"))
            .unwrap()
            .is_symlink()
    );
}

#[cfg(unix)]
#[test]
fn reject_a_write_only_parent_before_moving_any_drafts_when_sync_is_unavailable() {
    use std::os::unix::fs::PermissionsExt;
    let v = Library::new();
    let path = v.root.join("原文.md");
    fs::write(&path, "正文").unwrap();
    let version = read_text_file(&path).unwrap().version();
    let token = write_recovery(&v.data, &v.root, &v.id, "原文.md", "草稿", &version).unwrap();
    let permissions = fs::metadata(&v.root).unwrap().permissions();
    fs::set_permissions(&v.root, fs::Permissions::from_mode(0o300)).unwrap();
    // Privileged CI accounts can still open this directory.
    let can_sync = fs::File::open(&v.root)
        .and_then(|file| file.sync_all())
        .is_ok();
    let attempt = v.writer.apply(v.rename("原文.md", "新名"));
    fs::set_permissions(&v.root, permissions).unwrap();
    let (current, other) = if can_sync {
        assert!(attempt.unwrap().warning.is_none());
        ("新名.md", "原文.md")
    } else {
        assert_eq!(attempt.unwrap_err().code(), "io");
        ("原文.md", "新名.md")
    };
    assert_eq!(fs::read_to_string(v.root.join(current)).unwrap(), "正文");
    assert!(!v.root.join(other).exists());
    let drafts = read_recovery(&v.data, &v.root, &v.id, current).unwrap();
    assert_eq!(drafts.records.len(), 1);
    assert_eq!(drafts.records[0].info.log.content, "草稿");
    assert_eq!(drafts.records[0].token == token, !can_sync);
    assert!(pending_rename(&v.data, &v.root, &v.id).unwrap().is_none());
}

#[test]
fn abandoned_damaged_preparation_archives_exact_bytes_and_unblocks_the_vault() {
    let v = Library::new();
    let path = v.root.join("原件.md");
    fs::write(&path, "正文").unwrap();
    let version = read_text_file(&path).unwrap().version();
    let draft = write_recovery(&v.data, &v.root, &v.id, "原件.md", "草稿", &version).unwrap();
    let slot = v.data.join("rename").join(&v.id);
    fs::create_dir_all(&slot).unwrap();
    let bytes = b"{\"format\":\"lore.local.rename\",\"version\":1,\"sha256\"";
    fs::write(slot.join("preparing.json"), bytes).unwrap();
    let pending = pending_rename(&v.data, &v.root, &v.id).unwrap().unwrap();
    assert!(pending.token.is_none() && pending.from.is_none() && pending.to.is_none());
    let offer = pending
        .abandon
        .expect("owned preparation must offer abandon");
    assert!(abandon_rename(&v.data, &v.root, &v.id, "stale").is_err());
    assert_eq!(fs::read(slot.join("preparing.json")).unwrap(), bytes);

    let receipt = abandon_rename(&v.data, &v.root, &v.id, &offer.token).unwrap();
    assert_eq!(receipt.record.source, "preparing.json");
    assert_eq!(
        receipt.record.evidence_sha256,
        lore_core::text::sha256_hex(bytes)
    );
    assert_eq!(receipt.record.evidence_bytes, bytes.len() as u64);
    assert_eq!(receipt.warning, None);
    let evidence = v
        .data
        .join("rename-abandoned")
        .join(&v.id)
        .join(format!("{}.bin", receipt.record.id));
    assert_eq!(fs::read(evidence).unwrap(), bytes);
    assert!(!slot.exists());
    assert!(pending_rename(&v.data, &v.root, &v.id).unwrap().is_none());
    let catalog = list_rename_abandons(&v.data, &v.root, &v.id).unwrap();
    assert!(catalog.warnings.is_empty());
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].id, receipt.record.id);
    assert_eq!(fs::read_to_string(&path).unwrap(), "正文");
    let records = read_recovery(&v.data, &v.root, &v.id, "原件.md").unwrap();
    assert_eq!(records.records.len(), 1);
    assert_eq!(records.records[0].token, draft);
    assert_eq!(records.records[0].info.log.content, "草稿");

    let expected = v
        .writer
        .source_token(
            &lore_vault::SourceSelection::read(&v.root, "原件.md").unwrap(),
            &[],
        )
        .unwrap();
    v.writer
        .apply(VaultMutation::Delete {
            rel_path: "原件.md".into(),
            expected,
        })
        .unwrap_or_else(|error| panic!("path operations must unblock: {error}"));
    assert!(!path.exists());
}

#[test]
fn foreign_or_unknown_slot_content_is_not_offered_for_abandon() {
    let v = Library::new();
    let slot = v.data.join("rename").join(&v.id);
    fs::create_dir_all(&slot).unwrap();
    let foreign = serde_json::json!({
        "format": "lore.local.rename",
        "version": 1,
        "sha256": "unused",
        "plan": { "root": v.parent.join("other"), "vault_id": v.id },
    });
    let bytes = serde_json::to_vec(&foreign).unwrap();
    fs::write(slot.join("plan.json"), &bytes).unwrap();
    let pending = pending_rename(&v.data, &v.root, &v.id).unwrap().unwrap();
    assert!(pending.token.is_none() && pending.from.is_none() && pending.to.is_none());
    assert!(pending.abandon.is_none());
    assert_eq!(
        abandon_rename(&v.data, &v.root, &v.id, "any")
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(fs::read(slot.join("plan.json")).unwrap(), bytes);
    assert!(!v.data.join("rename-abandoned").exists());
    assert!(
        list_rename_abandons(&v.data, &v.root, &v.id)
            .unwrap()
            .entries
            .is_empty()
    );

    fs::write(slot.join("unknown.json"), b"keep").unwrap();
    let pending = pending_rename(&v.data, &v.root, &v.id).unwrap().unwrap();
    assert!(pending.abandon.is_none());
    assert!(abandon_rename(&v.data, &v.root, &v.id, "any").is_err());
    assert_eq!(fs::read(slot.join("plan.json")).unwrap(), bytes);
    assert_eq!(fs::read(slot.join("unknown.json")).unwrap(), b"keep");
    assert!(!v.data.join("rename-abandoned").exists());
}
