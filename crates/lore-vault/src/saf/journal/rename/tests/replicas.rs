use super::*;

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
    prepare(&data, URI, "", "新", true, observation(None, None, &[])).unwrap();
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
    future["version"] = 3.into();
    let (other, _) = fixture();
    let mut different = unchanged();
    different.set_identity(key("changed"));
    prepare(&other, URI, "a.md", "b.md", false, different).unwrap();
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
    prepare(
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
fn changed_registry_and_legacy_intent_block_recovery_without_dropping_any_copy() {
    let (data, _) = fixture();
    let old = entry(&data, "a.md");
    old.write("未决旧稿").unwrap();
    let mut plan = rename(&data).unwrap();
    let config = data.join("config.json");
    let bytes = fs::read_to_string(&config).unwrap();
    let primary = replica(&data, "json");
    let raw = fs::read_to_string(&primary).unwrap();
    fs::write(
        &config,
        bytes.replace(&old.registration.vault_id, "vault-other"),
    )
    .unwrap();
    assert!(plan.confirm(&data, key("uri")).is_err());
    assert!(restart(&data).review(&data, &moved()).is_err());
    assert_eq!(fs::read_to_string(&primary).unwrap(), raw);
    fs::write(&config, bytes).unwrap();
    let legacy = raw.replacen(r#""version":2"#, r#""version":1"#, 1);
    assert_ne!(legacy, raw);
    fs::write(&primary, &legacy).unwrap();
    assert!(load(&data, URI).is_err());
    let row = only_row(&data);
    assert_eq!(row.kind, "damaged");
    assert!(selected(&data, &row.id).is_err());
    assert_eq!(fs::read_to_string(&primary).unwrap(), legacy);
    assert_eq!(old.read().unwrap().unwrap().log.content, "未决旧稿");
    fs::write(&primary, raw).unwrap();
    assert!(restart(&data).review(&data, &moved()).unwrap());
    fs::remove_dir_all(data).unwrap();
}
