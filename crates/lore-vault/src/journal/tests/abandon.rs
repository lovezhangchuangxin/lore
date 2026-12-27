use super::*;

fn files_under(root: &Path) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
    fn walk(base: &Path, current: &Path, out: &mut std::collections::BTreeMap<PathBuf, Vec<u8>>) {
        let Ok(entries) = fs::read_dir(current) else {
            return;
        };
        for entry in entries {
            let entry = entry.unwrap();
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                walk(base, &path, out);
            } else if meta.is_file() {
                out.insert(
                    path.strip_prefix(base).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[test]
fn abandoning_an_unreconcilable_plan_archives_evidence_and_unblocks_paths() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let destination = f.root.join(DOCUMENT.destination);
    fs::write(&destination, "外部同步盘原件").unwrap();
    let plan_path = f.slot().join("plan.json");
    let plan_bytes = fs::read(&plan_path).unwrap();
    let root_before = files_under(&f.root);
    let drafts_before = files_under(&f.data.join("recovery"));
    let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
    assert!(pending.token.is_none());
    assert_eq!(pending.from.as_deref(), Some(DOCUMENT.source));
    assert_eq!(pending.to.as_deref(), Some(DOCUMENT.destination));
    let offer = pending.abandon.expect("attributed plan must offer abandon");
    assert!(!offer.token.is_empty());
    assert!(offer.message.contains("改名计划"));

    let rejected = abandon_rename(&f.data, &f.root, &f.id, "stale").unwrap_err();
    assert_eq!(rejected.code(), "conflict");
    assert_eq!(fs::read(&plan_path).unwrap(), plan_bytes);
    assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_some());

    let receipt = abandon_rename(&f.data, &f.root, &f.id, &offer.token).unwrap();
    assert_eq!(receipt.warning, None);
    assert_eq!(receipt.record.source, "plan.json");
    assert_eq!(receipt.record.from.as_deref(), Some(DOCUMENT.source));
    assert_eq!(receipt.record.to.as_deref(), Some(DOCUMENT.destination));
    assert_eq!(receipt.record.evidence_bytes, plan_bytes.len() as u64);
    assert_eq!(receipt.record.evidence_sha256, sha256_hex(&plan_bytes));
    assert_eq!(receipt.record.id.len(), 32);
    let evidence = f
        .data
        .join("rename-abandoned")
        .join(&f.id)
        .join(format!("{}.bin", receipt.record.id));
    let receipt_file = evidence.with_extension("json");
    assert_eq!(fs::read(&evidence).unwrap(), plan_bytes);
    let stored: serde_json::Value =
        serde_json::from_slice(&fs::read(&receipt_file).unwrap()).unwrap();
    assert_eq!(stored["id"], receipt.record.id.as_str());
    assert!(!plan_path.exists());
    assert!(!f.slot().exists());
    assert_eq!(files_under(&f.root), root_before);
    assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
    assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_none());

    let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
    assert!(catalog.warnings.is_empty());
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].id, receipt.record.id);
    assert_eq!(catalog.entries[0].evidence_sha256, sha256_hex(&plan_bytes));
    assert!(abandon_rename(&f.data, &f.root, &f.id, &offer.token).is_err());

    // Replaced source/destination names now behave as ordinary files.
    assert_eq!(fs::read(&destination).unwrap(), "外部同步盘原件".as_bytes());
    let completed = f
        .writer()
        .apply(VaultMutation::CreateDocument {
            parent_rel_path: None,
            title: "放弃后新建".into(),
        })
        .unwrap();
    assert_eq!(completed.rel_path, "放弃后新建.md");
    assert_eq!(files_under(&f.root).len(), root_before.len() + 1);
    assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
}

#[test]
fn owned_damaged_preparations_can_be_archived_byte_for_byte() {
    for (name, bytes) in [
        ("preparing.json", Vec::new()),
        (
            "preparing.json",
            b"{\"format\":\"lore.local.rename\",\"version\":1,\"sha256\"".to_vec(),
        ),
        (
            "plan.json",
            b"{\"format\":\"lore.local.rename\",\"version\":99}".to_vec(),
        ),
        (
            "retiring.json",
            b"{\"format\":\"lore.local.rename\",\"version\":1,\"sha256\":\"abc\"}".to_vec(),
        ),
    ] {
        let f = Fixture::new(DOCUMENT);
        let path = f.slot().join(name);
        fs::create_dir_all(f.slot()).unwrap();
        fs::write(&path, &bytes).unwrap();
        let root_before = files_under(&f.root);
        let drafts_before = files_under(&f.data.join("recovery"));
        let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
        assert!(pending.token.is_none() && pending.from.is_none());
        let offer = pending
            .abandon
            .expect("owned damaged artifact must offer abandon");
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "仍被隔离".into(),
                })
                .is_err()
        );
        let receipt = abandon_rename(&f.data, &f.root, &f.id, &offer.token).unwrap();
        assert_eq!(receipt.record.source, name);
        assert_eq!(receipt.record.evidence_bytes, bytes.len() as u64);
        assert_eq!(receipt.record.evidence_sha256, sha256_hex(&bytes));
        assert_eq!(receipt.record.from, None);
        assert_eq!(receipt.record.to, None);
        let evidence = f
            .data
            .join("rename-abandoned")
            .join(&f.id)
            .join(format!("{}.bin", receipt.record.id));
        assert_eq!(fs::read(&evidence).unwrap(), bytes);
        assert!(!path.exists());
        assert!(!f.slot().exists());
        assert_eq!(files_under(&f.root), root_before);
        assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
        assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_none());
        let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
        assert!(catalog.warnings.is_empty());
        assert_eq!(catalog.entries.len(), 1);
        assert_eq!(catalog.entries[0].source, name);
        assert_eq!(catalog.entries[0].evidence_sha256, sha256_hex(&bytes));
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "恢复后新建".into(),
                })
                .is_ok()
        );
    }
}

#[test]
fn foreign_unknown_and_ambiguous_slot_content_is_preserved_without_abandon() {
    for kind in [
        "foreign-root",
        "foreign-vault",
        "unknown-name",
        "multiple",
        "directory",
    ] {
        let f = Fixture::new(DOCUMENT);
        let slot = f.slot();
        fs::create_dir_all(&slot).unwrap();
        let mut preserved = Vec::new();
        let foreign_root = f.dir.join("另一书库");
        let plan = match kind {
            "foreign-root" => serde_json::json!({
                "format": "lore.local.rename", "version": 1, "sha256": "x",
                "plan": { "root": foreign_root, "vault_id": f.id }
            }),
            "foreign-vault" => serde_json::json!({
                "format": "lore.local.rename", "version": 1, "sha256": "x",
                "plan": { "root": f.root, "vault_id": "vault-other" }
            }),
            _ => serde_json::json!({"format": "lore.local.rename", "version": 99}),
        };
        let bytes = serde_json::to_vec(&plan).unwrap();
        match kind {
            "unknown-name" => {
                let path = slot.join("unknown.json");
                fs::write(&path, &bytes).unwrap();
                preserved.push((path, bytes));
            }
            "multiple" => {
                let first = slot.join("plan.json");
                let second = slot.join("preparing.json");
                fs::write(&first, &bytes).unwrap();
                fs::write(&second, b"{}").unwrap();
                preserved.push((first, bytes));
                preserved.push((second, b"{}".to_vec()));
            }
            "directory" => {
                let path = slot.join("plan.json");
                fs::create_dir(&path).unwrap();
            }
            _ => {
                let path = slot.join("plan.json");
                fs::write(&path, &bytes).unwrap();
                preserved.push((path, bytes));
            }
        }
        let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
        assert!(pending.token.is_none(), "{kind}");
        assert!(pending.abandon.is_none(), "{kind}");
        let error = abandon_rename(&f.data, &f.root, &f.id, "stale").unwrap_err();
        assert_eq!(error.code(), "conflict", "{kind}");
        for (path, bytes) in preserved {
            assert_eq!(fs::read(&path).unwrap(), bytes, "{kind}");
        }
        let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
        assert!(
            catalog.entries.is_empty() && catalog.warnings.is_empty(),
            "{kind}"
        );
        assert!(!f.data.join("rename-abandoned").exists(), "{kind}");
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "仍被隔离".into(),
                })
                .is_err()
        );
    }
}

#[test]
fn valid_reconcilable_plan_refuses_abandon_and_evidence_tamper_is_warned() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let pending = f.pending();
    assert!(pending.abandon.is_none());
    let token = pending.token.unwrap();
    let plan_path = f.slot().join("plan.json");
    let plan = fs::read(&plan_path).unwrap();
    let error = abandon_rename(&f.data, &f.root, &f.id, &token).unwrap_err();
    assert_eq!(error.code(), "conflict");
    assert!(error.to_string().contains("核对"));
    assert_eq!(fs::read(&plan_path).unwrap(), plan);
    assert_eq!(f.token(), token);
    f.settle(false);

    // A damaged owned preparation can be archived, but a changed evidence copy
    // is warned about instead of being listed or removed.
    let g = Fixture::new(DOCUMENT);
    fs::create_dir_all(g.slot()).unwrap();
    let bytes = b"torn preparation";
    fs::write(g.slot().join("preparing.json"), bytes).unwrap();
    let offer = pending_rename(&g.data, &g.root, &g.id)
        .unwrap()
        .unwrap()
        .abandon
        .unwrap();
    let receipt = abandon_rename(&g.data, &g.root, &g.id, &offer.token).unwrap();
    let root = g.data.join("rename-abandoned").join(&g.id);
    let evidence = root.join(format!("{}.bin", receipt.record.id));
    fs::write(&evidence, b"changed").unwrap();
    fs::write(root.join("extra.unknown"), b"keep").unwrap();
    let catalog = list_rename_abandons(&g.data, &g.root, &g.id).unwrap();
    assert!(catalog.entries.is_empty());
    assert!(
        catalog
            .warnings
            .iter()
            .any(|warning| warning.contains("变化"))
    );
    assert!(
        catalog
            .warnings
            .iter()
            .any(|warning| warning.contains("extra.unknown"))
    );
    assert_eq!(fs::read(&evidence).unwrap(), b"changed");
    assert_eq!(fs::read(root.join("extra.unknown")).unwrap(), b"keep");
}
