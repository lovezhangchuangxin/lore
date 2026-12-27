use super::*;

#[test]
fn concurrent_automatic_imports_skip_a_draft_a_live_alias_and_an_existing_file() {
    use std::{sync::Barrier, thread};
    let lib = Library::new();
    let rel = "Café.md";
    let version = lib.put(rel, "原稿");
    lib.draft(rel, "暂缓版", &version);
    fs::remove_file(lib.root.join(rel)).unwrap();
    let entry = lib.inventory().entries.pop().unwrap();
    let previous = fs::read(&entry.location).unwrap();
    lib.put("Café (3).md", "第3份");
    let source = lib.data.join("Café.txt");
    fs::write(&source, "新增\r\n正文").unwrap();
    let writer = VaultWriter::new(
        &lib.data,
        &lib.root,
        &lib.id,
        &["CAFE\u{301} (2).MD".into()],
    );
    let change = || ImportDocument {
        source_path: source.display().to_string(),
        parent_rel_path: None,
        name: None,
    };
    let meeting = Barrier::new(4);
    let mut names = thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    meeting.wait();
                    writer.apply(change()).unwrap().rel_path
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    names.sort_unstable();
    assert_eq!(
        names,
        ["Café (4).md", "Café (5).md", "Café (6).md", "Café (7).md"]
    );
    for name in names {
        assert_eq!(
            fs::read_to_string(lib.root.join(name)).unwrap(),
            "新增\n正文"
        );
    }
    assert_eq!(fs::read_to_string(source).unwrap(), "新增\r\n正文");
    assert!(!lib.root.join(rel).exists());
    assert!(!lib.root.join("Café (2).md").exists());
    assert_eq!(
        fs::read_to_string(lib.root.join("Café (3).md")).unwrap(),
        "第3份"
    );
    assert_eq!(fs::read(&entry.location).unwrap(), previous);
}

#[test]
fn a_stale_selection_cannot_preview_or_publish_a_different_valid_draft() {
    let lib = Library::new();
    let rel = "原稿.md";
    let version = lib.put(rel, "正文");
    let token = lib.draft(rel, "之前的内容", &version);
    let first = lib.inventory().entries.pop().unwrap();
    assert_eq!(
        lib.inspect(&first.id).unwrap().content.as_deref(),
        Some("之前的内容")
    );
    lib.draft(rel, "后来替换的记录", &version);
    let second = lib
        .inventory()
        .entries
        .into_iter()
        .find(|entry| entry.id != first.id)
        .unwrap();
    let replacement = fs::read(&second.location).unwrap();
    fs::rename(&second.location, &first.location).unwrap();
    assert!(lib.inspect(&first.id).is_err());
    assert!(lib.inspect(&second.id).is_err());
    assert!(
        lib.writer()
            .apply(SaveDraftAs {
                id: first.id,
                title: "抢救".into()
            })
            .is_err()
    );
    assert!(!lib.root.join("抢救.md").exists());
    assert!(clear_recovery(&lib.data, &lib.root, &lib.id, rel, &token).is_err());
    let current = lib.inventory().entries.pop().unwrap();
    let saved = lib
        .writer()
        .apply(SaveDraftAs {
            id: current.id,
            title: "抢救".into(),
        })
        .unwrap();
    assert_eq!(saved.rel_path, "抢救.md");
    assert_eq!(
        fs::read_to_string(lib.root.join(saved.rel_path)).unwrap(),
        "后来替换的记录"
    );
    assert_eq!(fs::read_to_string(lib.root.join(rel)).unwrap(), "正文");
    assert_eq!(fs::read(&first.location).unwrap(), replacement);
}

#[test]
fn automatic_import_never_silently_skips_a_malformed_or_legacy_record() {
    for slot in [
        "孤舟.md.json",
        ".孤舟.md/12345678901234567890123456789012.json",
    ] {
        let lib = Library::new();
        let record = lib.data.join("recovery").join(&lib.id).join(slot);
        fs::create_dir_all(record.parent().unwrap()).unwrap();
        let bytes = br#"{"version":999,"content":"future manuscript"}"#;
        fs::write(&record, bytes).unwrap();
        let source = lib.data.join("孤舟.txt");
        fs::write(&source, "独立的另一篇文稿\r\n").unwrap();
        let error = lib
            .writer()
            .apply(ImportDocument {
                source_path: source.display().to_string(),
                parent_rel_path: None,
                name: None,
            })
            .unwrap_err();
        assert_eq!(error.code(), "unsupported-format");
        assert!(error.to_string().contains(slot));
        assert_eq!(fs::read_dir(&lib.root).unwrap().count(), 0);
        let entry = lib.inventory().entries.pop().unwrap();
        assert_eq!(entry.state, DraftState::Unknown);
        assert!(lib.inspect(&entry.id).unwrap().content.is_none());
        assert!(
            lib.writer()
                .apply(SaveDraftAs {
                    id: entry.id,
                    title: "另一篇".into()
                })
                .is_err()
        );
        assert_eq!(fs::read_dir(&lib.root).unwrap().count(), 0);
        assert_eq!(fs::read_to_string(source).unwrap(), "独立的另一篇文稿\r\n");
        assert_eq!(fs::read(&record).unwrap(), bytes);
    }
}

#[test]
fn catalog_compares_each_baseline_and_never_exports_oversized_unknown_data() {
    let lib = Library::new();
    let rel = "记录.md";
    let first = lib.put(rel, "旧版");
    lib.draft(rel, "旧稿", &first);
    let current = lib.put(rel, "新版");
    lib.draft(rel, "新稿", &current);
    let slot = PathBuf::from(&lib.inventory().entries[0].location);
    let bad = slot.with_file_name("abcdef0123456789abcdef0123456789.json");
    fs::File::create_new(&bad)
        .unwrap()
        .set_len(100_000_000)
        .unwrap();
    let inventory = lib.inventory();
    assert_eq!(inventory.entries.len(), 3);
    for record in &inventory.entries {
        assert_eq!(record.id.len(), 64);
        let preview = lib.inspect(&record.id).unwrap();
        match record.state {
            DraftState::Matching => assert_eq!(preview.content.as_deref(), Some("新稿")),
            DraftState::Changed => assert_eq!(preview.content.as_deref(), Some("旧稿")),
            DraftState::Unknown => {
                assert!(preview.content.is_none());
                assert!(
                    lib.writer()
                        .apply(SaveDraftAs {
                            id: record.id.clone(),
                            title: "异常".into()
                        })
                        .is_err()
                );
                assert!(!lib.root.join("异常.md").exists());
            }
            _ => panic!("unexpected classification"),
        }
    }
    assert_eq!(fs::metadata(&bad).unwrap().len(), 100_000_000);
    assert!(lib.inspect("../../unknown").is_err());
}

#[test]
fn the_wire_contract_rejects_unknown_mutation_and_baseline_fields() {
    let mut create = serde_json::to_value(CreateBook {
        name: "新书".into(),
    })
    .unwrap();
    assert_eq!(
        create,
        serde_json::json!({"kind":"createBook", "name":"新书"})
    );
    assert!(serde_json::from_value::<lore_vault::VaultMutation>(create.clone()).is_ok());
    create["overwrite"] = true.into();
    assert!(serde_json::from_value::<lore_vault::VaultMutation>(create).is_err());
    let mut baseline = serde_json::json!({"mtimeMs":1, "hash":"a".repeat(64)});
    assert!(serde_json::from_value::<SaveResult>(baseline.clone()).is_ok());
    baseline["overwrite"] = true.into();
    assert!(serde_json::from_value::<SaveResult>(baseline).is_err());
}

#[test]
fn save_document_as_creates_an_exclusive_root_document_without_touching_the_source() {
    let lib = Library::new();
    let source = "原稿.md";
    let version = lib.put(source, "原稿正文");
    let token = lib.draft(source, "冲突时的本地修改", &version);
    let writer = lib.writer();
    let receipt = writer
        .apply(SaveDocumentAs {
            title: "独立副本".into(),
            content: "# 独立副本\n\n本地修改。\n".into(),
        })
        .unwrap();
    assert_eq!(receipt.rel_path, "独立副本.md");
    assert!(matches!(
        receipt.effect,
        lore_vault::MutationEffect::Exported
    ));
    assert_eq!(receipt.warning, None);
    assert_eq!(
        fs::read_to_string(lib.root.join("独立副本.md")).unwrap(),
        "# 独立副本\n\n本地修改。\n"
    );
    assert_eq!(
        fs::read_to_string(lib.root.join(source)).unwrap(),
        "原稿正文"
    );
    let records = read_recovery(&lib.data, &lib.root, &lib.id, source).unwrap();
    assert_eq!(records.records.len(), 1);
    assert_eq!(records.records[0].token, token);
    assert_eq!(records.records[0].info.log.content, "冲突时的本地修改");

    // Never choose a numeric suffix or overwrite an occupied root name.
    let error = writer
        .apply(SaveDocumentAs {
            title: "独立副本".into(),
            content: "应被拒绝".into(),
        })
        .unwrap_err();
    assert_eq!(error.code(), "already-exists");
    assert_eq!(
        fs::read_to_string(lib.root.join("独立副本.md")).unwrap(),
        "# 独立副本\n\n本地修改。\n"
    );
    assert!(!lib.root.join("独立副本 (2).md").exists());
    // A generated name cannot escape the root through separators.
    let sanitized = writer
        .apply(SaveDocumentAs {
            title: "清算/副本".into(),
            content: "安全路径".into(),
        })
        .unwrap();
    assert_eq!(sanitized.rel_path, "清算_副本.md");
    assert!(matches!(
        sanitized.effect,
        lore_vault::MutationEffect::Exported
    ));
    assert_eq!(
        fs::read_to_string(lib.root.join("清算_副本.md")).unwrap(),
        "安全路径"
    );
}
