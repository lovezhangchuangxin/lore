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

/// Chapter titles as the tree shows them, in display order.
fn titles(chapters: &[crate::model::ChapterSummary]) -> Vec<String> {
    chapters
        .iter()
        .map(|chapter| chapter.title.clone())
        .collect()
}

#[test]
fn txt_import_treats_volume_prefixed_chapter_lines_as_chapters() {
    let root = temp_vault("import-prefixed");
    let src = temp_vault("source-prefixed");
    let file = src.join("莽荒.txt");
    fs::write(
        &file,
        [
            "《莽荒》\n",
            "作者：某人\n",
            "第六卷 破茧成蝶 第一章 水府四殿\n",
            "正文一。\n",
            "第六卷 第二十一章 赤明九天第七重\n",
            "正文二。\n",
            "第六卷 破茧成蝶第八章 好宝贝啊！\n",
            "正文三。\n",
            "第十九卷 二十四章 七大法门\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "莽荒").unwrap();
    let book = &result.tree.books[0];

    // Every line names a chapter of volume six, not a volume of its own.
    assert_eq!(book.volumes.len(), 2);
    assert_eq!(book.volumes[0].name, "第六卷 破茧成蝶");
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec![
            "第一章 水府四殿",
            "第八章 好宝贝啊！",
            "第二十一章 赤明九天第七重"
        ]
    );
    assert_eq!(book.volumes[1].name, "第十九卷");
    assert_eq!(titles(&book.volumes[1].chapters), vec!["二十四章 七大法门"]);
    // Text before the first heading is still kept.
    assert_eq!(titles(&book.chapters), vec!["莽荒"]);
    assert_eq!(result.report.volumes, 2);
    assert_eq!(result.report.chapters, 5);
    assert!(result.report.warnings.is_empty());
    assert_eq!(
        fs::read_to_string(root.join("莽荒/正文/第六卷 破茧成蝶/第一章 水府四殿.md")).unwrap(),
        "# 第一章 水府四殿\n\n正文一。\n"
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_unprefixed_chapters_in_the_current_volume() {
    let root = temp_vault("import-current");
    let src = temp_vault("source-current");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第一章 开篇\n",
            "正文零。\n",
            "第一卷 起势\n",
            "卷首语。\n",
            "第1章 初入\n",
            "正文一。\n",
            "第二章 无前缀\n",
            "正文二。\n",
            "第6卷 远行 第二章 出发\n",
            "正文三。\n",
            "第六卷 第三章 到达\n",
            "正文四。\n",
            "第三章 仍在这一卷\n",
            "正文五。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];

    assert_eq!(titles(&book.chapters), vec!["第一章 开篇"]);
    assert_eq!(book.volumes.len(), 2);
    assert_eq!(book.volumes[0].name, "第一卷 起势");
    assert_eq!(
        titles(&book.volumes[0].chapters),
        // ASCII digits sort before Chinese numerals of the same value.
        vec!["第1章 初入", "第一卷 起势", "第二章 无前缀"]
    );
    // `第6卷` and `第六卷` are one volume, named by the designator seen first.
    assert_eq!(book.volumes[1].name, "第6卷 远行");
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec!["第二章 出发", "第三章 仍在这一卷", "第三章 到达"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_files_misplaced_chapters_without_switching_the_current_volume() {
    let root = temp_vault("import-misplaced");
    let src = temp_vault("source-misplaced");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第十四卷 回归大夏 第一章 归家\n",
            "正文一。\n",
            "第二十四卷 错名 第二十五章 安澶北山氏的老祖\n",
            "放错位置的正文。\n",
            "第2章 没有卷号\n",
            "正文二。\n",
            "第十四卷 第三章 归途\n",
            "正文三。\n",
            "第二十四卷 第四章 赤明九天图\n",
            "接得上的正文。\n",
            "第十四卷 第五章 出发\n",
            "正文五。\n",
            "第二十四卷 雾岩星主 第一章 离开三界\n",
            "正文四。\n",
            "第二十四卷 第二章 时空传送阵\n",
            "正文六。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];

    assert_eq!(book.chapters.len(), 0);
    assert_eq!(book.volumes.len(), 2);
    assert_eq!(book.volumes[0].name, "第十四卷 回归大夏");
    // A heading of another volume that goes on with the chapter numbers names
    // a chapter of the volume it sits in; the volume label is simply wrong.
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec![
            "第一章 归家",
            "第2章 没有卷号",
            "第三章 归途",
            "第四章 赤明九天图",
            "第五章 出发"
        ]
    );
    // The misplaced chapter is filed under the volume it names; the volume
    // takes its name from its own place in the book, not from the stray line.
    assert_eq!(book.volumes[1].name, "第二十四卷 雾岩星主");
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec![
            "第一章 离开三界",
            "第二章 时空传送阵",
            "第二十五章 安澶北山氏的老祖"
        ]
    );
    let kept =
        fs::read_to_string(root.join("长夜/正文/第十四卷 回归大夏/第四章 赤明九天图.md")).unwrap();
    assert_eq!(kept, "# 第四章 赤明九天图\n\n接得上的正文。\n");
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_infers_volumes_when_chapter_numbers_start_over() {
    let root = temp_vault("import-inferred");
    let src = temp_vault("source-inferred");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            // A table of contents repeats the first volume; it must not count as a volume.
            "第一章 地府\n",
            "第十八章 翼\n",
            "第一章 入城\n",
            "第二章 毙命\n",
            "第一章 地府\n",
            "正文一。\n",
            "第十八章 翼\n",
            "正文二。\n",
            "第一章 入城\n",
            "正文三。\n",
            "第二章 毙命\n",
            "正文四。\n",
            "第六卷 破茧成蝶 第一章 水府四殿\n",
            "正文五。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];

    assert_eq!(book.chapters.len(), 0);
    assert_eq!(result.report.volumes, 3);
    let names: Vec<&str> = book
        .volumes
        .iter()
        .map(|volume| volume.name.as_str())
        .collect();
    assert_eq!(names, vec!["第一卷", "第二卷", "第六卷 破茧成蝶"]);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一章 地府", "第十八章 翼"]
    );
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec!["第一章 入城", "第二章 毙命"]
    );
    assert_eq!(titles(&book.volumes[2].chapters), vec!["第一章 水府四殿"]);
    assert_eq!(result.report.warnings.len(), 1);
    assert!(result.report.warnings[0].contains("2 卷没有卷标题"));
    assert!(result.report.warnings[0].contains("第一卷、第二卷"));
    assert!(root.join("长夜/正文/第一卷/第十八章 翼.md").exists());

    // Arabic chapter numbers give Arabic volume numbers; a prologue stays outside.
    let arabic = src.join("数字.txt");
    fs::write(
        &arabic,
        "序章\n序章正文。\n第1章 甲\n正文。\n第二章 乙\n正文。\n第1章 丙\n正文。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &arabic, "数字").unwrap();
    let book = &result.tree.books[0];
    let names: Vec<&str> = book
        .volumes
        .iter()
        .map(|volume| volume.name.as_str())
        .collect();
    assert_eq!(names, vec!["第1卷", "第2卷"]);
    assert_eq!(titles(&book.chapters), vec!["序章"]);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第1章 甲", "第二章 乙"]
    );
    assert_eq!(titles(&book.volumes[1].chapters), vec!["第1章 丙"]);

    // A book that never starts over has no volumes.
    let flat = src.join("不分卷.txt");
    fs::write(
        &flat,
        "第1章 甲\n正文。\n第二章 乙\n正文。\n第三章 丙\n正文。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &flat, "不分卷").unwrap();
    let book = &result.tree.books[0];
    assert!(book.volumes.is_empty());
    assert_eq!(
        titles(&book.chapters),
        vec!["第1章 甲", "第二章 乙", "第三章 丙"]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_author_notes_that_start_with_a_volume_number() {
    let root = temp_vault("import-notes");
    let src = temp_vault("source-notes");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第一章 起点\n",
            "正文一。\n",
            "第五卷紫府修士结束，下一卷为第六卷‘破茧成蝶’。\n",
            "第八卷‘应龙卫’开始！\n",
            "第三卷，天神卷！\n",
            "第二卷 今天上架，求首订！\n",
            "第一卷 这是一个长得不像卷名的卷名哦真的太长了\n",
            "第三卷写完了，第四章明天发\n",
            "第一章.(未完待续。。)\n",
            "第二章 继续\n",
            "正文二。\n",
            "第三章 再会\n",
            "第三章  再会\n",
            "正文三。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    assert!(book.volumes.is_empty());
    // The repeated heading with no text of its own is dropped even though its
    // spacing differs from the one that carries the chapter.
    assert_eq!(
        titles(&book.chapters),
        vec!["第一章 起点", "第二章 继续", "第三章  再会"]
    );
    let body = fs::read_to_string(root.join(&book.chapters[0].rel_path)).unwrap();
    assert!(body.contains("第三卷，天神卷！"));
    assert!(body.contains("第二卷 今天上架，求首订！"));
    assert!(body.contains("第一章.(未完待续。。)"));
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_drops_update_notes_and_headings_repeated_after_the_chapter() {
    let root = temp_vault("import-repeats");
    let src = temp_vault("source-repeats");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第一卷 起势\n",
            "第一卷 第一章 初入\n",
            "正文一。\n",
            "第二章到~~~\n",
            "第一卷第二章 夜雨\n",
            "正文二。\n",
            "第一章到\n",
            "第一卷 第三章 再会\n",
            "正文三。\n",
            "第一卷第三章再会：\n",
            "\n",
            "第一卷 第四章 悬空\n",
            "第一卷 第五章 归来\n",
            "正文五。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec![
            "第一章 初入",
            "第二章 夜雨",
            "第三章 再会",
            "第四章 悬空",
            "第五章 归来"
        ]
    );
    let body = |title: &str| {
        let chapter = book.volumes[0]
            .chapters
            .iter()
            .find(|chapter| chapter.title == title)
            .unwrap();
        fs::read_to_string(root.join(&chapter.rel_path)).unwrap()
    };
    // The notes stay with the chapter they follow.
    assert!(body("第一章 初入").contains("第二章到~~~"));
    assert!(body("第二章 夜雨").contains("第一章到"));
    // An empty chapter is kept when nothing repeats its title.
    assert_eq!(body("第四章 悬空"), "# 第四章 悬空\n");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_a_mistyped_volume_designator_from_the_chapter_numbers() {
    let root = temp_vault("import-mistyped");
    let src = temp_vault("source-mistyped");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第十七卷 天神 第三章 父母的前生今世\n",
            "正文三。\n",
            "第十七卷 第四章 东流雪和柳河川\n",
            "正文四。\n",
            "第十七章 第五章 真灵\n",
            "正文五。\n",
            "第二十四章 雾岩星主 第六章 大幕拉开\n",
            "正文六。\n",
            "第十七卷 第七章 大军出动\n",
            "正文七。\n",
            "第十七卷 第八章 第三章的秘密\n",
            "正文八。\n",
            "第一章 第二章 回顾\n",
            "回顾。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec![
            "第一章 第二章 回顾",
            "第三章 父母的前生今世",
            "第四章 东流雪和柳河川",
            "第五章 真灵",
            "第六章 大幕拉开",
            "第七章 大军出动",
            "第八章 第三章的秘密",
        ]
    );
    for (title, body) in [("第五章 真灵", "正文五。"), ("第六章 大幕拉开", "正文六。")]
    {
        assert_eq!(
            fs::read_to_string(root.join(format!("长夜/正文/第十七卷 天神/{title}.md"))).unwrap(),
            format!("# {title}\n\n{body}\n")
        );
    }
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_names_a_volume_by_its_most_common_name() {
    let root = temp_vault("import-names");
    let src = temp_vault("source-names");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第七卷 安澶城 第一章 起风\n",
            "正文一。\n",
            "第七卷 安澶城 第二章 落雨\n",
            "正文二。\n",
            "第七卷 安澶郡 第三章 入城\n",
            "正文三。\n",
            "第四十五卷 梅花香（结局卷） 第一章 开天式\n",
            "正文四。\n",
            "第四十五卷 梅花香 第二章 玩偶\n",
            "正文五。\n",
            "第四十五卷 梅花香 第三章 大结局\n",
            "正文六。\n",
            "第三卷 甲 第一章 一\n",
            "正文七。\n",
            "第三卷 乙 第二章 二\n",
            "正文八。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    // The most common spelling names the volume; a tie keeps the first name.
    // The tree lists volumes by their number, not by where they appear.
    assert_eq!(
        book.volumes
            .iter()
            .map(|volume| volume.name.as_str())
            .collect::<Vec<_>>(),
        vec!["第三卷 甲", "第七卷 安澶城", "第四十五卷 梅花香"]
    );
    assert_eq!(result.report.volumes, 3);
    assert_eq!(result.report.chapters, 8);
    assert!(
        root.join("长夜/正文/第四十五卷 梅花香/第三章 大结局.md")
            .exists()
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_a_run_of_misplaced_chapters_under_the_volume_they_name() {
    let root = temp_vault("import-run");
    let src = temp_vault("source-run");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第十四卷 回归大夏 第一章 甲\n",
            "正文一。\n",
            "第十四卷 第二章 乙\n",
            "正文二。\n",
            "第二十四卷 雾岩星主 第十章 X\n",
            "正文十。\n",
            "第二十四卷 第十一章 Y\n",
            "正文十一。\n",
            "第十四卷 第三章 丙\n",
            "正文三。\n",
            "第十四卷 第二十四章 丁\n",
            "正文二十四。\n",
            "第三卷 别卷 第一章 庚\n",
            "正文庚。\n",
            "第二十四卷 第二十五章 戊\n",
            "正文戊。\n",
            "第十四卷 第二十六章 己\n",
            "正文己。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    // Each misplaced chapter goes on with its own volume's numbers, not with
    // the volume it sits in; the mistitled one after a stray chapter still
    // goes on with the volume it sits in.
    assert_eq!(book.volumes.len(), 3);
    assert_eq!(titles(&book.volumes[0].chapters), vec!["第一章 庚"]);
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec![
            "第一章 甲",
            "第二章 乙",
            "第三章 丙",
            "第二十四章 丁",
            "第二十五章 戊",
            "第二十六章 己"
        ]
    );
    assert_eq!(
        titles(&book.volumes[2].chapters),
        vec!["第十章 X", "第十一章 Y"]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_leaves_the_text_after_a_misplaced_volume_header_in_its_chapter() {
    let root = temp_vault("import-stray-header");
    let src = temp_vault("source-stray-header");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第十四卷 回归大夏 第一章 归家\n",
            "正文一。\n",
            "第二十四卷 雾岩星主\n",
            "这一段仍是第一章的正文。\n",
            "第十四卷 第二章 归途\n",
            "正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一章 归家", "第二章 归途"]
    );
    assert_eq!(
        fs::read_to_string(root.join("长夜/正文/第十四卷 回归大夏/第一章 归家.md")).unwrap(),
        "# 第一章 归家\n\n正文一。\n这一段仍是第一章的正文。\n"
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_does_not_let_a_table_of_contents_decide_the_volumes() {
    let root = temp_vault("import-toc");
    let src = temp_vault("source-toc");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第一卷 起势\n",
            "第一章 初入\n",
            "第二章 夜雨\n",
            "第二卷 远行\n",
            "第三章 归来\n",
            "第四章 再会\n",
            "\n",
            "第一章 初入\n",
            "正文一。\n",
            "第二章 夜雨\n",
            "正文二。\n",
            "第三章 归来\n",
            "正文三。\n",
            "第四章 再会\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    // The chapters after the table name no volume: without this rule they would
    // all follow the table's last volume header and the first volume would vanish.
    assert!(book.volumes.is_empty());
    assert_eq!(
        titles(&book.chapters),
        vec!["第一章 初入", "第二章 夜雨", "第三章 归来", "第四章 再会"]
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "开头的目录里列出了卷标题（第一卷 起势、第二卷 远行），但其后的章节没有写明卷号，没有按这些卷分卷。"
        ]
    );

    // Only the table's headers are left out; the book's own still divide it.
    let own = src.join("自带卷标题.txt");
    fs::write(
        &own,
        [
            "第一卷 起势\n",
            "第一章 初入\n",
            "第二章 夜雨\n",
            "第一卷 起势\n",
            "卷首语。\n",
            "第一章 初入\n",
            "正文一。\n",
            "第二章 夜雨\n",
            "正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &own, "自带卷标题").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "自带卷标题")
        .unwrap();
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(book.volumes[0].name, "第一卷 起势");
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一卷 起势", "第一章 初入", "第二章 夜雨"]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_gives_a_volume_its_longest_stretch_when_it_appears_twice() {
    let root = temp_vault("import-twice");
    let src = temp_vault("source-twice");
    let file = src.join("长夜.txt");
    fs::write(
        &file,
        [
            "第一卷 甲 第一章 一\n",
            "正文一。\n",
            "第一卷 第二章 二\n",
            "正文二。\n",
            "第一卷 第三章 三\n",
            "正文三。\n",
            "第二卷 乙 第一章 四\n",
            "正文四。\n",
            "第二卷 乙 第二章 五\n",
            "正文五。\n",
            "第6章 没有卷号\n",
            "正文无。\n",
            "第三卷 丙 第一章 六\n",
            "正文六。\n",
            "第三卷 丙 第二章 七\n",
            "正文七。\n",
            "第三卷 丙 第三章 八\n",
            "正文八。\n",
            "第三卷 丙 第四章 九\n",
            "正文九。\n",
            "第二卷 乙 第三章 十\n",
            "正文十。\n",
            "第二卷 乙 第四章 十一\n",
            "正文十一。\n",
            "第二卷 乙 第五章 十二\n",
            "正文十二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "长夜").unwrap();
    let book = &result.tree.books[0];
    // Too long to be a slip between two stretches of the same volume, the two
    // chapters are still the shorter stretch of their volume: they are filed
    // under it without making chapters without a prefix follow them.
    assert_eq!(book.volumes.len(), 3);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一章 一", "第二章 二", "第三章 三", "第6章 没有卷号"]
    );
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec![
            "第一章 四",
            "第二章 五",
            "第三章 十",
            "第四章 十一",
            "第五章 十二"
        ]
    );
    assert_eq!(
        titles(&book.volumes[2].chapters),
        vec!["第一章 六", "第二章 七", "第三章 八", "第四章 九"]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
