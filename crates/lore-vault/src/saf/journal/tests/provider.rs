use super::*;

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
                Err(SafError::new(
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
