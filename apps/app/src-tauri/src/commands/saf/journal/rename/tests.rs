use super::super::{Journal, center::Version, tests::fixture};
use super::*;
use lore_vault::FileKind;
use std::path::PathBuf;

const URI: &str = "content://provider/tree/fixture";
fn entry(data: &Path, rel: &str) -> Journal {
    Journal::new(data, URI, rel, FileKind::Document).unwrap()
}
fn snapshot() -> Snapshot {
    Snapshot::from([
        ("".into(), "dir".into()),
        ("子".into(), "dir".into()),
        ("子/a.md".into(), key("original")),
        ("附件".into(), key("bytes")),
    ])
}
fn file() -> Snapshot {
    Snapshot::from([("".into(), key("original"))])
}
fn observation(old: Option<Snapshot>, new: Option<Snapshot>, names: &[&str]) -> Observed {
    Observed {
        identity: key(if old.is_none() && new.is_none() {
            "parent"
        } else {
            "uri"
        }),
        parent_identity: key("parent"),
        old,
        new,
        names: names.iter().map(|s| s.to_string()).collect(),
    }
}
fn rename(data: &Path) -> Result<Plan, CommandError> {
    Plan::prepare(
        data,
        URI,
        "a.md",
        "b.md",
        false,
        observation(Some(file()), None, &["a.md", "邻居.md"]),
    )
}
fn moved() -> Observed {
    observation(None, Some(file()), &["b.md", "邻居.md"])
}
fn unchanged() -> Observed {
    observation(Some(file()), None, &["a.md", "邻居.md"])
}
fn restart(data: &Path) -> Plan {
    load(data, URI).unwrap().unwrap()
}
fn only_row(data: &Path) -> Pending {
    let mut rows = pending(data).unwrap();
    assert_eq!(rows.len(), 1);
    rows.pop().unwrap()
}
fn replica(data: &Path, suffix: &str) -> PathBuf {
    raw_path(data, &format!("{}.{suffix}", key(URI))).unwrap()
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
    Plan::prepare(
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
        Plan::prepare(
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
fn unplanned_versions_after_interruption_block_publication_on_either_side() {
    for path in ["甲/子/a.md", "乙/子/a.md"] {
        let (data, _) = fixture();
        Plan::prepare(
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
    plan.begin_publication(&data, &moved().identity).unwrap();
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
    plan.begin_publication(&data, &moved().identity).unwrap();
    let mut bytes = fs::read(&target).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&target, &bytes).unwrap();
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "important");
    assert_eq!(fs::read(target).unwrap(), bytes);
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
    changed.identity = key("different uri");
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
        Plan::prepare(&data, URI, "", name, dir, before()).unwrap();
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
        actual.identity = key("uri");
        actual.new = Some(file());
        assert!(plan.review(&data, &actual).is_err());
        actual.new = Some(plan.snapshot.clone());
        assert!(plan.review(&data, &actual).unwrap());
        assert!(selected(&data, &id).is_err());
        Plan::prepare(&data, URI, "", name, dir, before()).unwrap();
        assert!(!restart(&data).review(&data, &before()).unwrap());
        assert!(pending(&data).unwrap().is_empty());
        fs::remove_dir_all(data).unwrap();
    }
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
    other_parent.identity = key("new uri");
    other_parent.parent_identity = key("other");
    assert!(plan.review(&data, &other_parent).is_err());
    assert_eq!(old.read().unwrap().unwrap().log.content, "重要草稿");
    assert!(guard(&data, URI, "a.md").is_err());
    let mut changed = moved();
    changed.identity = key("new uri");
    assert!(restart(&data).review(&data, &changed).unwrap());
    assert!(old.read().unwrap().is_none());
    let absent = || observation(None, None, &[]);
    let mut create = Plan::prepare(&data, URI, "", "c.md", false, absent()).unwrap();
    create.confirm(&data, key("changed")).unwrap();
    assert!(restart(&data).review(&data, &absent()).is_err());
    let mut present = observation(None, Some(create.snapshot.clone()), &["c.md"]);
    assert!(restart(&data).review(&data, &present).is_err());
    present.identity = key("changed");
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
fn damaged_replica_needs_explicit_review_and_retains_original_bytes_after_success() {
    for suffix in ["json", "mirror"] {
        let (data, _) = fixture();
        let old = entry(&data, "a.md");
        old.write("本地稿").unwrap();
        let mut stale = rename(&data).unwrap();
        let old_id = only_row(&data).id;
        let file = replica(&data, suffix);
        fs::write(&file, "损坏").unwrap();
        assert!(selected(&data, &old_id).is_err());
        assert!(stale.review(&data, &moved()).is_err());
        let row = only_row(&data);
        assert_eq!(row.kind, "damaged");
        assert_eq!(row.raw_ids.len(), 2);
        let raw_id = row
            .raw_ids
            .iter()
            .find(|id| id.ends_with(&key("损坏")))
            .unwrap();
        let mut exported = Vec::new();
        center::export_raw(&data, raw_id, &mut exported).unwrap();
        assert_eq!(exported, "损坏".as_bytes());
        assert!(guard(&data, URI, "邻居.md").is_err());
        guard(&data, "content://provider/tree/other", "邻居.md").unwrap();
        let mut recovered = selected(&data, &row.id).unwrap();
        assert!(recovered.damaged);
        assert!(
            recovered
                .review(&data, &observation(None, None, &["邻居.md"]))
                .is_err()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "损坏");
        assert!(recovered.review(&data, &moved()).unwrap());
        assert!(load(&data, URI).unwrap().is_none());
        assert!(center::export_raw(&data, raw_id, std::io::sink()).is_err());
        assert_eq!(
            entry(&data, "b.md").read().unwrap().unwrap().log.content,
            "本地稿"
        );
        let retained = file.with_file_name(format!("damaged-plan-{}.bin", key("损坏")));
        assert_eq!(fs::read_to_string(retained).unwrap(), "损坏");
        fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn broken_plan_or_new_target_draft_does_not_unlock_a_tree_by_guessing() {
    let (data, _) = fixture();
    let target = entry(&data, "新/一.md");
    let actual = observation(None, None, &[]);
    Plan::prepare(&data, URI, "", "新", true, observation(None, None, &[])).unwrap();
    target.write("新稿").unwrap();
    assert!(restart(&data).review(&data, &actual).is_err());
    fs::write(replica(&data, "json"), "损坏").unwrap();
    assert!(
        selected(&data, &only_row(&data).id)
            .unwrap()
            .review(&data, &actual)
            .is_err()
    );
    fs::write(replica(&data, "mirror"), "也损坏").unwrap();
    assert!(selected(&data, &only_row(&data).id).is_err());
    assert!(guard(&data, URI, "其他.md").is_err());
    assert_eq!(target.read().unwrap().unwrap().log.content, "新稿");
    assert_eq!(fs::read_to_string(replica(&data, "json")).unwrap(), "损坏");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn rejects_old_future_foreign_and_conflicting_intents_without_rewriting() {
    let (data, _) = fixture();
    let current = rename(&data).unwrap();
    let path = replica(&data, "json");
    let mut future: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    future["version"] = 2.into();
    let (other, _) = fixture();
    let mut different = unchanged();
    different.identity = key("changed");
    Plan::prepare(&other, URI, "a.md", "b.md", false, different).unwrap();
    for bytes in [
        serde_json::to_vec(&(key("{}"), "{}")).unwrap(),
        serde_json::to_vec(&future).unwrap(),
        fs::read(replica(&other, "json")).unwrap(),
    ] {
        fs::write(&path, &bytes).unwrap();
        assert!(current.check_receipt(&data).is_err());
        assert!(guard(&data, URI, "邻居.md").is_err());
        let row = only_row(&data);
        assert_eq!(row.kind, "damaged");
        assert!(selected(&data, &row.id).is_err());
        assert!(rename(&data).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(other).unwrap();
}

#[test]
fn legacy_active_slots_reject_rename_but_never_obstruct_an_unrelated_file() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    fs::create_dir_all(&old.dir).unwrap();
    let legacy = old.dir.join("draft.json");
    fs::write(&legacy, "legacy").unwrap();
    assert!(rename(&data).is_err());
    assert!(pending(&data).unwrap().is_empty());
    Plan::prepare(
        &data,
        URI,
        "",
        "new.md",
        false,
        observation(None, None, &["a.md"]),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(legacy).unwrap(), "legacy");
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn damaged_plan_backup_conflict_or_marker_disagreement_keeps_all_evidence() {
    let (data, _) = fixture();
    rename(&data).unwrap();
    let primary = replica(&data, "json");
    fs::write(&primary, "bad").unwrap();
    let kept = primary.with_file_name(format!("damaged-plan-{}.bin", key("bad")));
    fs::write(&kept, "other").unwrap();
    let mut recovered = selected(&data, &only_row(&data).id).unwrap();
    assert!(recovered.review(&data, &unchanged()).is_err());
    assert_eq!(fs::read_to_string(&primary).unwrap(), "bad");
    assert_eq!(fs::read_to_string(&kept).unwrap(), "other");
    fs::write(replica(&data, "publishing"), "bad checksum").unwrap();
    assert!(selected(&data, &only_row(&data).id).is_err());
    assert!(guard(&data, URI, "邻居.md").is_err());
    for invalid in [
        "../other.json",
        "x.mirror",
        "./.publishing",
        "file",
        "a/../b",
    ] {
        assert!(raw_path(&data, invalid).is_err());
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn last_replica_during_cleanup_is_sufficient_to_complete_publication() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("待迁移").unwrap();
    let mut plan = rename(&data).unwrap();
    plan.begin_publication(&data, &moved().identity).unwrap();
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
fn invalid_parent_snapshots_and_duplicate_transfers_are_rejected() {
    let (data, _) = fixture();
    for name in ["/a.md", "../escape", "子/a.md", "a//b"] {
        let snapshot = Snapshot::from([("".into(), "dir".into()), (name.into(), key("file"))]);
        let bad = observation(Some(snapshot), None, &["旧"]);
        assert!(Plan::prepare(&data, URI, "旧", "新", false, bad).is_err());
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
fn partial_publication_without_callback_pins_the_first_verified_target() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    let new = entry(&data, "b.md");
    old.write("活跃草稿").unwrap();
    old.persist("pending.lore", "检查点", Some(vec![255]), None)
        .unwrap();
    let mut plan = rename(&data).unwrap();
    let mut observed = moved();
    observed.identity = key("provider changed the URI on rename");
    let previous = only_row(&data).id;
    plan.begin_publication(&data, &observed.identity).unwrap();
    assert!(selected(&data, &previous).is_err());
    assert!(!replica(&data, "confirmed").exists());
    fs::create_dir_all(&new.dir).unwrap();
    old.load("draft.lore")
        .unwrap()
        .unwrap()
        .migrate("b.md", &new.dir.join("draft.lore"))
        .unwrap();
    let before = only_row(&data).id;
    let mut replacement = moved();
    replacement.identity = key("same bytes but different target");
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
    observed.identity = key("new document");
    plan.confirm(&data, observed.identity.clone()).unwrap();
    assert!(plan.begin_publication(&data, &moved().identity).is_err());
    assert!(!replica(&data, "publishing").exists());
    plan.begin_publication(&data, &observed.identity).unwrap();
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
    assert_eq!(
        entry(&data, "b.md").read().unwrap().unwrap().log.content,
        "留在目标"
    );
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
    plan.begin_publication(&data, &identity).unwrap();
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

#[test]
fn publication_requires_its_own_verifiable_identity_and_the_same_intent() {
    let (data, _) = fixture();
    let mut plan = rename(&data).unwrap();
    let identity = key("checked target");
    plan.begin_publication(&data, &identity).unwrap();
    let marker = replica(&data, "publishing");
    let saved = fs::read_to_string(&marker).unwrap();
    let changed = saved.replacen(&identity, &key("replacement"), 1);
    assert_ne!(saved, changed);
    let (other, _) = fixture();
    let mut another = unchanged();
    another.identity = key("different source");
    let mut different = Plan::prepare(&other, URI, "a.md", "b.md", false, another).unwrap();
    different.begin_publication(&other, &identity).unwrap();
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

#[test]
fn rename_reserves_room_for_target_identity_before_writing_either_intent() {
    let (data, _) = fixture();
    let mut example = rename(&data).unwrap();
    example.begin_publication(&data, &moved().identity).unwrap();
    let size = fs::metadata(replica(&data, "publishing")).unwrap().len() as usize;
    assert!(example.review(&data, &moved()).unwrap());
    let prepare = |n| {
        let mut before = unchanged();
        // A new list member adds two quotes and a comma to the canonical bytes.
        before.names.insert("x".repeat(n));
        Plan::prepare(&data, URI, "a.md", "b.md", false, before)
    };
    let max = intent::LIMIT - size - 3;
    assert!(prepare(max + 1).is_err());
    assert!(pending(&data).unwrap().is_empty());
    let mut exact = prepare(max).unwrap();
    exact.begin_publication(&data, &moved().identity).unwrap();
    assert_eq!(
        fs::metadata(replica(&data, "publishing")).unwrap().len() as usize,
        intent::LIMIT
    );
    fs::remove_dir_all(data).unwrap();
}
