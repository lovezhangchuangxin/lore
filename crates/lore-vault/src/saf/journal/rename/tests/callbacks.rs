use super::*;

#[test]
fn file_callback_pins_raw_uri_but_the_migrated_draft_uses_editor_identity() {
    let (data, _) = fixture();
    let mut old = entry(&data, "a.md");
    old.identity = key("false:content://provider/document/old");
    old.write("已确认的原稿").unwrap();
    let mut before = unchanged();
    before.identity = key("content://provider/document/old");
    before
        .identities
        .insert(String::new(), old.identity.clone());
    let mut plan = prepare(&data, URI, "a.md", "b.md", false, before).unwrap();
    let callback = key("content://provider/document/new");
    let editor = key("false:content://provider/document/new");
    plan.confirm(&data, callback.clone()).unwrap();
    let mut after = moved_as(&editor);
    assert!(restart(&data).review(&data, &after).is_err());
    after.identity = callback.clone();
    plan.begin_publication(&data, &after).unwrap();
    let mut marker_changed = moved_as(&key("true:content://provider/document/new"));
    marker_changed.identity = callback.clone();
    assert!(restart(&data).review(&data, &marker_changed).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "已确认的原稿");
    assert!(restart(&data).review(&data, &after).unwrap());
    assert!(old.read().unwrap().is_none());
    let mut new = entry(&data, "b.md");
    new.identity = callback;
    assert!(new.read().unwrap().is_none());
    new.identity = editor;
    assert_eq!(new.read().unwrap().unwrap().log.content, "已确认的原稿");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn callback_requires_the_returned_object_and_a_stable_parent() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("重要草稿").unwrap();
    let mut plan = rename(&data).unwrap();
    let first = only_row(&data).id;
    plan.confirm(&data, key("new uri")).unwrap();
    assert!(selected(&data, &first).is_err());
    assert!(restart(&data).review(&data, &unchanged()).is_err());
    assert!(restart(&data).review(&data, &moved()).is_err());
    let mut other_parent = moved();
    other_parent.set_identity(key("new uri"));
    other_parent.parent_identity = key("other");
    assert!(plan.review(&data, &other_parent).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "重要草稿");
    assert!(guard(&data, URI, "a.md").is_err());
    let mut changed = moved();
    changed.set_identity(key("new uri"));
    assert!(restart(&data).review(&data, &changed).unwrap());
    assert!(old.read().unwrap().is_none());
    let absent = || observation(None, None, &[]);
    let mut create = prepare(&data, URI, "", "c.md", false, absent()).unwrap();
    create.confirm(&data, key("changed")).unwrap();
    assert!(restart(&data).review(&data, &absent()).is_err());
    let mut present = observation(None, Some(create.snapshot.clone()), &["c.md"]);
    assert!(restart(&data).review(&data, &present).is_err());
    present.set_identity(key("changed"));
    assert!(restart(&data).review(&data, &present).unwrap());
    assert!(pending(&data).unwrap().is_empty());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn callback_damage_or_swapping_across_operations_requires_preserving_evidence() {
    let (data, _) = fixture();
    let mut first = rename(&data).unwrap();
    first.confirm(&data, key("uri")).unwrap();
    let path = replica(&data, "confirmed");
    let swapped = fs::read(&path).unwrap();
    first.review(&data, &moved()).unwrap();
    let mut plan = rename(&data).unwrap();
    plan.confirm(&data, key("uri")).unwrap();
    for bad in [b"damaged".to_vec(), swapped] {
        fs::write(&path, &bad).unwrap();
        assert!(plan.review(&data, &moved()).is_err());
        assert!(guard(&data, URI, "邻居.md").is_err());
        let row = only_row(&data);
        assert_eq!(row.kind, "damaged");
        assert!(selected(&data, &row.id).is_err());
        let id = row
            .raw_ids
            .iter()
            .find(|key| key.contains(".confirmed/"))
            .unwrap();
        let mut raw = vec![];
        center::export_raw(&data, id, &mut raw).unwrap();
        assert_eq!(bad, raw);
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn a_lost_callback_and_changed_provider_ids_require_archiving_all_originals_first() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let prior = old.write("保留旧稿").unwrap();
    old.persist(
        "pending.lore",
        "待写稿",
        Some(b"original".to_vec()),
        Some(prior),
    )
    .unwrap();
    let originals = ACTIVE.map(|name| {
        let record = old.load(name).unwrap().unwrap();
        let archive = old.dir.join(format!("interrupted-{}.lore", record.digest));
        (record.path.clone(), archive, fs::read(record.path).unwrap())
    });
    rename(&data).unwrap();
    let target = moved_as(&key("new provider id"));
    let collision = &originals[1].1;
    fs::write(collision, "必须保留的未知原件").unwrap();
    let error = restart(&data).review(&data, &target).unwrap_err();
    assert_eq!(error.code, "operation-uncertain");
    assert!(error.message.contains("归档旧稿"));
    assert!(guard(&data, URI, "b.md").is_err());
    assert_eq!(fs::read_to_string(collision).unwrap(), "必须保留的未知原件");
    for (active, _, bytes) in &originals {
        assert_eq!(&fs::read(active).unwrap(), bytes);
    }
    fs::remove_file(collision).unwrap();
    assert!(restart(&data).review(&data, &target).unwrap());
    assert!(pending(&data).unwrap().is_empty());
    for (active, archive, bytes) in originals {
        assert!(!active.exists());
        assert_eq!(fs::read(archive).unwrap(), bytes);
    }
    let mut new = entry(&data, "b.md");
    new.identity = target.identity;
    assert_eq!(new.read().unwrap().unwrap().log.content, "待写稿");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn partial_publication_without_callback_pins_the_first_verified_target() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let new = entry(&data, "b.md");
    old.write("活跃草稿").unwrap();
    old.persist("pending.lore", "检查点", Some(vec![255]), None)
        .unwrap();
    let mut plan = rename(&data).unwrap();
    let mut observed = moved();
    observed.set_identity(key("provider changed the URI on rename"));
    let previous = only_row(&data).id;
    plan.begin_publication(&data, &observed).unwrap();
    assert!(selected(&data, &previous).is_err());
    assert!(!replica(&data, "confirmed").exists());
    fs::create_dir_all(&new.dir).unwrap();
    old.load("draft.lore")
        .unwrap()
        .unwrap()
        .rebind(&observed.identity)
        .unwrap()
        .migrate("b.md", &new.dir.join("draft.lore"))
        .unwrap();
    let before = only_row(&data).id;
    let mut replacement = moved();
    replacement.set_identity(key("same bytes but different target"));
    assert!(restart(&data).review(&data, &replacement).is_err());
    assert_eq!(before, only_row(&data).id);
    assert_eq!(old.read().unwrap().unwrap().log.content, "活跃草稿");
    assert!(old.dir.join("pending.lore").exists());
    assert!(!new.dir.join("pending.lore").exists());
    assert!(restart(&data).review(&data, &observed).unwrap());
    assert!(old.read().unwrap().is_none());
    assert_eq!(
        new.load("pending.lore")
            .unwrap()
            .unwrap()
            .bytes(Version::Before)
            .unwrap(),
        [255]
    );
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn marker_retains_callback_identity_until_the_last_cleanup_step() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("留在目标").unwrap();
    let mut plan = rename(&data).unwrap();
    let mut observed = moved();
    observed.set_identity(key("new document"));
    plan.confirm(&data, observed.identity.clone()).unwrap();
    assert!(plan.begin_publication(&data, &moved()).is_err());
    assert!(!replica(&data, "publishing").exists());
    plan.begin_publication(&data, &observed).unwrap();
    plan.publish(&data).unwrap();
    for suffix in ["confirmed", "json", "mirror"] {
        fs::remove_file(replica(&data, suffix)).unwrap();
        let row = only_row(&data);
        let mut restored = selected(&data, &row.id).unwrap();
        assert!(restored.review(&data, &moved()).is_err());
        assert_eq!(only_row(&data).id, row.id);
        assert!(guard(&data, URI, "b.md").is_err());
    }
    let mut last = selected(&data, &only_row(&data).id).unwrap();
    assert!(last.review(&data, &observed).unwrap());
    assert!(pending(&data).unwrap().is_empty());
    let mut target = entry(&data, "b.md");
    assert!(target.read().unwrap().is_none());
    target.identity = observed.identity;
    assert_eq!(target.read().unwrap().unwrap().log.content, "留在目标");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn marker_cannot_override_a_corrupt_or_disagreeing_callback_even_if_primary_is_bad() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("保留原件").unwrap();
    let mut plan = rename(&data).unwrap();
    let identity = moved().identity;
    plan.confirm(&data, identity.clone()).unwrap();
    plan.begin_publication(&data, &moved_as(&identity)).unwrap();
    let main = replica(&data, "json");
    let callback = replica(&data, "confirmed");
    let signed = fs::read(&callback).unwrap();
    let digest = sha256_hex(&fs::read(&main).unwrap());
    let swapped = key("another target");
    let proof = key(&format!("{digest}{swapped}"));
    let conflicting = format!(r#"{{"identity":"{swapped}","sha256":"{proof}"}}"#);
    fs::write(&main, "损坏的主计划").unwrap();
    for bytes in [b"corrupt".as_slice(), conflicting.as_bytes()] {
        fs::write(&callback, bytes).unwrap();
        let row = only_row(&data);
        assert_eq!(row.kind, "damaged");
        assert!(selected(&data, &row.id).is_err());
        assert!(guard(&data, URI, "邻居.md").is_err());
        assert_eq!(fs::read(&callback).unwrap(), bytes);
        assert_eq!(old.read().unwrap().unwrap().log.content, "保留原件");
    }
    fs::write(&callback, signed).unwrap();
    fs::remove_file(replica(&data, "mirror")).unwrap();
    let mut restored = selected(&data, &only_row(&data).id).unwrap();
    assert!(restored.damaged);
    assert!(restored.review(&data, &moved()).unwrap());
    let kept = main.with_file_name(format!("damaged-plan-{}.bin", key("损坏的主计划")));
    assert_eq!(fs::read_to_string(kept).unwrap(), "损坏的主计划");
    fs::remove_dir_all(data).unwrap();
}
