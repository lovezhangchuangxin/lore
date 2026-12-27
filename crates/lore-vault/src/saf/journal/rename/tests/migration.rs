use super::*;

#[test]
fn unplanned_versions_after_interruption_block_publication_on_either_side() {
    for path in ["甲/子/a.md", "乙/子/a.md"] {
        let (data, _) = fixture();
        prepare(
            &data,
            URI,
            "甲",
            "乙",
            false,
            observation(Some(snapshot()), None, &["甲"]),
        )
        .unwrap();
        let late = entry(&data, path);
        late.write("未计划的草稿").unwrap();
        assert!(
            restart(&data)
                .review(&data, &observation(None, Some(snapshot()), &["乙"]))
                .is_err()
        );
        assert_eq!(late.read().unwrap().unwrap().log.content, "未计划的草稿");
        assert!(guard(&data, URI, path).is_err());
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn resume_partial_publication_without_overwriting_unrelated_bytes() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let new = entry(&data, "b.md");
    old.write("text").unwrap();
    old.persist("pending.lore", "b", Some(vec![2]), None)
        .unwrap();
    let mut plan = rename(&data).unwrap();
    fs::create_dir_all(&new.dir).unwrap();
    let conflict = new.dir.join("pending.lore");
    fs::write(&conflict, "unexpected").unwrap();
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert_eq!(fs::read(&conflict).unwrap(), b"unexpected");
    assert!(old.dir.join("draft.lore").exists());
    assert!(!new.dir.join("draft.lore").exists());
    fs::remove_file(conflict).unwrap();
    plan.begin_publication(&data, &moved()).unwrap();
    assert!(restart(&data).review(&data, &unchanged()).is_err());
    for name in ACTIVE {
        old.load(name)
            .unwrap()
            .unwrap()
            .migrate("b.md", &new.dir.join(name))
            .unwrap();
    }
    fs::remove_file(old.dir.join("draft.lore")).unwrap();
    assert!(restart(&data).review(&data, &moved()).unwrap());
    assert!(old.read().unwrap().is_none());
    assert_eq!(new.read().unwrap().unwrap().log.content, "text");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn preexisting_copy_without_marker_is_never_adopted_and_corrupt_segments_stop_removal() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let new = entry(&data, "b.md");
    old.write("important").unwrap();
    let mut plan = rename(&data).unwrap();
    fs::create_dir_all(&new.dir).unwrap();
    let target = new.dir.join("draft.lore");
    old.load("draft.lore")
        .unwrap()
        .unwrap()
        .migrate("b.md", &target)
        .unwrap();
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert!(!replica(&data, "publishing").exists());
    plan.begin_publication(&data, &moved()).unwrap();
    let mut bytes = fs::read(&target).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&target, &bytes).unwrap();
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "important");
    assert_eq!(fs::read(target).unwrap(), bytes);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn last_replica_during_cleanup_is_sufficient_to_complete_publication() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("待迁移").unwrap();
    let mut plan = rename(&data).unwrap();
    plan.begin_publication(&data, &moved()).unwrap();
    plan.publish(&data).unwrap();
    let before = only_row(&data).id;
    for suffix in ["json", "mirror"] {
        fs::remove_file(replica(&data, suffix)).unwrap();
    }
    assert!(selected(&data, &before).is_err());
    assert!(guard(&data, URI, "邻居.md").is_err());
    let mut last = selected(&data, &only_row(&data).id).unwrap();
    assert!(last.review(&data, &unchanged()).is_err());
    assert!(last.review(&data, &moved()).unwrap());
    assert_eq!(
        entry(&data, "b.md").read().unwrap().unwrap().log.content,
        "待迁移"
    );
    assert!(pending(&data).unwrap().is_empty());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn publication_requires_its_own_verifiable_identity_and_the_same_intent() {
    let (data, _) = fixture();
    let mut plan = rename(&data).unwrap();
    let identity = key("checked target");
    plan.begin_publication(&data, &moved_as(&identity)).unwrap();
    let marker = replica(&data, "publishing");
    let saved = fs::read_to_string(&marker).unwrap();
    let changed = saved.replacen(&identity, &key("replacement"), 1);
    assert_ne!(saved, changed);
    let (other, _) = fixture();
    let mut another = unchanged();
    another.set_identity(key("different source"));
    let mut different = prepare(&other, URI, "a.md", "b.md", false, another).unwrap();
    different
        .begin_publication(&other, &moved_as(&identity))
        .unwrap();
    for bytes in [
        changed.into_bytes(),
        fs::read(replica(&data, "json")).unwrap(),
        fs::read(replica(&other, "publishing")).unwrap(),
    ] {
        fs::write(&marker, &bytes).unwrap();
        let row = only_row(&data);
        assert!(selected(&data, &row.id).is_err());
        assert!(guard(&data, URI, "邻居.md").is_err());
        let id = row
            .raw_ids
            .iter()
            .find(|id| id.contains(".publishing/"))
            .unwrap();
        let mut out = vec![];
        center::export_raw(&data, id, &mut out).unwrap();
        assert_eq!(out, bytes);
    }
    fs::remove_dir_all(other).unwrap();
    fs::remove_dir_all(data).unwrap();
}
