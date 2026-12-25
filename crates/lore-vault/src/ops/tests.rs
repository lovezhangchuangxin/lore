//! Tests of creating, renaming and deleting entries.

use super::*;
use crate::test_support::temp_vault;

#[test]
fn create_book_chapter_directory_document_and_rename_delete() {
    let root = temp_vault("ops");
    let book = create_book(&root, "长夜").unwrap();
    assert_eq!(book.rel_path, "长夜");
    assert!(root.join("长夜/.lore/book.json").is_file());
    assert!(root.join("长夜/正文").is_dir());

    let chapter = create_chapter(&root, "长夜", "第1章 初入", None).unwrap();
    assert_eq!(chapter.rel_path, "长夜/正文/第1章 初入.md");
    assert_eq!(
        fs::read_to_string(root.join(&chapter.rel_path)).unwrap(),
        "# 第1章 初入\n"
    );
    let volume = create_volume(&root, "长夜", "第一卷 起势").unwrap();
    assert_eq!(volume.rel_path, "长夜/正文/第一卷 起势");
    let in_volume = create_chapter(&root, "长夜", "第2章 李家", Some("第一卷 起势")).unwrap();
    assert_eq!(in_volume.rel_path, "长夜/正文/第一卷 起势/第2章 李家.md");

    let dir = create_directory(&root, Some("长夜"), "设定").unwrap();
    let doc = create_document(&root, Some(&dir.rel_path), "人物").unwrap();
    assert_eq!(doc.rel_path, "长夜/设定/人物.md");
    assert_eq!(fs::read_to_string(root.join(&doc.rel_path)).unwrap(), "");
    let root_doc = create_document(&root, None, "随笔").unwrap();
    assert_eq!(root_doc.rel_path, "随笔.md");

    let tree = scan_vault(&root).unwrap();
    assert_eq!(tree.books.len(), 1);
    assert_eq!(tree.books[0].directories[0].name, "设定");
    assert_eq!(tree.books[0].directories[0].documents[0].title, "人物");
    assert_eq!(tree.documents[0].title, "随笔");

    let renamed = rename_entry(
        &root.join(".test-data"),
        &root,
        "test",
        &doc.rel_path,
        "角色",
    )
    .unwrap();
    assert_eq!(renamed.rel_path, "长夜/设定/角色.md");
    let renamed_book =
        rename_entry(&root.join(".test-data"), &root, "test", "长夜", "长夜行").unwrap();
    assert_eq!(renamed_book.rel_path, "长夜行");
    let meta: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join("长夜行/.lore/book.json")).unwrap())
            .unwrap();
    assert_eq!(meta["title"], "长夜行");

    let chapter_path = renamed_book
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "长夜行")
        .unwrap()
        .chapters[0]
        .rel_path
        .clone();
    let title = rename_chapter_title(&root, &chapter_path, "初入").unwrap();
    let renamed_book_summary = title
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "长夜行")
        .unwrap();
    assert_eq!(renamed_book_summary.chapters[0].title, "初入");

    delete_entry(&root, "长夜行/设定").unwrap();
    assert!(!root.join("长夜行/设定").exists());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn overwrite_path_allows_missing_file_but_checks_parents_and_symlinks() {
    let root = temp_vault("overwrite-path");
    create_book(&root, "书").unwrap();
    let chapter = create_chapter(&root, "书", "第1章 初入", None).unwrap();
    let rel = chapter.rel_path.clone();
    let file = root.join(&rel);
    fs::remove_file(&file).unwrap();

    let (resolved, kind) = resolve_content_path_allow_missing(&root, &rel).unwrap();
    assert_eq!(resolved, fs::canonicalize(&root).unwrap().join(&rel));
    assert_eq!(kind, FileKind::Chapter);
    // A missing parent directory cannot be recreated implicitly.
    assert!(matches!(
        resolve_content_path_allow_missing(&root, "书/正文/不存在的卷/第2章.md"),
        Err(VaultError::NotFound(_))
    ));
    assert!(matches!(
        resolve_content_path_allow_missing(&root, "书/正文/笔记.txt"),
        Err(VaultError::UnsupportedFormat(_))
    ));
    assert!(matches!(
        resolve_content_path_allow_missing(&root, "../逃逸.md"),
        Err(VaultError::InvalidPath(_))
    ));

    #[cfg(unix)]
    {
        let outside = temp_vault("overwrite-outside");
        let linked_dir = outside.join("linked");
        fs::create_dir(&linked_dir).unwrap();
        std::os::unix::fs::symlink(&linked_dir, root.join("书/设定")).unwrap();
        assert!(matches!(
            resolve_content_path_allow_missing(&root, "书/设定/逃逸.md"),
            Err(VaultError::InvalidPath(_))
        ));
        fs::remove_dir_all(outside).unwrap();
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn rejects_traversal_absolute_symlink_and_overwrite() {
    let root = temp_vault("safe");
    create_book(&root, "书").unwrap();
    create_document(&root, Some("书"), "文档").unwrap();
    assert!(matches!(
        create_document(&root, Some(".."), "坏"),
        Err(VaultError::InvalidPath(_))
    ));
    assert!(matches!(
        create_document(&root, Some("/tmp"), "坏"),
        Err(VaultError::InvalidPath(_))
    ));
    assert!(matches!(
        create_book(&root, "../坏"),
        Err(VaultError::InvalidName(_) | VaultError::InvalidPath(_))
    ));
    assert!(matches!(
        create_book(&root, "书"),
        Err(VaultError::AlreadyExists(_))
    ));
    assert!(matches!(
        create_directory(&root, Some("书/正文"), "坏"),
        Err(VaultError::InvalidPath(_))
    ));
    assert!(matches!(
        create_book(&root, ".lore"),
        Err(VaultError::InvalidName(_))
    ));

    #[cfg(unix)]
    {
        let outside = temp_vault("outside");
        fs::write(outside.join("secret.md"), "原文").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("链接")).unwrap();
        assert!(matches!(
            create_document(&root, Some("链接"), "逃逸"),
            Err(VaultError::InvalidPath(_) | VaultError::NotFound(_))
        ));
        fs::remove_dir_all(outside).unwrap();
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn chapter_title_rename_requires_normalized_encoding_and_keeps_conflict_check() {
    let root = temp_vault("title-encoding");
    create_book(&root, "书").unwrap();
    let rel = "书/正文/第1章.md";
    let path = root.join(rel);
    let (bytes, _, _) = encoding_rs::GB18030.encode("# 旧标题\r\n正文");
    fs::write(&path, &bytes[..]).unwrap();
    let attempted = rename_chapter_title(&root, rel, "新标题");
    assert!(matches!(attempted, Err(VaultError::NeedsNormalization(_))));
    assert_eq!(fs::read(&path).unwrap(), bytes.as_ref());

    fs::write(&path, "# 旧标题\n正文").unwrap();
    fs::write(root.join("书/正文/第2章.md"), "# 其他").unwrap();
    let result = rename_chapter_title(&root, rel, "新标题").unwrap();
    assert_eq!(result.tree.books[0].chapters[0].title, "新标题");
    assert_eq!(fs::read_to_string(&path).unwrap(), "# 新标题\n正文");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn chapter_title_rename_does_not_add_an_empty_first_paragraph() {
    let root = temp_vault("title-no-blank");
    create_book(&root, "书").unwrap();
    let rel = "书/正文/无题.md";
    let path = root.join(rel);
    fs::write(&path, "正文一。\n\n正文二。\n").unwrap();
    rename_chapter_title(&root, rel, "新标题").unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "# 新标题\n正文一。\n\n正文二。\n"
    );

    fs::write(&path, "只有一行正文").unwrap();
    rename_chapter_title(&root, rel, "另一个标题").unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "# 另一个标题\n只有一行正文"
    );
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn case_only_rename_and_book_metadata_fields_are_preserved() {
    let root = temp_vault("rename-case");
    create_book(&root, "Draft").unwrap();
    fs::write(
        root.join("Draft/.lore/book.json"),
        r#"{"version":1,"title":"Draft","settings":{"theme":"dark"}}"#,
    )
    .unwrap();
    let renamed = rename_entry(&root.join(".test-data"), &root, "test", "Draft", "draft").unwrap();
    assert_eq!(renamed.rel_path, "draft");
    let meta: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join("draft/.lore/book.json")).unwrap())
            .unwrap();
    assert_eq!(meta["title"], "draft");
    assert_eq!(meta["settings"]["theme"], "dark");

    create_document(&root, Some("draft"), "Notes").unwrap();
    let doc = rename_entry(
        &root.join(".test-data"),
        &root,
        "test",
        "draft/Notes.md",
        "notes",
    )
    .unwrap();
    assert_eq!(doc.rel_path, "draft/notes.md");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_app_s_operations_raise_no_watcher_batch_but_an_outside_write_does() {
    use crate::import_document;
    use crate::watch::{VaultChange, VaultWatcher};
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    let root = fs::canonicalize(temp_vault("ops-watcher")).unwrap();
    let sources = temp_vault("ops-watcher-sources");
    fs::write(sources.join("文档.txt"), "导入来的文档").unwrap();
    fs::write(sources.join("小书.txt"), "第1章 开始\n正文一。\n").unwrap();
    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(20), move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();
    // FSEvents still hands a new stream the events from before it started.
    thread::sleep(Duration::from_millis(300));
    while rx.try_recv().is_ok() {}

    create_book(&root, "书").unwrap();
    create_volume(&root, "书", "第一卷").unwrap();
    create_chapter(&root, "书", "第1章", None).unwrap();
    create_chapter(&root, "书", "第2章", Some("第一卷")).unwrap();
    create_directory(&root, Some("书"), "设定").unwrap();
    create_document(&root, Some("书/设定"), "人物").unwrap();
    import_document(
        &root,
        &sources.join("文档.txt"),
        Some("书/设定"),
        Some("导入"),
    )
    .unwrap();
    crate::import_book_from_txt(&root, &sources.join("小书.txt"), "导入的书").unwrap();
    rename_entry(
        &root.join(".test-data"),
        &root,
        "test",
        "书/设定/人物.md",
        "角色",
    )
    .unwrap();
    rename_entry(&root.join(".test-data"), &root, "test", "书/设定", "资料").unwrap();
    rename_entry(&root.join(".test-data"), &root, "test", "书", "书二").unwrap();
    rename_chapter_title(&root, "书二/正文/第1章.md", "新标题").unwrap();
    delete_entry(&root, "书二/资料/角色.md").unwrap();
    delete_entry(&root, "书二/资料").unwrap();
    delete_entry(&root, "书二").unwrap();
    delete_entry(&root, "导入的书").unwrap();
    let reported = rx.recv_timeout(Duration::from_millis(400));
    assert!(
        reported.is_err(),
        "what the app itself did is not reported back to it: {reported:?}"
    );

    // A write from outside is.
    fs::write(root.join("外来的.md"), "外面写的").unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "外来的.md");
    assert_eq!(changes[0].kind, crate::VaultChangeKind::Modified);
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(sources).unwrap();
}

#[test]
fn a_refused_chapter_leaves_no_content_folder_behind() {
    let root = temp_vault("ops-refused");
    create_book(&root, "书").unwrap();
    fs::remove_dir(root.join("书/正文")).unwrap();

    // The book has no `正文` folder and the volume does not exist: nothing may
    // be created, or its event would be recorded while the caller gets an error
    // and no tree.
    assert!(matches!(
        create_chapter(&root, "书", "第1章", Some("没有的卷")),
        Err(VaultError::NotFound(_))
    ));
    assert!(!root.join("书/正文").exists());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn a_book_rename_that_is_undone_leaves_no_record_behind() {
    use crate::VaultChangeKind;
    use crate::self_writes::report_kind;
    use std::os::unix::fs::PermissionsExt as _;

    let root = fs::canonicalize(temp_vault("ops-rename-undone")).unwrap();
    create_book(&root, "书").unwrap();
    let data = root.join(".test-data");
    crate::write_recovery(&data, &root, "test", "书/资料.md", "草稿").unwrap();
    // The metadata cannot be rewritten once the book is renamed, so the rename
    // is undone. Root is not held back by folder permissions.
    let lore = root.join("书/.lore");
    fs::set_permissions(&lore, fs::Permissions::from_mode(0o555)).unwrap();
    let refused = rename_entry(&data, &root, "test", "书", "书二").is_err();
    let _ = fs::set_permissions(&lore, fs::Permissions::from_mode(0o755));
    if !refused {
        assert!(
            fs::write(lore.join("探针"), "").is_ok(),
            "rename should have failed"
        );
        eprintln!("skipped: folder permissions do not hold back this process");
        fs::remove_dir_all(root).unwrap();
        return;
    }
    assert!(root.join("书/.lore/book.json").is_file());
    assert!(data.join("recovery/test/书/资料.md.json").is_file());
    assert!(!data.join("recovery/test/书二").exists());

    // Nothing stays recorded as gone, under either name.
    assert_eq!(
        report_kind(&root.join("书二")),
        Some(VaultChangeKind::Deleted)
    );
    assert_eq!(
        report_kind(&root.join("书/不在的章.md")),
        Some(VaultChangeKind::Deleted)
    );
    fs::remove_dir_all(root).unwrap();
}
