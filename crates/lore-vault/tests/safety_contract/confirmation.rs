use super::*;

#[test]
fn changed_contents_names_and_associations_expire_both_structural_confirmations() {
    for fault in ["same-size", "new-name", "draft-added", "draft-retired"] {
        let lib = Library::new();
        let rel = "笔记/资料/概念.md";
        let version = lib.put(rel, "先写");
        let path = lib.root.join(rel);
        let old_draft = lib.draft(rel, "先存", &version);
        let writer = lib.writer();
        let previous = writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, "笔记").unwrap(),
                &[],
            )
            .unwrap();
        let changes = [lib.rename("笔记", "新名"), lib.delete("笔记")];
        match fault {
            "same-size" => {
                let stamp = fs::metadata(&path).unwrap().modified().unwrap();
                lib.put(rel, "后写");
                fs::File::options()
                    .write(true)
                    .open(&path)
                    .unwrap()
                    .set_modified(stamp)
                    .unwrap();
            }
            "new-name" => {
                lib.put("笔记/新稿.md", "刚刚加入");
            }
            "draft-added" => {
                lib.draft(rel, "另存", &version);
            }
            _ => {
                assert!(clear_recovery(&lib.data, &lib.root, &lib.id, rel, &old_draft).unwrap());
            }
        }
        let current = writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, "笔记").unwrap(),
                &[],
            )
            .unwrap();
        assert_ne!(current, previous);
        for change in changes {
            let error = writer.apply(change).unwrap_err();
            assert_eq!(error.code(), "conflict", "{fault}: {error}");
            assert!(!lib.root.join("新名").exists());
            assert_eq!(
                writer
                    .source_token(
                        &lore_vault::SourceSelection::read(&lib.root, "笔记").unwrap(),
                        &[]
                    )
                    .unwrap(),
                current
            );
            assert!(!lib.data.join("rename").exists());
        }
    }
}

#[cfg(unix)]
#[test]
fn a_same_named_replacement_with_identical_bytes_and_mtime_is_a_new_source() {
    let lib = Library::new();
    let rel = "原件.md";
    let path = lib.root.join(rel);
    let original = lib.put(rel, "一段正文");
    let changes = [lib.rename(rel, "归档"), lib.delete(rel)];
    let stamp = fs::metadata(&path).unwrap().modified().unwrap();
    fs::rename(&path, lib.root.join("原件备份.md")).unwrap();
    lib.put(rel, "一段正文");
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(stamp)
        .unwrap();
    let replacement = read_text_file(&path).unwrap().version();
    assert_eq!(replacement.hash, original.hash);
    assert_eq!(replacement.mtime_ms, original.mtime_ms);
    assert_ne!(replacement.file_key, original.file_key);
    for change in changes {
        assert_eq!(lib.writer().apply(change).unwrap_err().code(), "conflict");
        assert_eq!(read_text_file(&path).unwrap().version(), replacement);
        assert_eq!(
            read_text_file(&lib.root.join("原件备份.md"))
                .unwrap()
                .version(),
            original
        );
        assert!(!lib.root.join("归档.md").exists());
    }
}

#[test]
fn a_valid_registration_for_the_wrong_root_cannot_authorize_a_write_or_borrow_a_review() {
    let lib = Library::new();
    let other = lib.data.parent().unwrap().join("另一座书库");
    fs::create_dir(&other).unwrap();
    let other_id = register_vault(&lib.data, &other).unwrap().vault_id;
    let rel = "同名.md";
    let version = lib.put(rel, "我的文稿");
    let record = lib.draft(rel, "我的草稿", &version);
    let entry = lib.inventory().entries.pop().unwrap();
    let original = fs::read(&entry.location).unwrap();
    let config = fs::read(lib.data.join(lore_vault::CONFIG_FILE)).unwrap();
    fs::hard_link(lib.root.join(rel), other.join(rel)).unwrap();
    let change = lib.delete(rel);
    let foreign = VaultWriter::new(&lib.data, &other, &other_id, &[]);
    assert_eq!(
        foreign.apply(change.clone()).unwrap_err().code(),
        "conflict"
    );
    for wrong in [other_id.as_str(), "local-unregistered"] {
        let writer = VaultWriter::new(&lib.data, &lib.root, wrong, &[]);
        assert!(
            writer
                .source_token(
                    &lore_vault::SourceSelection::read(&lib.root, rel).unwrap(),
                    &[]
                )
                .is_err()
        );
        assert!(writer.apply(change.clone()).is_err());
        assert!(writer.apply(lib.rename(rel, "新名")).is_err());
        assert!(
            writer
                .apply(CreateDocument {
                    parent_rel_path: None,
                    title: "新名".into()
                })
                .is_err()
        );
        assert!(
            writer
                .save_content(rel, "写错书库", SaveMode::Checked(version.clone()))
                .is_err()
        );
        assert!(
            writer
                .save_content(rel, "写错书库", SaveMode::Overwrite(version.clone()))
                .is_err()
        );
        assert!(write_recovery(&lib.data, &lib.root, wrong, rel, "放错位置", &version).is_err());
        assert!(clear_recovery(&lib.data, &lib.root, wrong, rel, &record).is_err());
        assert_eq!(fs::read(&entry.location).unwrap(), original);
        assert_eq!(
            fs::read(lib.data.join(lore_vault::CONFIG_FILE)).unwrap(),
            config
        );
        assert!(!lib.root.join("新名.md").exists());
        assert_eq!(lib.inventory().entries.len(), 1);
        for root in [&lib.root, &other] {
            assert_eq!(read_text_file(&root.join(rel)).unwrap().version(), version);
        }
    }
}

#[test]
fn confirmation_matches_all_open_document_versions_in_the_recursive_read() {
    use lore_vault::SourceVersion;
    let lib = Library::new();
    let writer = lib.writer();
    let first = "资料/甲.md";
    let second = "资料/分支/乙.md";
    let a = lib.put(first, "\u{feff}正文\r\n");
    let b = lib.put(second, "第二份");
    let outer = lib.put("资料夹/同名.md", "第三份");
    let version = |rel: &str, v: &SaveResult| SourceVersion {
        rel_path: rel.into(),
        version: v.clone(),
        provider_identity: None,
    };
    let token = writer
        .source_token(
            &lore_vault::SourceSelection::read(&lib.root, "资料").unwrap(),
            &[],
        )
        .unwrap();
    assert_eq!(
        writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, "资料").unwrap(),
                &[version(second, &b), version(first, &a)]
            )
            .unwrap(),
        token
    );
    let conflict = |entries: &[SourceVersion]| {
        let err = writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, "资料").unwrap(),
                entries,
            )
            .unwrap_err();
        assert_eq!(err.code(), "conflict", "{err}");
    };
    conflict(&[version("资料/消失.md", &a)]);
    conflict(&[version(first, &a), version(first, &a)]);
    conflict(&[version(first, &a), version("资料夹/同名.md", &outer)]);
    conflict(&[SourceVersion {
        provider_identity: Some("foreign-provider".into()),
        ..version(first, &a)
    }]);
    for field in ["file-key", "mtime", "hash"] {
        let mut altered = version(second, &b);
        match field {
            "file-key" => altered.version.file_key = Some("0".repeat(64)),
            "mtime" => altered.version.mtime_ms += 1,
            _ => altered.version.hash = "0".repeat(64),
        }
        conflict(&[version(first, &a), altered]);
    }
    fs::remove_file(lib.root.join(second)).unwrap();
    conflict(&[version(first, &a), version(second, &b)]);
    assert_eq!(
        fs::read_to_string(lib.root.join(first)).unwrap(),
        "\u{feff}正文\r\n"
    );
}

#[test]
fn changing_the_book_marker_expires_chapter_and_volume_reviews() {
    for rel in [CHAPTER, "书/正文/卷"] {
        let lib = Library::new();
        lib.book();
        let file = if rel == CHAPTER {
            rel
        } else {
            "书/正文/卷/第一章.md"
        };
        let version = lib.put(file, "书稿");
        lib.draft(file, "草稿", &version);
        let writer = lib.writer();
        let old = writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, rel).unwrap(),
                &[],
            )
            .unwrap();
        let changes = [lib.rename(rel, "新名"), lib.delete(rel)];
        lib.write_marker(br#"{"version":1,"title":"Other"}"#);
        let new = writer
            .source_token(
                &lore_vault::SourceSelection::read(&lib.root, rel).unwrap(),
                &[],
            )
            .unwrap();
        assert_ne!(new, old);
        for change in changes {
            assert_eq!(writer.apply(change).unwrap_err().code(), "conflict");
            assert_eq!(
                writer
                    .source_token(
                        &lore_vault::SourceSelection::read(&lib.root, rel).unwrap(),
                        &[]
                    )
                    .unwrap(),
                new
            );
            assert_eq!(
                read_text_file(&lib.root.join(file)).unwrap().version(),
                version
            );
            assert!(!lib.data.join("rename").exists());
        }
    }
}

#[test]
fn damaged_or_missing_book_markers_cannot_authorize_structural_edits() {
    for marker in [
        None,
        Some("{broken"),
        Some(r#"{"version":2,"title":"Future"}"#),
    ] {
        let lib = Library::new();
        lib.book();
        let version = lib.put(CHAPTER, "# 标题\n书稿");
        let changes = [
            Retitle {
                rel_path: CHAPTER.into(),
                title: "新标题".into(),
                expected: version.clone(),
                source_token: lib
                    .writer()
                    .source_token(
                        &lore_vault::SourceSelection::read(&lib.root, CHAPTER).unwrap(),
                        &[],
                    )
                    .unwrap(),
            },
            lib.rename(CHAPTER, "新名"),
            lib.delete(CHAPTER),
        ];
        let path = lib.root.join("书/.lore/book.json");
        if let Some(raw) = marker {
            lib.write_marker(raw.as_bytes());
        } else {
            fs::remove_file(&path).unwrap();
        }
        let writer = lib.writer();
        for change in changes
            .into_iter()
            .chain([lib.rename("书", "新书"), lib.delete("书")])
        {
            assert!(
                writer.apply(change.clone()).is_err(),
                "{marker:?}: {change:?}"
            );
            assert_eq!(
                read_text_file(&lib.root.join(CHAPTER)).unwrap().version(),
                version
            );
            assert_eq!(fs::read_to_string(&path).ok().as_deref(), marker);
            assert!(!lib.data.join("rename").exists());
        }
        assert!(
            writer
                .source_token(
                    &lore_vault::SourceSelection::read(&lib.root, CHAPTER).unwrap(),
                    &[]
                )
                .is_err()
        );
    }
}
