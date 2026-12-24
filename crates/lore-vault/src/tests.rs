use super::*;

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_vault(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "lore-vault-test-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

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
fn imports_txt_as_book_with_volumes_and_fallback() {
    let root = temp_vault("import");
    let src = temp_vault("source");
    let file = src.join("长夜.txt");
    fs::write(
            &file,
            "长夜\n作者：某人\r\n\r\n第一卷 起势\r\n第1章 初入\r\n\r\n正文一。\r\n第2章 夜雨\r\n正文二。\r\n序章\r\n序章正文。",
        )
        .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    assert_eq!(result.rel_path, "长夜");
    assert!(!result.report.used_fallback);
    let book = &result.tree.books[0];
    assert_eq!(book.chapters.len(), 1);
    assert_eq!(book.chapters[0].title, "长夜");
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(book.volumes[0].chapters.len(), 3);
    assert!(
        book.volumes[0]
            .chapters
            .iter()
            .any(|chapter| chapter.title == "第1章 初入")
    );
    assert!(
        book.volumes[0]
            .chapters
            .iter()
            .any(|chapter| chapter.title == "序章")
    );
    assert!(
        fs::read_to_string(root.join("长夜/正文/第一卷 起势/第1章 初入.md"))
            .unwrap()
            .contains("正文一。")
    );

    let plain = src.join("无标题.txt");
    fs::write(&plain, "只是普通正文，没有章节标题。").unwrap();
    let fallback = import_book_from_txt(&root, &plain, "无标题").unwrap();
    assert!(fallback.report.used_fallback);
    let fallback_book = fallback
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "无标题")
        .unwrap();
    assert_eq!(fallback_book.chapters[0].title, "无标题");
    assert_eq!(
        fs::read_to_string(root.join("无标题/正文/无标题.md")).unwrap(),
        "# 无标题\n\n只是普通正文，没有章节标题。\n"
    );

    // Source file is untouched.
    assert!(fs::read_to_string(&file).unwrap().contains("\r\n"));
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn imports_gb18030_document_without_changing_markdown() {
    let root = temp_vault("import-doc");
    let src = temp_vault("source-doc");
    let file = src.join("笔记.md");
    let (bytes, _, _) = encoding_rs::GB18030.encode("# 标题\n\n**不做转义**");
    fs::write(&file, &bytes[..]).unwrap();
    let result = import_document(&root, &file, None, None).unwrap();
    assert_eq!(result.rel_path, "笔记.md");
    assert_eq!(
        fs::read_to_string(root.join("笔记.md")).unwrap(),
        "# 标题\n\n**不做转义**"
    );
    assert_ne!(result.report.source_encoding, "UTF-8");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn scans_root_and_book_documents_and_reports_deep_documents() {
    let root = temp_vault("scan-docs");
    fs::write(root.join("随笔.md"), "# 随笔\n\n正文").unwrap();
    fs::create_dir_all(root.join("知识库/设定")).unwrap();
    fs::write(root.join("知识库/设定/人物.md"), "# 人物").unwrap();
    fs::create_dir_all(root.join("书/.lore")).unwrap();
    fs::write(root.join("书/.lore/book.json"), "{}").unwrap();
    fs::create_dir_all(root.join("书/正文/第一卷/深层")).unwrap();
    fs::write(root.join("书/正文/第一卷/第1章.md"), "# 第一章").unwrap();
    fs::write(root.join("书/正文/第一卷/深层/越界.md"), "# 越界").unwrap();
    fs::create_dir_all(root.join("书/大纲")).unwrap();
    fs::write(root.join("书/大纲/卷纲.md"), "# 卷纲").unwrap();
    fs::create_dir_all(root.join("知识库/嵌套/.lore")).unwrap();
    fs::write(root.join("知识库/嵌套/.lore/book.json"), "{}").unwrap();

    let tree = scan_vault(&root).unwrap();
    assert_eq!(tree.documents[0].title, "随笔");
    let knowledge = tree
        .directories
        .iter()
        .find(|dir| dir.name == "知识库")
        .unwrap();
    assert!(knowledge.directories.iter().any(|dir| dir.name == "设定"));
    let book = &tree.books[0];
    assert_eq!(book.directories[0].name, "大纲");
    assert!(book.documents.iter().any(|doc| doc.title == "越界"));
    assert!(
        tree.notices
            .iter()
            .any(|notice| notice.code == "deep-document")
    );
    assert!(
        tree.notices
            .iter()
            .any(|notice| notice.code == "nested-book")
    );
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn failed_import_leaves_no_partial_book_and_document_imports_are_unique() {
    let root = temp_vault("import-atomic");
    let src = temp_vault("source-atomic");
    let file = src.join("故事.txt");
    fs::write(&file, "第1章 开始\n正文").unwrap();
    create_book(&root, "故事").unwrap();
    assert!(matches!(
        import_book_from_txt(&root, &file, "故事"),
        Err(VaultError::AlreadyExists(_))
    ));
    let hidden: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".lore-"))
        .collect();
    assert!(hidden.is_empty());

    let doc = src.join("笔记.md");
    fs::write(&doc, "内容").unwrap();
    let first = import_document(&root, &doc, None, None).unwrap();
    let second = import_document(&root, &doc, None, None).unwrap();
    assert_eq!(first.rel_path, "笔记.md");
    assert_eq!(second.rel_path, "笔记 (2).md");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn reads_utf16_txt_as_book_and_keeps_original_file() {
    let root = temp_vault("import-utf16");
    let src = temp_vault("source-utf16");
    let file = src.join("旧书.txt");
    let mut bytes = vec![0xFF, 0xFE];
    for unit in "第1章 开始\r\n正文".encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    fs::write(&file, &bytes).unwrap();
    let result = import_book_from_txt(&root, &file, "旧书").unwrap();
    assert_eq!(result.report.source_encoding, "UTF-16LE");
    assert_eq!(result.tree.books[0].chapters[0].title, "第1章 开始");
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(
        fs::read_to_string(root.join("旧书/正文/第1章 开始.md")).unwrap(),
        "# 第1章 开始\n\n正文\n"
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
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

#[test]
fn txt_import_keeps_volume_preface_and_deduplicates_toc_headers() {
    let root = temp_vault("import-edges");
    let src = temp_vault("source-edges");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        "第一卷 起势\n卷首语。\n第1章 初入\n正文一。\n第1章 初入\n正文二。\n番外会在完结后发布。",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(book.volumes.len(), 1);
    let titles: Vec<_> = book.volumes[0]
        .chapters
        .iter()
        .map(|chapter| chapter.title.as_str())
        .collect();
    assert!(titles.contains(&"第一卷 起势"));
    assert_eq!(
        titles
            .iter()
            .filter(|title| **title == "第1章 初入")
            .count(),
        2
    );
    assert!(!titles.contains(&"番外会在完结后发布。"));
    let second = book.volumes[0]
        .chapters
        .iter()
        .find(|chapter| chapter.rel_path.ends_with("第1章 初入 (2).md"))
        .unwrap();
    let body = fs::read_to_string(root.join(&second.rel_path)).unwrap();
    assert!(body.contains("番外会在完结后发布。"));
    assert!(
        fs::read_to_string(root.join("长夜/正文/第一卷 起势/第一卷 起势.md"))
            .unwrap()
            .contains("卷首语。")
    );
    assert_eq!(book.chapters.len(), 0);
    assert_eq!(
        fs::read_to_string(root.join("长夜/正文/第一卷 起势/第1章 初入.md")).unwrap(),
        "# 第1章 初入\n\n正文一。\n"
    );
    assert!(
        root.join("长夜/正文/第一卷 起势/第1章 初入 (2).md")
            .exists()
    );

    let toc = src.join("目录.txt");
    fs::write(
        &toc,
        "第1章 初入\n第2章 夜雨\n第1章 初入\n正文一。\n第2章 夜雨\n正文二。\n第三节课上，老师讲了很多。",
    )
    .unwrap();
    let toc_result = import_book_from_txt(&root, &toc, "目录").unwrap();
    let toc_book = toc_result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "目录")
        .unwrap();
    assert_eq!(toc_book.chapters.len(), 2);
    assert!(
        toc_book
            .chapters
            .iter()
            .all(|chapter| chapter.title != "第三节课上，老师讲了很多。")
    );
    let last = fs::read_to_string(root.join(&toc_book.chapters[1].rel_path)).unwrap();
    assert!(last.contains("第三节课上，老师讲了很多。"));
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
