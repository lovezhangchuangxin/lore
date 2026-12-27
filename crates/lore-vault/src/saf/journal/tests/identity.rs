use super::*;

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
