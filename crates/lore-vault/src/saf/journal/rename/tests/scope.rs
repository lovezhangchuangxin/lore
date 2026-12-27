use super::*;

#[test]
fn rename_refuses_a_reused_document_with_an_unmatched_checkpoint() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("别的文件留下的草稿").unwrap();
    let expected = fs::read(old.dir.join("draft.lore")).unwrap();
    let mut replaced = unchanged();
    replaced.set_identity(key("other provider object"));
    let mut changed = unchanged();
    changed
        .old
        .as_mut()
        .unwrap()
        .insert(String::new(), key("different bytes"));
    for source in [replaced, changed] {
        assert!(prepare(&data, URI, "a.md", "b.md", false, source).is_err());
        assert!(pending(&data).unwrap().is_empty());
        assert_eq!(fs::read(old.dir.join("draft.lore")).unwrap(), expected);
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn interrupted_directory_rename_tracks_closed_logs_and_prior_versions_only_under_prefix() {
    let (data, _) = fixture();
    let old = entry(&data, "甲/子/a.md");
    let new = entry(&data, "乙/子/a.md");
    let other = entry(&data, "甲乙/b.md");
    let prior = old.write("早稿").unwrap();
    old.persist("pending.lore", "保存中", Some(vec![255, 0, 1]), Some(prior))
        .unwrap();
    old.archive_pending().unwrap();
    old.write("最新").unwrap();
    other.write("邻居").unwrap();
    prepare(
        &data,
        URI,
        "甲",
        "乙",
        false,
        observation(Some(snapshot()), None, &["甲", "甲乙"]),
    )
    .unwrap();
    assert!(guard(&data, URI, "甲/子/a.md").is_err());
    assert!(guard(&data, URI, "乙/子/a.md").is_err());
    guard(&data, URI, "甲乙/b.md").unwrap();
    assert!(guard(&data, URI, "乙 (1)/子/a.md").is_err());
    for actual in [
        observation(None, None, &["甲乙"]),
        observation(Some(snapshot()), Some(snapshot()), &["甲", "乙", "甲乙"]),
        observation(None, Some(Snapshot::new()), &["乙", "甲乙"]),
    ] {
        assert!(restart(&data).review(&data, &actual).is_err());
        assert_eq!(old.read().unwrap().unwrap().log.content, "最新");
        assert!(new.read().unwrap().is_none());
    }
    assert!(
        restart(&data)
            .review(&data, &observation(None, Some(snapshot()), &["乙", "甲乙"]))
            .unwrap()
    );
    assert!(load(&data, URI).unwrap().is_none());
    assert!(old.read().unwrap().is_none());
    assert_eq!(fs::read_dir(&old.dir).unwrap().count(), 1);
    assert_eq!(new.read().unwrap().unwrap().log.content, "最新");
    let pending = new.load("pending.lore").unwrap().unwrap();
    assert_eq!(pending.rel_path, "乙/子/a.md");
    assert_eq!(pending.bytes(Version::Before).unwrap(), [255, 0, 1]);
    assert_eq!(pending.bytes(Version::Draft).unwrap(), "保存中".as_bytes());
    assert_eq!(pending.bytes(Version::Prior).unwrap(), "早稿".as_bytes());
    assert_eq!(other.read().unwrap().unwrap().log.content, "邻居");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn refuses_target_and_orphan_and_changed_source_and_can_cancel_untouched_intent() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let new = entry(&data, "b.md");
    new.write("unrelated").unwrap();
    assert!(rename(&data).is_err());
    new.clear().unwrap();
    entry(&data, "甲/孤立.md").write("orphan").unwrap();
    assert!(
        prepare(
            &data,
            URI,
            "甲",
            "乙",
            false,
            observation(Some(snapshot()), None, &["甲"])
        )
        .is_err()
    );
    old.write("draft").unwrap();
    rename(&data).unwrap();
    assert!(!restart(&data).review(&data, &unchanged()).unwrap());
    rename(&data).unwrap();
    old.write("new edit").unwrap();
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert!(new.read().unwrap().is_none());
    assert_eq!(old.read().unwrap().unwrap().log.content, "new edit");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn unchanged_source_still_requires_identity_every_planned_log_and_complete_listing() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("早稿").unwrap();
    rename(&data).unwrap();
    let mut actual = unchanged();
    actual.names.remove("邻居.md");
    assert!(restart(&data).review(&data, &actual).is_err());
    let mut changed = unchanged();
    changed.set_identity(key("different uri"));
    assert!(restart(&data).review(&data, &changed).is_err());
    let file = old.dir.join("draft.lore");
    let saved = fs::read(&file).unwrap();
    fs::remove_file(&file).unwrap();
    assert!(restart(&data).review(&data, &unchanged()).is_err());
    fs::write(&file, saved).unwrap();
    assert!(!restart(&data).review(&data, &unchanged()).unwrap());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn interrupted_creation_checks_only_empty_targets_and_isolates_new_siblings() {
    for (name, dir) in [("稿/新.md", false), ("稿/新", true)] {
        let (data, _) = fixture();
        let before = || observation(None, None, &["邻居.md"]);
        prepare(&data, URI, "", name, dir, before()).unwrap();
        assert!(guard(&data, URI, name).is_err());
        guard(&data, URI, "稿/邻居.md").unwrap();
        guard(&data, URI, "别处/新.md").unwrap();
        assert!(guard(&data, URI, "稿/自动改名.md").is_err());
        let id = only_row(&data).id;
        let mut plan = selected(&data, &id).unwrap();
        let mut actual = before();
        actual.names.insert("自动改名.md".into());
        assert!(
            plan.review(&data, &actual)
                .unwrap_err()
                .message
                .contains("自动改名")
        );
        actual = before();
        actual.names.insert(leaf(name).into());
        actual.set_identity(key("uri"));
        actual.new = Some(file());
        assert!(plan.review(&data, &actual).is_err());
        actual.new = Some(plan.snapshot.clone());
        assert!(plan.review(&data, &actual).unwrap());
        assert!(selected(&data, &id).is_err());
        prepare(&data, URI, "", name, dir, before()).unwrap();
        assert!(!restart(&data).review(&data, &before()).unwrap());
        assert!(pending(&data).unwrap().is_empty());
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn invalid_parent_snapshots_and_duplicate_transfers_are_rejected() {
    let (data, _) = fixture();
    for name in ["/a.md", "../escape", "子/a.md", "a//b"] {
        let snapshot = Snapshot::from([("".into(), "dir".into()), (name.into(), key("file"))]);
        let bad = observation(Some(snapshot), None, &["旧"]);
        assert!(prepare(&data, URI, "旧", "新", false, bad).is_err());
        assert!(pending(&data).unwrap().is_empty());
    }
    entry(&data, "a.md").write("稿").unwrap();
    let mut plan = rename(&data).unwrap();
    let duplicate =
        serde_json::from_slice(&serde_json::to_vec(&plan.transfers[0]).unwrap()).unwrap();
    plan.transfers.push(duplicate);
    assert!(plan.validate(&key(URI)).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn identity_of_each_child_is_checked_before_and_during_a_directory_move() {
    let (data, _) = fixture();
    let old = entry(&data, "甲/子/a.md");
    old.write("归属已核对").unwrap();
    let before = || observation(Some(snapshot()), None, &["甲"]);
    let mut changed = before();
    changed
        .identities
        .insert("子/a.md".into(), key("replacement"));
    assert!(prepare(&data, URI, "甲", "乙", false, changed).is_err());
    let mut partial = before();
    partial.identities.remove("附件");
    assert!(prepare(&data, URI, "甲", "乙", false, partial).is_err());
    let mut plan = prepare(&data, URI, "甲", "乙", false, before()).unwrap();
    let mut swapped = before();
    swapped
        .identities
        .insert("附件".into(), key("same bytes, other object"));
    assert!(plan.review(&data, &swapped).is_err());
    let mut after = observation(None, Some(snapshot()), &["乙"]);
    after.set_identity(key("new root"));
    after.identities.insert("子/a.md".into(), key("new child"));
    plan.begin_publication(&data, &after).unwrap();
    let mut later = observation(None, Some(snapshot()), &["乙"]);
    later.set_identity(after.identity.clone());
    assert!(restart(&data).review(&data, &later).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "归属已核对");
    assert!(restart(&data).review(&data, &after).unwrap());
    assert!(old.read().unwrap().is_none());
    let mut new = entry(&data, "乙/子/a.md");
    assert!(new.read().unwrap().is_none());
    new.identity = key("new child");
    assert_eq!(new.read().unwrap().unwrap().log.content, "归属已核对");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn a_late_structural_request_cannot_take_over_a_reassigned_tree() {
    let (data, _) = fixture();
    let result = Plan::prepare(&data, URI, "old-vault", "a.md", "b.md", false, unchanged());
    assert_eq!(result.err().unwrap().code, "conflict");
    assert!(pending(&data).unwrap().is_empty());
    assert!(!data.join("saf-rename").exists());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn rename_reserves_room_for_target_identity_before_writing_either_intent() {
    let (data, _) = fixture();
    let mut example = rename(&data).unwrap();
    example.begin_publication(&data, &moved()).unwrap();
    let size = fs::metadata(replica(&data, "publishing")).unwrap().len() as usize;
    assert!(example.review(&data, &moved()).unwrap());
    let prepare = |n| {
        let mut before = unchanged();
        // A new list member adds two quotes and a comma to the canonical bytes.
        before.names.insert("x".repeat(n));
        prepare(&data, URI, "a.md", "b.md", false, before)
    };
    let max = intent::LIMIT - size - 3;
    assert!(prepare(max + 1).is_err());
    assert!(pending(&data).unwrap().is_empty());
    let mut exact = prepare(max).unwrap();
    exact.begin_publication(&data, &moved()).unwrap();
    assert_eq!(
        fs::metadata(replica(&data, "publishing")).unwrap().len() as usize,
        intent::LIMIT
    );
    fs::remove_dir_all(data).unwrap();
}
