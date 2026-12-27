use super::*;

#[test]
fn restoring_a_book_marker_cannot_hide_a_private_draft_at_the_new_chapter_name() {
    for operation in ["create", "rename", "recreate"] {
        let lib = Library::new();
        // An external sync may deliver .lore last. Earlier drafts at the
        // chapter's path were stored as plain document records.
        let version = lib.put(CHAPTER, "原文");
        lib.draft(CHAPTER, "普通文档的草稿", &version);
        let entry = lib.inventory().entries.pop().unwrap();
        assert_eq!(entry.state, DraftState::Matching);
        let previous = fs::read(&entry.location).unwrap();
        fs::remove_file(lib.root.join(CHAPTER)).unwrap();
        lib.write_marker(br#"{"version":1,"title":"Book"}"#);
        assert_eq!(lib.inventory().entries[0].state, DraftState::Unverified);
        let source = "书/正文/来源.md";
        lib.put(source, "另一份正文");
        let writer = lib.writer();
        let result = match operation {
            "create" => writer
                .apply(CreateChapter {
                    book_rel_path: "书".into(),
                    title: "章".into(),
                    volume: None,
                })
                .map(|_| ()),
            "rename" => writer.apply(lib.rename(source, "章")).map(|_| ()),
            _ => writer
                .save_content(CHAPTER, "重新发布", SaveMode::Overwrite(version))
                .map(|_| ()),
        };
        assert!(result.is_err(), "{operation} bypassed the private slot");
        assert!(!lib.root.join(CHAPTER).exists());
        assert_eq!(
            fs::read_to_string(lib.root.join(source)).unwrap(),
            "另一份正文"
        );
        assert_eq!(fs::read(&entry.location).unwrap(), previous);
        assert_eq!(
            lib.inspect(&entry.id).unwrap().content.as_deref(),
            Some("普通文档的草稿")
        );
    }
}

#[test]
fn losing_the_book_marker_does_not_turn_the_whole_content_tree_into_a_deletable_folder() {
    let lib = Library::new();
    lib.book();
    let version = lib.put(CHAPTER, "仅存的章");
    lib.draft(CHAPTER, "当地草稿", &version);
    let entry = lib.inventory().entries.pop().unwrap();
    let previous = fs::read(&entry.location).unwrap();
    fs::remove_file(lib.root.join("书/.lore/book.json")).unwrap();
    let scan = lore_vault::scan_vault(&lib.root).unwrap();
    assert!(
        scan.notices
            .iter()
            .any(|n| n.rel_path == "书/.lore/book.json")
    );
    let result = lib.writer().apply(lib.delete("书/正文"));
    assert!(result.is_err(), "{result:?}");
    assert_eq!(fs::read(&entry.location).unwrap(), previous);
    assert_eq!(
        fs::read_to_string(lib.root.join(CHAPTER)).unwrap(),
        "仅存的章"
    );
}

#[test]
fn broken_or_future_book_markers_cannot_authorize_automatic_recovery_or_retirement() {
    for bytes in [b"{broken".as_slice(), br#"{"version":99,"title":"Book"}"#] {
        let lib = Library::new();
        lib.book();
        let version = lib.put(CHAPTER, "书稿");
        let token = lib.draft(CHAPTER, "另一个版本", &version);
        let entry = lib.inventory().entries.pop().unwrap();
        let previous = fs::read(&entry.location).unwrap();
        lib.write_marker(bytes);
        let scan = lore_vault::scan_vault(&lib.root).unwrap();
        assert!(
            scan.notices
                .iter()
                .any(|n| n.rel_path == "书/.lore/book.json")
        );
        assert_eq!(scan.books[0].name, "书");
        let read = read_recovery(&lib.data, &lib.root, &lib.id, CHAPTER).unwrap();
        assert!(
            read.records.iter().all(|record| !record.verified),
            "{read:?}"
        );
        assert!(!read.warnings.is_empty());
        assert_eq!(lib.inventory().entries[0].state, DraftState::Unverified);
        assert!(clear_recovery(&lib.data, &lib.root, &lib.id, CHAPTER, &token).is_err());
        assert_eq!(
            lib.inspect(&entry.id).unwrap().content.as_deref(),
            Some("另一个版本")
        );
        assert_eq!(fs::read(&entry.location).unwrap(), previous);
        assert_eq!(
            fs::read(lib.root.join("书/.lore/book.json")).unwrap(),
            bytes
        );
    }
}

#[test]
fn every_directory_allocator_checks_the_entire_orphan_subtree_before_publishing() {
    let lib = Library::new();
    let old = "沉船/起点/梗概.md";
    let version = lib.put(old, "正文");
    lib.draft(old, "提纲", &version);
    lib.writer().apply(lib.delete("沉船")).unwrap();
    let entry = lib.inventory().entries.pop().unwrap();
    assert_eq!(entry.state, DraftState::Orphan);
    let previous = fs::read(&entry.location).unwrap();
    let source = lib.data.join("沉船.txt");
    fs::write(&source, "第1章 来信\r\n一封信").unwrap();
    lib.put("旧名/笔记.md", "另一份笔记");
    for change in [
        CreateBook {
            name: " 沉船 ".into(),
        },
        CreateDirectory {
            parent_rel_path: None,
            name: "沉船".into(),
        },
        ImportBook {
            source_path: source.display().to_string(),
            name: "沉船".into(),
        },
        lib.rename("旧名", "沉船"),
    ] {
        let result = lib.writer().apply(change);
        assert_eq!(result.unwrap_err().code(), "already-exists");
        assert!(!lib.root.join("沉船").exists());
        assert_eq!(
            fs::read_to_string(lib.root.join("旧名/笔记.md")).unwrap(),
            "另一份笔记"
        );
        assert_eq!(fs::read_to_string(&source).unwrap(), "第1章 来信\r\n一封信");
        assert_eq!(fs::read(&entry.location).unwrap(), previous);
        assert_eq!(fs::read_dir(&lib.root).unwrap().count(), 1);
    }
}

#[test]
fn volume_reuse_is_blocked_by_either_a_chapter_or_a_deeper_ordinary_draft() {
    for old in ["书/正文/卷/某章.md", "书/正文/卷/附录/资料.md"] {
        let lib = Library::new();
        lib.book();
        let version = lib.put(old, "正文");
        lib.draft(old, "补充材料", &version);
        lib.writer().apply(lib.delete("书/正文/卷")).unwrap();
        lib.put("书/正文/卷首/新章.md", "另一章");
        let entry = lib.inventory().entries.pop().unwrap();
        assert_eq!(entry.state, DraftState::Orphan);
        let previous = fs::read(&entry.location).unwrap();
        for change in [
            CreateVolume {
                book_rel_path: "书".into(),
                name: "卷".into(),
            },
            lib.rename("书/正文/卷首", "卷"),
        ] {
            assert_eq!(
                lib.writer().apply(change).unwrap_err().code(),
                "already-exists"
            );
            assert_eq!(fs::read(&entry.location).unwrap(), previous);
            assert_eq!(
                fs::read_to_string(lib.root.join("书/正文/卷首/新章.md")).unwrap(),
                "另一章"
            );
            assert!(!lib.root.join("书/正文/卷").exists());
        }
    }
}

#[cfg(unix)]
#[test]
fn redirected_or_invalid_book_data_never_authorizes_a_fallback_to_ordinary_documents() {
    for symlink in [true, false] {
        let lib = Library::new();
        lib.book();
        let version = lib.put(CHAPTER, "仅有的章节");
        let token = lib.draft(CHAPTER, "尚未保存的草稿", &version);
        let entry = lib.inventory().entries.pop().unwrap();
        let record = std::path::Path::new(&entry.location);
        let before = fs::read(record).unwrap();
        let changes = [
            lib.delete("书/正文"),
            lib.rename("书/正文", "旧正文"),
            lib.delete(CHAPTER),
        ];
        let lore = lib.root.join("书/.lore");
        let outside = lib.data.join("旧的书内数据");
        let original = outside.join(record.strip_prefix(lore.canonicalize().unwrap()).unwrap());
        fs::rename(&lore, &outside).unwrap();
        if symlink {
            std::os::unix::fs::symlink(&outside, &lore).unwrap();
        } else {
            fs::write(&lore, "无法识别").unwrap();
        }
        let set = read_recovery(&lib.data, &lib.root, &lib.id, CHAPTER);
        assert!(set.is_err() || !set.unwrap().warnings.is_empty());
        assert!(!lib.inventory().warnings.is_empty());
        assert!(clear_recovery(&lib.data, &lib.root, &lib.id, CHAPTER, &token).is_err());
        assert!(
            write_recovery(
                &lib.data,
                &lib.root,
                &lib.id,
                CHAPTER,
                "错误地转存到私有目录",
                &version
            )
            .is_err()
        );
        let writer = lib.writer();
        assert!(
            writer
                .apply(CreateDocument {
                    parent_rel_path: Some("书/正文".into()),
                    title: "新增".into()
                })
                .is_err()
        );
        for change in changes {
            assert!(writer.apply(change).is_err());
        }
        assert!(
            lore_vault::scan_vault(&lib.root)
                .unwrap()
                .notices
                .iter()
                .any(|n| n.rel_path == "书/.lore")
        );
        assert!(!lib.root.join("书/正文/新增.md").exists());
        assert!(!lib.data.join("recovery").exists());
        assert_eq!(
            read_text_file(&lib.root.join(CHAPTER)).unwrap().version(),
            version
        );
        assert_eq!(fs::read(original).unwrap(), before);
    }
}

#[test]
fn a_markdown_filename_cannot_cover_a_directory_draft_or_the_reverse() {
    for chapter in [false, true] {
        let lib = Library::new();
        if chapter {
            lib.book();
        }
        let writer = lib.writer();
        let parent = if chapter { "书/正文/" } else { "" };
        let old_file = format!("{parent}旧稿.md");
        let old_folder = format!("{parent}资料.md");
        let child = format!("{old_folder}/子稿.md");
        for rel in [&old_file, &child] {
            let version = lib.put(rel, "已保存");
            lib.draft(rel, "待处理", &version);
        }
        for rel in [&old_file, &old_folder] {
            writer.apply(lib.delete(rel)).unwrap();
        }
        let original = lib.inventory().entries;
        assert_eq!(original.len(), 2);
        let other_file = format!("{parent}新稿.md");
        let other_folder = format!("{parent}新目录");
        lib.put(&other_file, "独立正文");
        lib.put(&format!("{other_folder}/文档.md"), "独立目录");
        let create_file = if chapter {
            CreateChapter {
                book_rel_path: "书".into(),
                title: "资料".into(),
                volume: None,
            }
        } else {
            CreateDocument {
                parent_rel_path: None,
                title: "资料".into(),
            }
        };
        let create_directory = if chapter {
            CreateVolume {
                book_rel_path: "书".into(),
                name: "旧稿.md".into(),
            }
        } else {
            CreateDirectory {
                parent_rel_path: None,
                name: "旧稿.md".into(),
            }
        };
        for change in [
            create_file,
            create_directory,
            lib.rename(&other_file, "资料"),
            lib.rename(&other_folder, "旧稿.md"),
        ] {
            assert_eq!(writer.apply(change).unwrap_err().code(), "already-exists");
            assert!(!lib.root.join(&old_folder).exists());
            assert!(!lib.root.join(&old_file).exists());
        }
        let baseline = lib.put(&old_folder, "外部创建");
        fs::remove_file(lib.root.join(&old_folder)).unwrap();
        assert!(
            writer
                .save_content(&old_folder, "覆盖", SaveMode::Overwrite(baseline))
                .is_err()
        );
        assert!(!lib.root.join(&old_folder).exists());
        for entry in original {
            let current = lib.inspect(&entry.id).unwrap();
            assert_eq!(current.entry.state, DraftState::Orphan);
            assert_eq!(current.content.as_deref(), Some("待处理"));
        }
    }
}

#[test]
fn unknown_private_roots_are_reported_without_freezing_known_drafts_or_checked_saves() {
    let library = Library::new();
    let version = library.put("书稿.md", "开篇");
    let orphan = library.data.join("recovery/unregistered/unknown.json");
    fs::create_dir_all(orphan.parent().unwrap()).unwrap();
    fs::write(&orphan, [0xf0, 0x9c]).unwrap();
    let sibling = library.root.parent().unwrap().join("另一本");
    fs::create_dir(&sibling).unwrap();
    assert!(register_vault(&library.data, &sibling).is_err());
    library.draft("书稿.md", "续写", &version);
    let catalog = library.inventory();
    assert_eq!(catalog.entries.len(), 1);
    assert!(catalog.warnings.iter().any(|w| w.contains("unregistered")));
    let saved = library
        .writer()
        .save_content("书稿.md", "续写", SaveMode::Checked(version))
        .unwrap();
    assert_eq!(fs::read(&orphan).unwrap(), [0xf0, 0x9c]);
    let journal = library.data.join("rename/unregistered/plan.json");
    fs::create_dir_all(journal.parent().unwrap()).unwrap();
    fs::write(&journal, "unknown").unwrap();
    assert!(
        library
            .writer()
            .save_content("书稿.md", "禁止绕过日志", SaveMode::Checked(saved))
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(library.root.join("书稿.md")).unwrap(),
        "续写"
    );
    assert_eq!(fs::read_to_string(journal).unwrap(), "unknown");
}
