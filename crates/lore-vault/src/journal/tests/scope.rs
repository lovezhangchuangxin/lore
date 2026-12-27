use super::*;

#[test]
fn review_respects_open_paths_on_both_sides_before_undoing_a_visible_move() {
    let f = Fixture::new(BOOK);
    f.run("before-marker-0", false, false);
    let token = f.token();
    for path in ["旧书/设定/草图.md", "新书/正文/章节.md"] {
        let error = reconcile_rename(&f.data, &f.root, &f.id, &token, &[path.into()]).unwrap_err();
        assert_eq!(error.code(), "already-exists");
        assert!(f.root.join("新书/正文/章节.md").is_file());
        assert_eq!(f.token(), token);
    }
    let result =
        reconcile_rename(&f.data, &f.root, &f.id, &token, &["旧书库/资料.md".into()]).unwrap();
    assert_eq!(result.rel_path, "旧书");
    f.assert_terminal(false);
}

#[test]
fn a_plan_from_another_vault_cannot_block_only_the_recorded_names_or_move_anything() {
    let first = Fixture::new(DOCUMENT);
    let second = Fixture::new(DOCUMENT);
    let expected = second.writer().review("无关.md", &[]).unwrap();
    first.run("after-move-1", false, false);
    let token = first.token();
    fs::create_dir_all(second.slot()).unwrap();
    let copy = second.slot().join("plan.json");
    let original = fs::read(first.slot().join("plan.json")).unwrap();
    fs::write(&copy, &original).unwrap();
    let pending = pending_rename(&second.data, &second.root, &second.id)
        .unwrap()
        .unwrap();
    assert!(pending.from.is_none() && pending.to.is_none() && pending.token.is_none());
    assert!(second.resolve(&token).is_err());
    let err = second
        .writer()
        .apply(VaultMutation::Delete {
            expected,
            rel_path: "无关.md".into(),
        })
        .unwrap_err();
    assert_eq!(err.code(), "conflict");
    assert_eq!(fs::read(&copy).unwrap(), original);
    first.settle(false);
    fs::remove_file(&copy).unwrap();
    second.assert_terminal(false);
}

#[test]
fn aliases_and_ancestors_of_either_side_cannot_evade_a_pending_plan() {
    let f = Fixture::new(Case {
        source: "章节/Café.md",
        destination: "章节/Résumé.md",
        docs: &["章节/Café.md"],
        ..DOCUMENT
    });
    let expected = f.writer().review(f.case.source, &[]).unwrap();
    f.run("after-move-1", false, false);
    for path in [
        "章节",
        "章节/CAFE\u{301}.md",
        "章节/re\u{301}sume\u{301}.MD",
    ] {
        let error = f
            .writer()
            .apply(VaultMutation::Delete {
                rel_path: path.into(),
                expected: expected.clone(),
            })
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
        assert!(error.to_string().contains("改名"), "{error}");
        let error =
            reconcile_rename(&f.data, &f.root, &f.id, &f.token(), &[path.into()]).unwrap_err();
        assert_eq!(error.code(), "already-exists");
    }
    f.settle(false);
}

#[test]
fn partial_plan_does_not_authorize_a_first_move_or_cleanup() {
    let f = Fixture::new(DOCUMENT);
    let expected = f.writer().review("无关.md", &[]).unwrap();
    f.run("staging-created-0", false, false);
    let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
    assert!(pending.token.is_none() && pending.from.is_none());
    let partial = f.slot().join("preparing.json");
    assert!(f.resolve("").is_err());
    assert!(
        f.writer()
            .apply(VaultMutation::Delete {
                rel_path: "无关.md".into(),
                expected: expected.clone()
            })
            .is_err()
    );
    assert!(fs::read(&partial).unwrap().is_empty());
    assert_eq!(
        fs::read(f.root.join(DOCUMENT.source)).unwrap(),
        CONTENT.as_bytes()
    );
    let records = read_recovery(&f.data, &f.root, &f.id, DOCUMENT.source).unwrap();
    assert_eq!(records.records[0].info.log.content, DRAFT);
    assert!(!records.records[0].verified);
    assert!(!f.root.join(DOCUMENT.destination).exists());
}

#[test]
fn an_interrupted_draft_is_visible_and_exportable_but_cannot_be_claimed_or_overwritten() {
    use crate::{DraftState, clear_recovery, inspect_draft, list_drafts};

    for case in [DOCUMENT, CHAPTER] {
        let f = Fixture::new(case);
        let version = lore_core::read_text_file(&f.root.join(case.source))
            .unwrap()
            .version();
        f.run("after-move-1", false, false);
        let reviewed = f.token();
        let drafts = list_drafts(&f.data, &f.root, &f.id).unwrap();
        assert_eq!(drafts.entries.len(), 1);
        let entry = &drafts.entries[0];
        assert_eq!(entry.rel_path, case.destination);
        assert_eq!(entry.state, DraftState::Unverified);
        let preview = inspect_draft(&f.data, &f.root, &f.id, &entry.id).unwrap();
        assert_eq!(preview.content.as_deref(), Some(DRAFT));
        let records = read_recovery(&f.data, &f.root, &f.id, case.destination).unwrap();
        assert!(!records.records[0].verified && !records.warnings.is_empty());
        let token = &records.records[0].token;
        assert!(clear_recovery(&f.data, &f.root, &f.id, case.destination, token).is_err());

        for rel in [case.source, case.destination] {
            for mode in [
                SaveMode::Checked(version.clone()),
                SaveMode::Overwrite(version.clone()),
            ] {
                assert_eq!(
                    f.writer()
                        .save_content(rel, "禁止覆盖", mode)
                        .unwrap_err()
                        .code(),
                    "conflict"
                );
            }
            assert!(write_recovery(&f.data, &f.root, &f.id, rel, "禁止抢占", &version).is_err());
        }
        let receipt = f
            .writer()
            .apply(VaultMutation::SaveDraftAs {
                id: entry.id.clone(),
                title: "独立副本".into(),
            })
            .unwrap();
        assert_eq!(receipt.rel_path, "独立副本.md");
        assert_eq!(
            fs::read_to_string(f.root.join(&receipt.rel_path)).unwrap(),
            DRAFT
        );
        assert_eq!(f.token(), reviewed);
        f.settle(false);
        assert!(inspect_draft(&f.data, &f.root, &f.id, &entry.id).is_err());
        assert_eq!(
            fs::read_to_string(f.root.join(&receipt.rel_path)).unwrap(),
            DRAFT
        );
    }
}

#[test]
fn a_registration_outage_does_not_bypass_a_previously_published_plan() {
    let f = Fixture::new(DOCUMENT);
    let version = lore_core::read_text_file(&f.root.join(DOCUMENT.source))
        .unwrap()
        .version();
    f.run("after-move-1", false, false);
    let token = f.token();
    let config = f.data.join(crate::CONFIG_FILE);
    let unavailable = f.dir.join("offline.json");
    fs::rename(&config, &unavailable).unwrap();
    for id in [&f.id[..], "local-unknown"] {
        let error = VaultWriter::new(&f.data, &f.root, id, &[])
            .save_content(DOCUMENT.source, "覆盖", SaveMode::Checked(version.clone()))
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
    }
    assert!(!config.exists());
    fs::rename(unavailable, config).unwrap();
    assert_eq!(f.token(), token);
    f.settle(false);
}

#[test]
fn a_replaced_book_marker_prevents_reconciling_partial_chapter_and_volume_moves() {
    for case in [CHAPTER, VOLUME] {
        let f = Fixture::new(case);
        f.run("after-move-1", false, false);
        let token = f.token();
        let plan = f.slot().join("plan.json");
        let bytes = fs::read(&plan).unwrap();
        let marker = f.root.join("旧书/.lore/book.json");
        let backup = f.dir.join("备份.json");
        fs::rename(&marker, &backup).unwrap();
        for content in [MARKER.replace("旧书", "其他书"), "{broken".into()] {
            fs::write(&marker, &content).unwrap();
            assert!(f.pending().token.is_none());
            assert!(f.resolve(&token).is_err());
            assert_eq!(fs::read(&plan).unwrap(), bytes);
            assert_eq!(fs::read(&marker).unwrap(), content.as_bytes());
            fs::remove_file(&marker).unwrap();
        }
        assert!(f.pending().token.is_none());
        assert!(f.resolve(&token).is_err());
        fs::rename(&backup, &marker).unwrap();
        f.settle(false);
    }
}

#[test]
fn nested_roots_cannot_bypass_an_interrupted_parent_rename() {
    let case = Case {
        source: "资料/甲.md",
        destination: "资料/乙.md",
        docs: &["资料/甲.md"],
        ..DOCUMENT
    };
    let f = Fixture::new(case);
    f.run("after-move-1", false, false);
    let token = f.token();
    let child = f.root.join("资料");
    let file = child.join("甲.md");
    let version = lore_core::read_text_file(&file).unwrap().version();
    let config = f.data.join(crate::CONFIG_FILE);
    let bytes = fs::read(&config).unwrap();
    let plan = f.slot().join("plan.json");
    let intent = fs::read(&plan).unwrap();
    let refuse = || {
        assert!(register_vault(&f.data, &child).is_err());
        for id in ["local-fallback", "vault-previous-child"] {
            let writer = VaultWriter::new(&f.data, &child, id, &[]);
            for mode in [
                SaveMode::Checked(version.clone()),
                SaveMode::Overwrite(version.clone()),
            ] {
                assert!(writer.save_content("甲.md", "绕过", mode).is_err());
            }
            assert!(
                writer
                    .apply(VaultMutation::CreateDocument {
                        parent_rel_path: None,
                        title: "乙".into()
                    })
                    .is_err()
            );
            assert!(write_recovery(&f.data, &child, id, "甲.md", "绕过", &version).is_err());
        }
        assert_eq!(lore_core::read_text_file(&file).unwrap().version(), version);
        assert_eq!(fs::read(&plan).unwrap(), intent);
        assert!(!f.root.join(case.destination).exists());
    };
    refuse();
    assert_eq!(fs::read(&config).unwrap(), bytes);
    // Earlier versions accepted both roots. The original plan must remain
    // recoverable, even while both registrations are still in the registry.
    let mut old: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    old["vaults"].as_array_mut().unwrap().push(
        serde_json::json!({"id":"vault-previous-child","path":child.canonicalize().unwrap()}),
    );
    let old_config = serde_json::to_vec(&old).unwrap();
    fs::write(&config, &old_config).unwrap();
    refuse();
    assert_eq!(f.token(), token);
    assert_eq!(fs::read(&config).unwrap(), old_config);
    // A valid ID with a mismatched root is not evidence of ownership either.
    old["vaults"][0]["path"] = serde_json::json!(f.dir.join("other"));
    fs::write(&config, serde_json::to_vec(&old).unwrap()).unwrap();
    assert!(
        VaultWriter::new(&f.data, &child, "vault-previous-child", &[])
            .save_content("甲.md", "绕过", SaveMode::Checked(version.clone()))
            .is_err()
    );
    assert_eq!(lore_core::read_text_file(&file).unwrap().version(), version);
    fs::write(&config, old_config).unwrap();
    f.resolve(&token).unwrap();
    fs::write(&config, bytes).unwrap();
    f.assert_terminal(false);
}
