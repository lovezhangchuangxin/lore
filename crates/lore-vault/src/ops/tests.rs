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

    let renamed = rename_entry(&root, &doc.rel_path, "角色").unwrap();
    assert_eq!(renamed.rel_path, "长夜/设定/角色.md");
    let renamed_book = rename_entry(&root, "长夜", "长夜行").unwrap();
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
    let renamed = rename_entry(&root, "Draft", "draft").unwrap();
    assert_eq!(renamed.rel_path, "draft");
    let meta: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join("draft/.lore/book.json")).unwrap())
            .unwrap();
    assert_eq!(meta["title"], "draft");
    assert_eq!(meta["settings"]["theme"], "dark");

    create_document(&root, Some("draft"), "Notes").unwrap();
    let doc = rename_entry(&root, "draft/Notes.md", "notes").unwrap();
    assert_eq!(doc.rel_path, "draft/notes.md");
    fs::remove_dir_all(&root).unwrap();
}
