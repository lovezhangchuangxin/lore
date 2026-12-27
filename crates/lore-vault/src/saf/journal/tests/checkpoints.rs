use super::*;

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
