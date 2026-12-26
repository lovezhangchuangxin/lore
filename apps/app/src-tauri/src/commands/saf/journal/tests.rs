use super::*;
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
    journal.ensure_no_draft().unwrap();
    journal.write("草稿").unwrap();
    assert!(journal.ensure_no_draft().is_err());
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
    let failed = publish_private(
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
        publish_private(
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
    assert_eq!(result.hash, sha256_hex("完整\n".as_bytes()));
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
