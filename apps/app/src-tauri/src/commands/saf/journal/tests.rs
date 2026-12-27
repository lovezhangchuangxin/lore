use super::checkpoint::CheckpointRevision;
use super::*;
use lore_vault::{RecoveryInfo, register_tree_uri};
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

#[test]
fn validates_paths_and_keeps_uri_keys_opaque() {
    let (data, journal) = fixture();
    for invalid in [
        ".lore/book.json",
        "../a.md",
        "/a.md",
        "a\\b.md",
        "a.txt",
        "a//b.md",
    ] {
        assert!(validate(invalid).is_err());
    }
    assert_eq!(
        journal.read_checkpoint().unwrap().revision,
        CheckpointRevision::default()
    );
    journal.write("草稿").unwrap();
    assert!(journal.read_checkpoint().unwrap().revision.draft.is_some());
    let same = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
    assert_eq!(same.registration.vault_id, journal.registration.vault_id);
    assert_eq!(same.read().unwrap().unwrap().log.content, "草稿");
    let config = fs::read(data.join("config.json")).unwrap();
    for id in ["opaque/id", ".", "..", "%ZZ", "%2", "a%"] {
        assert!(
            Journal::new(
                &data,
                &format!("content://documents/tree/{id}"),
                REL,
                FileKind::Chapter
            )
            .is_err()
        );
        assert_eq!(fs::read(data.join("config.json")).unwrap(), config);
    }
    register_tree_uri(&data, "content://documents/tree/opaque%252Fid").unwrap();
    let other = Journal::new(
        &data,
        "content://documents/tree/opaque%252Fid",
        REL,
        FileKind::Chapter,
    )
    .unwrap();
    assert_ne!(same.registration.vault_id, other.registration.vault_id);
    assert!(other.read().unwrap().is_none());
    fs::write(journal.dir.join("draft.lore"), "broken").unwrap();
    assert!(journal.read().is_err());
    assert!(journal.dir.join("draft.lore").exists());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn looking_up_a_journal_cannot_add_an_unregistered_tree() {
    let (data, _) = fixture();
    let config = data.join("config.json");
    let before = fs::read(&config).unwrap();
    let denied = Journal::new(
        &data,
        "content://documents/tree/new",
        REL,
        FileKind::Chapter,
    );
    assert!(denied.is_err());
    assert_eq!(fs::read(config).unwrap(), before);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn requires_raw_hash_unless_overwrite_is_explicit_and_unambiguous() {
    let (data, journal) = fixture();
    let old = sha256_hex(b"a\n");
    for (overwrite, expected) in [
        (false, None),
        (false, Some(old.as_str())),
        (true, Some(old.as_str())),
    ] {
        let err = journal
            .prepare_save()
            .unwrap()
            .commit(
                "new",
                overwrite,
                expected,
                || Ok(b"a\r\n".to_vec()),
                |_, _| panic!("must not open output"),
            )
            .unwrap_err();
        assert_eq!(err.code, "conflict");
    }
    assert!(!journal.dir.exists());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn failed_private_writes_and_failed_verification_do_not_publish_a_prefix() {
    let (data, journal) = fixture();
    journal.write("完整草稿").unwrap();
    let path = journal.dir.join("draft.lore");
    let before = fs::read(&path).unwrap();
    let failed = publish_private::<()>(
        &path,
        true,
        |out| {
            out.write_all(b"partial").map_err(io)?;
            out.flush().map_err(io)?;
            Err(io("模拟写到一半空间不足"))
        },
        |_| panic!("incomplete write"),
    );
    assert!(failed.is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let copy = journal.dir.join("pending.lore");
    assert!(
        publish_private::<()>(
            &copy,
            false,
            |out| out.write_all(b"invalid").map_err(io),
            |_| Err(io("回读不符"))
        )
        .is_err()
    );
    assert!(!copy.exists());
    assert_eq!(fs::read_dir(journal.dir).unwrap().count(), 1);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn cannot_write_without_private_checkpoint() {
    let (data, journal) = fixture();
    fs::write(data.join("saf"), "obstruction").unwrap();
    assert!(
        journal
            .prepare_save()
            .and_then(|request| request.commit(
                "new",
                true,
                None,
                || Ok(vec![]),
                |_, _| panic!("no backup")
            ))
            .is_err()
    );
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn short_write_then_restart_and_explicit_repair_preserve_both_versions() {
    let (data, journal) = fixture();
    let before = b"\xff\xfeA\0".to_vec();
    let disk = RefCell::new(before.clone());
    let read = || Ok(disk.borrow().clone());
    let err = journal
        .prepare_save()
        .unwrap()
        .commit(
            "完整\n",
            false,
            Some(&sha256_hex(&before)),
            read,
            |_, _| {
                assert!(journal.dir.join("pending.lore").is_file());
                disk.borrow_mut().clear();
                Ok(())
            },
        )
        .unwrap_err();
    assert_eq!(err.code, "write-uncertain");
    let restarted = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
    let draft = restarted.read().unwrap().unwrap().log;
    assert_eq!(draft.content, "完整\n");
    let result = restarted
        .prepare_save()
        .unwrap()
        .commit(&draft.content, true, None, read, |hash, text| {
            assert_eq!(hash, sha256_hex(b""));
            disk.replace(text.as_bytes().to_vec());
            Ok(())
        })
        .unwrap();
    assert_eq!(result.version.hash, sha256_hex("完整\n".as_bytes()));
    assert!(restarted.read().unwrap().is_none());
    let archived = fs::read_dir(&journal.dir)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let record = Record::open(&archived).unwrap();
    assert_eq!(record.bytes(center::Version::Before).unwrap(), before);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn readback_failure_keeps_all_versions_and_edits_during_io_win_without_clock_order() {
    let (data, journal) = fixture();
    journal.write("保存前的草稿").unwrap();
    let path = journal.dir.join("draft.lore");
    // A later wall clock on an older draft must not determine which version wins.
    let mut prior = Record::open(&path).unwrap().log().unwrap();
    prior.saved_at_ms = 253402300799999;
    Record::set_clock_for_test(&path, prior.saved_at_ms);
    let written = std::cell::Cell::new(false);
    let result = journal.prepare_save().unwrap().commit(
        "本次保存",
        true,
        None,
        || {
            if written.get() {
                Err(io("read back failed"))
            } else {
                Ok(b"old".to_vec())
            }
        },
        |_, _| {
            assert_eq!(journal.read()?.unwrap().log.content, "本次保存");
            journal.write("保存中的新编辑")?;
            written.set(true);
            Ok(())
        },
    );
    assert_eq!(result.unwrap_err().code, "write-uncertain");
    let restarted = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
    assert_eq!(
        restarted.read().unwrap().unwrap().log.content,
        "保存中的新编辑"
    );
    let pending = restarted.load("pending.lore").unwrap().unwrap();
    assert_eq!(pending.bytes(center::Version::Before).unwrap(), b"old");
    assert_eq!(pending.log().unwrap().content, "本次保存");
    assert_eq!(
        pending.bytes(center::Version::Prior).unwrap(),
        "保存前的草稿".as_bytes()
    );
    restarted.clear().unwrap();
    assert_eq!(fs::read_dir(&journal.dir).unwrap().count(), 1);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn prewrite_provider_failure_is_rejected_and_does_not_leave_a_pending_write() {
    let (data, journal) = fixture();
    journal.write("较早草稿").unwrap();
    let disk = RefCell::new(b"old".to_vec());
    let read = || Ok(disk.borrow().clone());
    let error = journal
        .prepare_save()
        .unwrap()
        .commit(
            "待写正文",
            false,
            Some(&sha256_hex(b"old")),
            read,
            |_, _| {
                assert!(journal.dir.join("pending.lore").is_file());
                Err(CommandError::new(
                    "write-not-started",
                    "尚未开始写入：提供方未返回输出流。",
                ))
            },
        )
        .unwrap_err();
    assert_eq!(error.code, "write-not-started");
    assert_eq!(error.message, "尚未开始写入：提供方未返回输出流。");
    assert!(!journal.dir.join("pending.lore").exists());
    assert_eq!(journal.read().unwrap().unwrap().log.content, "较早草稿");
    assert_eq!(disk.borrow().as_slice(), b"old");

    // A normal retry after the provider is available must proceed instead of
    // being blocked by a phantom pending operation.
    journal
        .prepare_save()
        .unwrap()
        .commit(
            "重试正文",
            false,
            Some(&sha256_hex(b"old")),
            read,
            |_, text| {
                disk.replace(text.as_bytes().to_vec());
                Ok(())
            },
        )
        .unwrap();
    assert!(!journal.dir.join("pending.lore").exists());
    assert_eq!(disk.borrow().as_slice(), "重试正文".as_bytes());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn provider_failure_preserves_checkpoint_even_without_debounced_draft() {
    let (data, journal) = fixture();
    let result = journal.prepare_save().unwrap().commit(
        "draft",
        true,
        None,
        || Ok(vec![1]),
        |_, _| Err(io("permission lost")),
    );
    assert_eq!(result.unwrap_err().code, "write-uncertain");
    assert_eq!(journal.read().unwrap().unwrap().log.content, "draft");
    assert!(journal.clear().unwrap());
    assert!(journal.read().unwrap().is_none());
    fs::remove_dir_all(data).unwrap();
}
impl Journal {
    pub(super) fn new(
        data: &Path,
        tree: &str,
        rel: &str,
        kind: FileKind,
    ) -> Result<Self, CommandError> {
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
    pub(super) fn read(&self) -> Result<Option<RecoveryInfo>, CommandError> {
        Ok(self.read_checkpoint()?.info)
    }
    pub(super) fn write_draft(
        &self,
        content: &str,
        preserve: bool,
    ) -> Result<CheckpointRevision, CommandError> {
        self.write_checkpoint(&self.read_checkpoint()?.revision, content, preserve)
    }
    pub(super) fn clear(&self) -> Result<bool, CommandError> {
        self.clear_checkpoint(&self.read_checkpoint()?.revision)
    }
    pub(super) fn archive_pending(&self) -> Result<(), CommandError> {
        let p = self.load("pending.lore")?.unwrap();
        p.archive()
    }
    pub(super) fn write(&self, text: &str) -> Result<RecoveryLog, CommandError> {
        self.write_draft(text, false)?;
        self.load("draft.lore")?.unwrap().log()
    }
    pub(super) fn persist(
        &self,
        name: &str,
        text: &str,
        before: Option<Vec<u8>>,
        prior: Option<RecoveryLog>,
    ) -> Result<(), CommandError> {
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

#[test]
fn provider_reuse_and_vault_reassignment_leave_old_drafts_for_manual_review() {
    for cause in ["object", "bytes", "vault"] {
        let (data, old) = fixture();
        let revision = old.write_draft("待核对", false).unwrap();
        let raw = fs::read(old.dir.join("draft.lore")).unwrap();
        let mut id = old.registration.vault_id.clone();
        let mut identity = old.identity.clone();
        let mut baseline = version(b"original");
        match cause {
            "object" => identity = sha256_hex(b"new object"),
            "bytes" => baseline = version(b"other document"),
            _ => {
                let config = data.join("config.json");
                let text = fs::read_to_string(&config).unwrap();
                fs::write(&config, text.replace(&id, "vault-new")).unwrap();
                assert!(
                    Journal::bind(&data, TREE, REL, old.kind, &id, &identity, &baseline).is_err()
                );
                id = "vault-new".into();
            }
        }
        let next = Journal::bind(&data, TREE, REL, old.kind, &id, &identity, &baseline).unwrap();
        let actual = next.read_checkpoint().unwrap();
        assert!(actual.info.is_none());
        assert!(actual.warning.unwrap().contains("恢复中心"));
        assert_eq!(actual.revision, revision);
        assert!(next.clear_checkpoint(&revision).is_err());
        assert!(next.prepare_save().unwrap().prior.is_none());
        assert_eq!(fs::read(old.dir.join("draft.lore")).unwrap(), raw);
        let receipt = next.write_checkpoint(&revision, "新稿", false).unwrap();
        let backup = next
            .dir
            .join(format!("interrupted-{}.lore", revision.draft.unwrap()));
        assert_eq!(fs::read(&backup).unwrap(), raw);
        assert_eq!(next.read().unwrap().unwrap().log.content, "新稿");
        assert!(next.clear_checkpoint(&receipt).unwrap());
        assert_eq!(fs::read(backup).unwrap(), raw);
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn late_draft_writes_and_cleanup_cannot_claim_a_new_generation_even_with_the_same_content() {
    let (data, j) = fixture();
    let empty = j.read_checkpoint().unwrap().revision;
    let original = j.write_checkpoint(&empty, "同文", false).unwrap();
    assert!(j.clear_checkpoint(&original).unwrap());
    let next = j.write_checkpoint(&empty, "同文", false).unwrap();
    assert_ne!(original, next);
    for stale in [empty, original] {
        assert!(j.write_checkpoint(&stale, "旧窗口", true).is_err());
        assert!(j.clear_checkpoint(&stale).is_err());
        assert_eq!(j.read_checkpoint().unwrap().revision, next);
    }
    let mut invalid = next.clone();
    invalid.pending = Some("xx".into());
    assert!(j.write_checkpoint(&invalid, "坏回执", false).is_err());
    assert!(j.clear_checkpoint(&invalid).is_err());
    assert_eq!(fs::read_dir(&j.dir).unwrap().count(), 1);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn pending_authority_never_transfers_to_an_unread_save_or_blocks_a_later_draft() {
    let (data, j) = fixture();
    j.persist("pending.lore", "上次写入", Some(b"original".to_vec()), None)
        .unwrap();
    let observed = j.read_checkpoint().unwrap().revision;
    let queued = j.prepare_save().unwrap();
    let path = j.dir.join("pending.lore");
    fs::rename(&path, j.dir.join("prior.lore")).unwrap();
    j.persist("pending.lore", "后来者", Some(b"original".to_vec()), None)
        .unwrap();
    let raw = fs::read(&path).unwrap();
    let next = j.write_checkpoint(&observed, "继续写稿", false).unwrap();
    assert_eq!(next.pending, observed.pending);
    assert!(j.clear_checkpoint(&next).is_err());
    assert!(
        queued
            .commit(
                "旧保存",
                true,
                None,
                || Ok(b"original".to_vec()),
                |_, _| panic!("changed pending")
            )
            .is_err()
    );
    assert_eq!(fs::read(&path).unwrap(), raw);
    assert_eq!(j.read().unwrap().unwrap().log.content, "继续写稿");
    let accepted = j.read_checkpoint().unwrap().revision;
    assert_ne!(accepted.pending, next.pending);
    let disk = RefCell::new(b"original".to_vec());
    let saved = j
        .prepare_save()
        .unwrap()
        .commit(
            "确认保存",
            true,
            None,
            || Ok(disk.borrow().clone()),
            |_, text| {
                *disk.borrow_mut() = text.as_bytes().to_vec();
                Ok(())
            },
        )
        .unwrap();
    assert!(saved.warning.is_none());
    assert!(!path.exists());
    let updated = Journal::bind(
        &data,
        TREE,
        REL,
        j.kind,
        &j.registration.vault_id,
        &j.identity,
        &saved.version,
    )
    .unwrap();
    let last = updated
        .write_checkpoint(&accepted, "继续输入", false)
        .unwrap();
    assert!(updated.clear_checkpoint(&last).unwrap());
    assert_eq!(
        fs::read(
            j.dir
                .join(format!("interrupted-{}.lore", accepted.pending.unwrap()))
        )
        .unwrap(),
        raw
    );
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn opened_document_retains_the_authorized_baseline_only_for_the_latest_receipt() {
    let (data, j) = fixture();
    let mut opened = checkpoint::Opened::new(j.kind, j.identity.clone(), version(b"original"));
    let id = &j.registration.vault_id;
    let revision = j.read_checkpoint().unwrap().revision;
    assert!(opened.clear_source(id, &j.identity, &revision).is_err());
    assert_eq!(opened.current_kind(&j.identity).unwrap(), j.kind);
    assert_ne!(
        opened.current_kind(&j.identity).unwrap(),
        FileKind::Document
    );
    assert!(opened.current_kind(&sha256_hex(b"other")).is_err());
    opened.observe(&j, revision.clone(), &version(b"original"));
    let next = j.write_checkpoint(&revision, "编辑中", false).unwrap();
    opened.observe(&j, next.clone(), &version(b"original"));
    opened.committed(&version(b"after save"));
    let (_, old) = opened.clear_source(id, &j.identity, &next).unwrap();
    assert_eq!(old, &version(b"original"));
    assert_ne!(old, opened.current_version());
    assert!(
        opened
            .draft_kind(id, &j.identity, &next, opened.current_version())
            .is_ok()
    );
    assert!(opened.clear_source(id, &j.identity, &revision).is_err());
    assert!(opened.clear_source("other", &j.identity, &next).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn foreground_replacement_allows_only_the_dirty_editors_private_draft_until_reopened() {
    let (data, old) = fixture();
    let id = &old.registration.vault_id;
    let first = version(b"original");
    let second = version(b"replacement");
    let mut opened = checkpoint::Opened::new(old.kind, old.identity.clone(), first.clone());
    let revision = old.read_checkpoint().unwrap().revision;
    opened.observe(&old, revision.clone(), &first);
    let next = Journal::bind(
        &data,
        TREE,
        REL,
        FileKind::Document,
        id,
        &sha256_hex(b"replacement object"),
        &second,
    )
    .unwrap();
    opened.refresh(next.kind, next.identity.clone(), second.clone());
    assert!(opened.clear_source(id, &old.identity, &revision).is_err());
    assert!(
        opened
            .authorize_save(&old.prepare_save().unwrap(), true)
            .is_err()
    );
    assert!(
        opened
            .draft_kind(id, &old.identity, &revision, &second)
            .is_err()
    );
    assert!(
        opened
            .draft_kind(id, &next.identity, &revision, &second)
            .is_err()
    );
    assert_eq!(
        opened
            .draft_kind(id, &old.identity, &revision, &first)
            .unwrap(),
        old.kind
    );
    let latest = old
        .write_checkpoint(&revision, "还没来得及防抖的内容", false)
        .unwrap();
    opened.observe(&old, latest.clone(), &first);
    let bytes = fs::read(old.dir.join("draft.lore")).unwrap();
    assert!(opened.clear_source(id, &old.identity, &latest).is_err());
    assert!(opened.clear_source(id, &next.identity, &latest).is_err());
    let read = next.read_checkpoint().unwrap();
    assert!(read.info.is_none());
    assert!(read.warning.unwrap().contains("恢复中心"));
    assert_eq!(read.revision, latest);
    opened.observe(&next, read.revision, &second);
    assert!(
        opened
            .draft_kind(id, &old.identity, &latest, &first)
            .is_err()
    );
    assert_eq!(
        opened
            .draft_kind(id, &next.identity, &latest, &second)
            .unwrap(),
        next.kind
    );
    assert!(next.clear_checkpoint(&latest).is_err());
    next.write_checkpoint(&latest, "新文档", false).unwrap();
    assert_eq!(
        fs::read(
            next.dir
                .join(format!("interrupted-{}.lore", latest.draft.unwrap()))
        )
        .unwrap(),
        bytes
    );
    assert_eq!(next.read().unwrap().unwrap().log.content, "新文档");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn ordinary_save_cannot_take_an_unread_pending_even_when_the_original_is_unchanged() {
    let (data, j) = fixture();
    let original = version(b"original");
    let mut opened = checkpoint::Opened::new(j.kind, j.identity.clone(), original.clone());
    opened.observe(&j, j.read_checkpoint().unwrap().revision, &original);
    j.persist(
        "pending.lore",
        "已派发但未回执",
        Some(b"original".to_vec()),
        None,
    )
    .unwrap();
    let request = j.prepare_save().unwrap();
    assert_eq!(
        opened.authorize_save(&request, false).unwrap_err().code,
        "conflict"
    );
    opened.authorize_save(&request, true).unwrap();
    let unknown = Journal::bind(
        &data,
        TREE,
        REL,
        j.kind,
        &j.registration.vault_id,
        &j.identity,
        &version(b"unobserved"),
    )
    .unwrap();
    assert!(
        opened
            .authorize_save(&unknown.prepare_save().unwrap(), true)
            .is_err()
    );
    opened.observe(&j, j.read_checkpoint().unwrap().revision, &original);
    opened.authorize_save(&request, false).unwrap();
    assert_eq!(j.read().unwrap().unwrap().log.content, "已派发但未回执");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn a_commit_retires_the_old_overwrite_baseline_but_keeps_the_cleanup_receipt() {
    let (data, j) = fixture();
    let first = version(b"original");
    let mut opened = checkpoint::Opened::new(j.kind, j.identity.clone(), first.clone());
    let receipt = j.write_draft("先前草稿", false).unwrap();
    opened.observe(&j, receipt.clone(), &first);
    let queued = j.prepare_save().unwrap();
    opened.authorize_save(&queued, true).unwrap();
    // A fresh observation of this same object allows an explicit overwrite.
    opened.refresh(j.kind, j.identity.clone(), version(b"external change"));
    opened.authorize_save(&queued, true).unwrap();
    // A newer successful provider save is different. A delayed request must
    // not silently overwrite that commit using its predecessor's receipt.
    let second = version(b"committed");
    opened.committed(&second);
    let id = &j.registration.vault_id;
    assert!(opened.clear_source(id, &j.identity, &receipt).is_ok());
    assert!(opened.authorize_save(&queued, true).is_err());
    let latest = j
        .write_checkpoint(&receipt, "稍后落盘的旧基线草稿", false)
        .unwrap();
    opened.observe(&j, latest, &first);
    assert!(opened.authorize_save(&queued, true).is_err());
    let new = Journal::bind(&data, TREE, REL, j.kind, id, &j.identity, &second).unwrap();
    let current_request = new.prepare_save().unwrap();
    opened.authorize_save(&current_request, false).unwrap();
    opened.refresh(
        j.kind,
        j.identity.clone(),
        version(b"external change again"),
    );
    opened.authorize_save(&current_request, true).unwrap();
    assert!(opened.authorize_save(&queued, true).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn restart_on_a_truncated_provider_requires_manual_review_and_preserves_every_version() {
    for short in [b"".as_slice(), b"dra"] {
        let (data, j) = fixture();
        let disk = RefCell::new(b"original".to_vec());
        let read = || Ok(disk.borrow().clone());
        j.write("prior").unwrap();
        let result =
            j.prepare_save()
                .unwrap()
                .commit("draft", false, Some(&j.baseline), read, |_, _| {
                    disk.replace(short.to_vec());
                    Ok(())
                });
        assert_eq!(result.unwrap_err().code, "write-uncertain");
        let reopened = Journal::bind(
            &data,
            TREE,
            REL,
            j.kind,
            &j.registration.vault_id,
            &j.identity,
            &version(short),
        )
        .unwrap();
        let current = reopened.read_checkpoint().unwrap();
        assert!(current.info.is_none());
        assert!(current.warning.unwrap().contains("恢复中心"));
        assert!(reopened.clear_checkpoint(&current.revision).is_err());
        let rows = center::list(&data, 0, "").unwrap().entries;
        assert_eq!(rows.len(), 2);
        let id = &rows
            .iter()
            .find(|r| r.id.contains("/pending.lore/"))
            .unwrap()
            .id;
        let mut raw = vec![];
        center::export_raw(&data, id, &mut raw).unwrap();
        let checkpoint = center::selected(&data, id).unwrap();
        assert_eq!(
            checkpoint.bytes(center::Version::Before).unwrap(),
            b"original"
        );
        assert_eq!(checkpoint.bytes(center::Version::Prior).unwrap(), b"prior");
        let recovered = checkpoint.log().unwrap().content;
        assert_eq!(recovered, "draft");
        let saved = reopened
            .prepare_save()
            .unwrap()
            .commit(&recovered, true, None, read, |_, text| {
                disk.replace(text.as_bytes().to_vec());
                Ok(())
            })
            .unwrap();
        assert_eq!(saved.version.hash, sha256_hex(b"draft"));
        assert_eq!(
            fs::read(
                j.dir
                    .join(format!("interrupted-{}.lore", checkpoint.digest))
            )
            .unwrap(),
            raw
        );
        assert_eq!(j.read().unwrap().unwrap().log.content, "prior");
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn edits_during_provider_read_do_not_replace_the_frozen_prior_or_lose_the_new_draft() {
    let (data, j) = fixture();
    j.write("较早").unwrap();
    let result = j.prepare_save().unwrap().commit(
        "待写",
        true,
        None,
        || {
            j.write("读原稿时的新输入")?;
            Ok(b"before".to_vec())
        },
        |_, _| Err(io("interrupted")),
    );
    assert_eq!(result.unwrap_err().code, "write-uncertain");
    let p = j.load("pending.lore").unwrap().unwrap();
    assert_eq!(p.bytes(center::Version::Prior).unwrap(), "较早".as_bytes());
    assert_eq!(j.read().unwrap().unwrap().log.content, "读原稿时的新输入");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn later_edit_during_save_queue_is_never_classified_as_the_prior_draft() {
    for original in [None, Some("早稿")] {
        let (data, j) = fixture();
        if let Some(text) = original {
            j.write(text).unwrap();
        }
        let queued = j.prepare_save().unwrap();
        j.write("排队期间输入的新稿").unwrap();
        let error = queued
            .commit(
                "请求保存的内容",
                true,
                None,
                || Ok(vec![]),
                |_, _| Err(io("截断后中断")),
            )
            .unwrap_err();
        assert_eq!(error.code, "write-uncertain");
        let restarted = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
        assert_eq!(
            restarted.read().unwrap().unwrap().log.content,
            "排队期间输入的新稿"
        );
        let p = restarted.load("pending.lore").unwrap().unwrap();
        assert_eq!(p.log().unwrap().content, "请求保存的内容");
        assert_eq!(
            p.bytes(center::Version::Prior).ok().as_deref(),
            original.map(str::as_bytes)
        );
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn config_damage_never_renumbers_a_tree_or_replaces_a_private_draft() {
    let (data, journal) = fixture();
    journal.write("未决草稿").unwrap();
    let draft = journal.dir.join("draft.lore");
    let bytes = fs::read(&draft).unwrap();
    let path = data.join("config.json");
    let config = fs::read(&path).unwrap();
    let bad = br#"{"version":"future"}"#;
    fs::write(&path, bad).unwrap();
    assert!(Journal::new(&data, TREE, REL, FileKind::Chapter).is_err());
    assert_eq!(fs::read(&path).unwrap(), bad);
    fs::remove_file(&path).unwrap();
    assert!(Journal::new(&data, TREE, REL, FileKind::Chapter).is_err());
    assert!(!path.exists());
    assert_eq!(fs::read(&draft).unwrap(), bytes);
    fs::write(&path, &config).unwrap();
    let reopened = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
    assert_eq!(
        reopened.registration.vault_id,
        journal.registration.vault_id
    );
    assert_eq!(
        reopened.registration.device_id,
        journal.registration.device_id
    );
    assert_eq!(reopened.read().unwrap().unwrap().log.content, "未决草稿");
    assert_eq!(fs::read(&path).unwrap(), config);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn verified_provider_commit_survives_replaced_pending_during_cleanup() {
    let (data, j) = fixture();
    let disk = RefCell::new(b"original".to_vec());
    let path = j.dir.join("pending.lore");
    let saved = j
        .prepare_save()
        .unwrap()
        .commit(
            "已回读",
            true,
            None,
            || Ok(disk.borrow().clone()),
            |_, text| {
                *disk.borrow_mut() = text.as_bytes().to_owned();
                fs::rename(&path, j.dir.join("original.lore")).unwrap();
                fs::write(&path, b"unknown").unwrap();
                Ok(())
            },
        )
        .unwrap();
    assert_eq!(saved.version.hash, sha256_hex("已回读".as_bytes()));
    assert!(saved.warning.unwrap().contains("清理"));
    assert_eq!(&*disk.borrow(), "已回读".as_bytes());
    assert_eq!(fs::read(path).unwrap(), b"unknown");
    assert!(j.dir.join("original.lore").exists());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn private_publication_keeps_changed_or_substituted_stages_and_the_old_record() {
    for replace in [true, false] {
        for substitute in [true, false] {
            let (data, journal) = fixture();
            journal.write("完整草稿").unwrap();
            let draft = journal.dir.join("draft.lore");
            let before = fs::read(&draft).unwrap();
            let target = if replace {
                draft.clone()
            } else {
                journal.dir.join("pending.lore")
            };
            let mut staging = PathBuf::new();
            let foreign = if substitute { "新稿" } else { "异稿" };
            let result = publish_private(
                &target,
                replace,
                |w| w.write_all("新稿".as_bytes()).map_err(io),
                |tmp| {
                    staging = tmp.to_owned();
                    if substitute {
                        fs::rename(tmp, tmp.with_extension("original")).unwrap();
                    }
                    fs::write(tmp, foreign).unwrap();
                    Ok(())
                },
            );
            assert_eq!(result.unwrap_err().code, "io");
            assert_eq!(fs::read_to_string(staging).unwrap(), foreign);
            assert_eq!(fs::read(draft).unwrap(), before);
            if !replace {
                assert!(!target.exists());
            }
            fs::remove_dir_all(data).unwrap();
        }
    }
}

#[test]
fn private_publication_cannot_replace_a_late_arrival_during_verification() {
    let (data, journal) = fixture();
    journal.write("原始记录").unwrap();
    let target = journal.dir.join("draft.lore");
    let original = fs::read(&target).unwrap();
    let result = publish_private(
        &target,
        true,
        |w| w.write_all("待保存".as_bytes()).map_err(io),
        |_| {
            fs::rename(&target, journal.dir.join("before.lore")).unwrap();
            fs::write(&target, &original).unwrap();
            Ok(())
        },
    );
    assert_eq!(result.unwrap_err().code, "io");
    assert_eq!(fs::read(&target).unwrap(), original);
    assert_eq!(fs::read(journal.dir.join("before.lore")).unwrap(), original);
    fs::remove_dir_all(data).unwrap();
}
