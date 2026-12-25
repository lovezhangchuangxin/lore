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
    // Chapter 8 comes after chapter 21 in the file, as written.
    assert_eq!(
        result.report.warnings,
        vec![
            "有 1 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“第八章 好宝贝啊！”。"
        ]
    );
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
        "序章\n序章正文。\n第1章 甲\n正文。\n第二章 乙\n正文。\n第1章 丙\n正文。\n第2章 丁\n正文。\n",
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
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec!["第1章 丙", "第2章 丁"]
    );

    // A number that falls back once and is not carried on is a misnumbered
    // chapter, not a volume: the book stays undivided.
    let slips = src.join("重号.txt");
    fs::write(
        &slips,
        "第1章 甲\n正文。\n第2章 乙\n正文。\n第3章 丙\n正文。\n第2章 丁\n正文。\n第4章 戊\n正文。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &slips, "重号").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "重号")
        .unwrap();
    assert!(book.volumes.is_empty());
    let mut names = titles(&book.chapters);
    names.sort();
    let mut expected = vec!["第1章 甲", "第2章 乙", "第3章 丙", "第2章 丁", "第4章 戊"];
    expected.sort();
    assert_eq!(names, expected);
    assert!(result.report.warnings.is_empty());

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

/// Chapters directly under `正文/`, as `title | body` in tree order.
fn loose(root: &std::path::Path, book: &str) -> Vec<(String, String)> {
    let tree = scan_vault(root).unwrap();
    let book = tree
        .books
        .iter()
        .find(|summary| summary.rel_path == book)
        .unwrap();
    book.chapters
        .iter()
        .map(|chapter| {
            (
                chapter.title.clone(),
                fs::read_to_string(root.join(&chapter.rel_path)).unwrap(),
            )
        })
        .collect()
}

#[test]
fn txt_import_finds_headings_by_their_chapter_number() {
    let root = temp_vault("import-by-number");
    let src = temp_vault("source-by-number");

    // Headings that break the form rules, and one glued to the paragraph before it.
    let file = src.join("天黑.txt");
    fs::write(
        &file,
        [
            "书头广告\n",
            "第1章你是谁？\n",
            "　　灯油灌口。\n",
            "　　罗彬绞尽脑汁的思第2章再悟\n",
            "　　这里是浮龟山。\n",
            "　　他救了第三章到来！\n",
            "　　第三章的正文。\n",
            "第二章到。！第四章荒庐\n",
            "　　第四章的正文。\n",
            "　　第251章三更，求月票冲起\n",
            "第252章 美丽的对手\n",
            "　　正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "天黑").unwrap();
    let book = &result.tree.books[0];
    assert!(book.volumes.is_empty());
    let chapters = loose(&root, "天黑");
    let shown: Vec<(&str, &str)> = chapters
        .iter()
        .map(|(title, body)| (title.as_str(), body.as_str()))
        .collect();
    assert_eq!(
        shown,
        vec![
            ("天黑", "# 天黑\n\n书头广告\n"),
            (
                "第1章 你是谁？",
                "# 第1章 你是谁？\n\n灯油灌口。\n罗彬绞尽脑汁的思\n"
            ),
            ("第2章 再悟", "# 第2章 再悟\n\n这里是浮龟山。\n他救了\n"),
            (
                "第三章 到来！",
                "# 第三章 到来！\n\n第三章的正文。\n第二章到。！\n"
            ),
            (
                "第四章 荒庐",
                "# 第四章 荒庐\n\n第四章的正文。\n第251章三更，求月票冲起\n"
            ),
            ("第252章 美丽的对手", "# 第252章 美丽的对手\n\n正文。\n"),
        ]
    );
    assert_eq!(result.report.chapters, 6);
    assert_eq!(
        result.report.warnings,
        vec!["有 3 个章节标题粘在上一段末尾，已拆开。"]
    );

    // A note that carries the number of the chapter after it is prose when no chapter is under it.
    let file = src.join("求票.txt");
    fs::write(
        &file,
        "第一章 开始\n正文一。\n第二章求票，今天没了\n第二章 真的来了\n正文二。\n",
    )
    .unwrap();
    import_book_from_txt(&root, &file, "求票").unwrap();
    assert_eq!(
        loose(&root, "求票"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n正文一。\n第二章求票，今天没了\n".to_string()
            ),
            (
                "第二章 真的来了".to_string(),
                "# 第二章 真的来了\n\n正文二。\n".to_string()
            ),
        ]
    );

    // A heading found by its number keeps the separator it was written with.
    let file = src.join("空格.txt");
    fs::write(
        &file,
        "第三章 开始\n正文一。\n他走了第四章 归来！\n正文二。\n",
    )
    .unwrap();
    import_book_from_txt(&root, &file, "空格").unwrap();
    assert_eq!(
        loose(&root, "空格"),
        vec![
            (
                "第三章 开始".to_string(),
                "# 第三章 开始\n\n正文一。\n他走了\n".to_string()
            ),
            (
                "第四章 归来！".to_string(),
                "# 第四章 归来！\n\n正文二。\n".to_string()
            ),
        ]
    );

    // Up to three chapters may be missing; a heading further ahead is not read.
    let file = src.join("缺章.txt");
    fs::write(
        &file,
        [
            "第10章 甲\n正文。\n",
            "　　一句话第13章丙\n正文十三。\n",
            "　　一句话第18章戊\n正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    import_book_from_txt(&root, &file, "缺章").unwrap();
    assert_eq!(
        loose(&root, "缺章"),
        vec![
            (
                "第10章 甲".to_string(),
                "# 第10章 甲\n\n正文。\n一句话\n".to_string()
            ),
            (
                "第13章 丙".to_string(),
                "# 第13章 丙\n\n正文十三。\n一句话第18章戊\n正文。\n".to_string()
            ),
        ]
    );

    // A chapter in parts repeats its number.
    let file = src.join("上下.txt");
    fs::write(
        &file,
        [
            "第225章 甲\n正文。\n",
            "第226章上救精忍！\n正文。\n",
            "第226章下又见管家！\n正文。\n",
            "第227章 再见\n正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    import_book_from_txt(&root, &file, "上下").unwrap();
    assert_eq!(
        loose(&root, "上下")
            .iter()
            .map(|(title, _)| title.as_str())
            .collect::<Vec<_>>(),
        vec![
            "第225章 甲",
            "第226章 上救精忍！",
            "第226章 下又见管家！",
            "第227章 再见"
        ]
    );

    // A heading found by its number joins the volume it sits in.
    let file = src.join("卷内.txt");
    fs::write(
        &file,
        "第一卷 起势\n第1章 甲\n正文。\n第2章乙，丙。\n正文。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "卷内").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "卷内")
        .unwrap();
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第1章 甲", "第2章 乙，丙。"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_the_first_chapters_of_a_book_that_lost_its_volume_headers() {
    let root = temp_vault("import-restart");
    let src = temp_vault("source-restart");
    let file = src.join("修炼.txt");
    fs::write(
        &file,
        [
            "第2981章隐居村中的高人\n预告。\n",
            "第1章惩罚！\n正文一。\n",
            "第2章再来！\n正文二。\n",
            "第3章又来！\n正文三。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "修炼").unwrap();
    let book = &result.tree.books[0];
    // The notice at the top is one chapter outside every volume, not a volume of its own.
    assert!(book.volumes.is_empty());
    assert_eq!(
        titles(&book.chapters),
        vec![
            "第1章 惩罚！",
            "第2章 再来！",
            "第3章 又来！",
            "第2981章 隐居村中的高人"
        ]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_joins_a_title_written_on_the_line_after_its_chapter_number() {
    let root = temp_vault("import-two-lines");
    let src = temp_vault("source-two-lines");
    let file = src.join("戏神.txt");
    fs::write(
        &file,
        [
            "　　第514章\n",
            "　　\u{200B}别无选择的前进\n",
            "　　夜雨绵绵。\n",
            "　　冷漠凝视二第515章回家的路\n",
            "　　第515章\n",
            "　　回家的路\n",
            "　　正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "戏神").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(
        titles(&book.chapters),
        vec!["第514章 别无选择的前进", "第515章 回家的路"]
    );
    // The glued copy of the next heading stays in the text as it was written.
    assert_eq!(
        loose(&root, "戏神"),
        vec![
            (
                "第514章 别无选择的前进".to_string(),
                "# 第514章 别无选择的前进\n\n夜雨绵绵。\n冷漠凝视二第515章回家的路\n".to_string()
            ),
            (
                "第515章 回家的路".to_string(),
                "# 第515章 回家的路\n\n正文。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 2 个章节标题分两行写，已合并。"]
    );

    // Chapter numbers followed by ordinary prose are left alone.
    let file = src.join("短句.txt");
    fs::write(&file, "第一章\n“你好。”\n第二章\n天黑了，请点灯。\n").unwrap();
    let result = import_book_from_txt(&root, &file, "短句").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "短句")
        .unwrap();
    assert_eq!(titles(&book.chapters), vec!["第一章", "第二章"]);
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_more_heading_forms() {
    let root = temp_vault("import-forms");
    let src = temp_vault("source-forms");
    let file = src.join("形态.txt");
    fs::write(
        &file,
        [
            "【第一章 初入】\n正文一。\n",
            "（第二章）归来\n正文二。\n",
            "=====第三章 再会=====\n正文三。\n",
            "《第四章》夜雨\n正文四。\n",
            "【书名】【作者】第5章 横幅\n正文五。\n",
            "正文 第六章 悬空\n正文六。\n",
            "第 7 章 数字\n正文七。\n",
            "第捌章 大写\n正文八。\n",
            "第九章：冒号\n正文九。\n",
            // Measure words in prose are not headings.
            "第一回合他赢了\n第一节课下了\n",
            "终章 大团圆\n终章正文。\n",
            "尾声。\n尾声正文。\n",
            "序章，神秘的女婴。\n序章正文。\n",
            "番外（上）\n番外正文。\n",
            "Chapter 1 The Beginning\nText one.\n",
            "Prologue\nPrologue text.\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "形态").unwrap();
    let book = &result.tree.books[0];
    assert!(book.volumes.is_empty());
    let chapters = loose(&root, "形态");
    let mut names: Vec<&str> = chapters.iter().map(|(title, _)| title.as_str()).collect();
    names.sort();
    let mut expected = vec![
        "第一章 初入",
        "第二章 归来",
        "第三章 再会",
        "第四章 夜雨",
        "第5章 横幅",
        "第六章 悬空",
        "第7章 数字",
        "第八章 大写",
        "第九章：冒号",
        "终章 大团圆",
        "尾声。",
        "序章，神秘的女婴。",
        "番外（上）",
        "Chapter 1 The Beginning",
        "Prologue",
    ];
    expected.sort();
    assert_eq!(names, expected);
    let body = |title: &str| &chapters.iter().find(|(name, _)| name == title).unwrap().1;
    assert_eq!(
        body("第九章：冒号"),
        "# 第九章：冒号\n\n正文九。\n第一回合他赢了\n第一节课下了\n"
    );
    assert_eq!(body("Prologue"), "# Prologue\n\nPrologue text.\n");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_more_volume_forms() {
    let root = temp_vault("import-volume-forms");
    let src = temp_vault("source-volume-forms");
    let file = src.join("诡秘.txt");
    fs::write(
        &file,
        [
            "内容简介\n第一部 小丑\n",
            "第一章 绯红\n正文一。\n",
            "第一部总结\n正文。\n",
            "第二部 无面人\n第一章 希望之地\n正文二。\n",
            "卷三 轮回\n第一章 又来\n正文三。\n",
            "上卷\n卷首。\n第二章 上卷\n正文四。\n",
            "第二卷 (完)\n留在正文里。\n",
            "第一部分讲完了\n第二部手机\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "诡秘").unwrap();
    let book = &result.tree.books[0];
    let names: Vec<&str> = book
        .volumes
        .iter()
        .map(|volume| volume.name.as_str())
        .collect();
    // The tree lists volumes and chapters in display order.
    assert_eq!(
        names,
        vec!["上卷", "卷三 轮回", "第一部 小丑", "第二部 无面人"]
    );
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["上卷", "第二章 上卷"]
    );
    assert_eq!(titles(&book.volumes[2].chapters), vec!["第一章 绯红"]);
    assert_eq!(titles(&book.volumes[1].chapters), vec!["第一章 又来"]);
    assert_eq!(titles(&book.volumes[3].chapters), vec!["第一章 希望之地"]);
    assert_eq!(
        loose(&root, "诡秘"),
        vec![("诡秘".to_string(), "# 诡秘\n\n内容简介\n".to_string())]
    );
    assert_eq!(
        fs::read_to_string(root.join("诡秘/正文/第一部 小丑/第一章 绯红.md")).unwrap(),
        "# 第一章 绯红\n\n正文一。\n第一部总结\n正文。\n"
    );
    let last = fs::read_to_string(root.join("诡秘/正文/上卷/第二章 上卷.md")).unwrap();
    assert_eq!(
        last,
        "# 第二章 上卷\n\n正文四。\n第二卷 (完)\n留在正文里。\n第一部分讲完了\n第二部手机\n"
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_stores_each_paragraph_on_its_own_line_without_indentation() {
    let root = temp_vault("import-body");
    let src = temp_vault("source-body");
    let file = src.join("缩进.txt");
    fs::write(
        &file,
        "第一章　开始\n　　第一段。  \n　　第二段。\n\n　　第三段。\n　\u{200B}零宽开头的段。\n第二章 结束\n\n　　正文二。\n",
    )
    .unwrap();
    import_book_from_txt(&root, &file, "缩进").unwrap();
    assert_eq!(
        loose(&root, "缩进"),
        vec![
            (
                "第一章　开始".to_string(),
                "# 第一章　开始\n\n第一段。\n第二段。\n第三段。\n零宽开头的段。\n".to_string()
            ),
            (
                "第二章 结束".to_string(),
                "# 第二章 结束\n\n正文二。\n".to_string()
            ),
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_drops_table_of_contents_entries_that_carry_a_page_number() {
    let root = temp_vault("import-toc-pages");
    let src = temp_vault("source-toc-pages");
    let file = src.join("目录.txt");
    fs::write(
        &file,
        "目录\n第一章 初入………………1\n第二章 夜雨………………2\n第一章 初入\n正文一。\n第二章 夜雨\n正文二。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "目录").unwrap();
    let book = &result.tree.books[0];
    assert_eq!(
        titles(&book.chapters),
        vec!["目录", "第一章 初入", "第二章 夜雨"]
    );
    assert!(result.report.warnings.is_empty());

    // A page number after a space, without dot leaders.
    let file = src.join("目录2.txt");
    fs::write(
        &file,
        "第一章 初入 1\n第二章 夜雨 2\n\n第一章 初入\n正文一。\n第二章 夜雨\n正文二。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "目录2").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "目录2")
        .unwrap();
    assert!(book.volumes.is_empty());
    assert_eq!(titles(&book.chapters), vec!["第一章 初入", "第二章 夜雨"]);
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_a_sentence_after_a_special_word_as_text_unless_a_chapter_follows() {
    let root = temp_vault("import-blurb");
    let src = temp_vault("source-blurb");
    let file = src.join("简介.txt");
    fs::write(
        &file,
        [
            "《长夜》\n",
            "作者：某人\n",
            "简介：这是一个很长的故事。\n",
            "\n",
            "楔子：风起。\n",
            "第一章 初入\n",
            "正文一。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "简介").unwrap();
    assert!(result.report.warnings.is_empty());
    assert_eq!(
        loose(&root, "简介"),
        vec![
            (
                "第一章 初入".to_string(),
                "# 第一章 初入\n\n正文一。\n".to_string()
            ),
            (
                "简介".to_string(),
                "# 简介\n\n《长夜》\n作者：某人\n简介：这是一个很长的故事。\n楔子：风起。\n"
                    .to_string()
            ),
        ]
    );

    // With text of its own it is a chapter, as the same words are when a book
    // prints them as a title.
    let file = src.join("简介2.txt");
    fs::write(
        &file,
        [
            "简介：这是一个很长的故事。\n",
            "讲的是一个很长的故事。\n",
            "序章，神秘的女婴。\n",
            "序章正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "简介2").unwrap();
    assert_eq!(
        loose(&root, "简介2"),
        vec![
            (
                "序章，神秘的女婴。".to_string(),
                "# 序章，神秘的女婴。\n\n序章正文。\n".to_string()
            ),
            (
                "简介：这是一个很长的故事。".to_string(),
                "# 简介：这是一个很长的故事。\n\n讲的是一个很长的故事。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reports_when_the_split_looks_incomplete() {
    let root = temp_vault("import-notes");
    let src = temp_vault("source-notes");
    // One chapter far longer than web novels write.
    let long: String = "正文。\n".repeat(20_000);
    let file = src.join("超长.txt");
    fs::write(&file, format!("第一章 开始\n{long}")).unwrap();
    let result = import_book_from_txt(&root, &file, "超长").unwrap();
    assert_eq!(
        result.report.warnings,
        vec!["最长的一章约 6 万字，可能还有没识别出的章节标题。"]
    );

    // Headings that look like the chapters after the one they sit in, but were not split off.
    let file = src.join("残留.txt");
    fs::write(
        &file,
        format!(
            "第一章 开始\n正文。\n第二章{}\n正文。\n第三章{}\n正文。\n",
            "很长".repeat(24),
            "很长".repeat(24)
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "残留").unwrap();
    let example: String = format!("第二章{}", "很长".repeat(24))
        .chars()
        .take(30)
        .collect();
    assert_eq!(
        result.report.warnings,
        vec![format!(
            "正文里还有 2 行像后面几章的标题，按正文保留，例如“{example}”。"
        )]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_copes_with_brackets_left_open_in_the_text() {
    let root = temp_vault("import-open-bracket");
    let src = temp_vault("source-open-bracket");
    // More opening than closing brackets in a line: a quote that runs on, a
    // smiley, a bracket lost in the download.
    let file = src.join("括号.txt");
    fs::write(
        &file,
        [
            "第一章 开始\n",
            "　　他说（然后停住了。\n",
            "　　“《长夜》（（（……\n",
            "第二章（续） 归来\n",
            "　　正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "括号").unwrap();
    assert_eq!(
        loose(&root, "括号"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n他说（然后停住了。\n“《长夜》（（（……\n".to_string()
            ),
            (
                "第二章（续） 归来".to_string(),
                "# 第二章（续） 归来\n\n正文二。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_headings_the_way_downloaded_novels_print_them() {
    let root = temp_vault("import-downloads");
    let src = temp_vault("source-downloads");

    // Two headings glued behind a paragraph: the first chapter has no text of its own.
    let file = src.join("双粘.txt");
    fs::write(
        &file,
        [
            "第125章 甲\n正文五。\n",
            "　　段落末尾第126章众妙之门，第127章玄黄\n正文七。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "双粘").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "双粘")
        .unwrap();
    assert_eq!(
        titles(&book.chapters),
        vec!["第125章 甲", "第126章 众妙之门", "第127章 玄黄"]
    );
    assert_eq!(
        fs::read_to_string(root.join("双粘/正文/第127章 玄黄.md")).unwrap(),
        "# 第127章 玄黄\n\n正文七。\n"
    );

    // A note in front of the real heading names a chapter of its own.
    let file = src.join("遮天.txt");
    fs::write(
        &file,
        [
            "第八十五章 危机来临\n正文五。\n",
            "　　第三章 完第八十六章生死险境\n正文六。\n",
            "第八十七章 相逢\n正文七。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "遮天")
        .unwrap();
    assert_eq!(
        titles(&book.chapters),
        vec![
            "第八十五章 危机来临",
            "第八十六章 生死险境",
            "第八十七章 相逢"
        ]
    );

    // Sentences that count rounds read like a volume starting over.
    let file = src.join("完美.txt");
    fs::write(
        &file,
        [
            "第957章 甲\n正文。\n",
            "　　第三回，石昊闭关，周围火光滔天，化成山河。\n",
            "　　一次又一次中断，在途中，他吞食圣药。\n",
            "　　第四回、第五回……\n",
            "　　一直到第九回，石昊已经死去九次了。\n",
            "第958章 败\n正文八。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "完美").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "完美")
        .unwrap();
    assert!(book.volumes.is_empty());
    assert_eq!(titles(&book.chapters), vec!["第957章 甲", "第958章 败"]);
    let body = fs::read_to_string(root.join("完美/正文/第957章 甲.md")).unwrap();
    assert!(body.contains("第三回，石昊闭关"));
    assert!(body.contains("第四回、第五回……"));
    assert!(result.report.warnings.is_empty());

    // A title in quotes that ends in a full stop is still a title, and a
    // notice of where a stretch of chapters ends is not a chapter.
    let file = src.join("遮天2.txt");
    fs::write(
        &file,
        [
            "第36章 甲\n正文六。\n",
            "　　“我是邪祟，别信我的话第37章开始，中途，最后，信息！\n",
            "　　正文七。\n",
            "　　罗彬却搓了搓胳膊第38章“能影响山的人，会被猎取。”\n",
            "　　正文八。\n",
            "　　第一千二百零六章域外落幕\n",
            "　　第一千二百零六章域外落幕，到第一千二百零七章大敌遍地\n",
            "　　晚霞洒落。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天2").unwrap();
    assert_eq!(
        loose(&root, "遮天2"),
        vec![
            (
                "第36章 甲".to_string(),
                "# 第36章 甲\n\n正文六。\n“我是邪祟，别信我的话\n".to_string()
            ),
            (
                "第37章 开始，中途，最后，信息！".to_string(),
                "# 第37章 开始，中途，最后，信息！\n\n正文七。\n罗彬却搓了搓胳膊\n".to_string()
            ),
            (
                "第38章 “能影响山的人，会被猎取。”".to_string(),
                "# 第38章 “能影响山的人，会被猎取。”\n\n正文八。\n".to_string()
            ),
            (
                "第一千二百零六章 域外落幕".to_string(),
                "# 第一千二百零六章 域外落幕\n\n第一千二百零六章域外落幕，到第一千二百零七章大敌遍地\n晚霞洒落。\n"
                    .to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 2 个章节标题粘在上一段末尾，已拆开。"]
    );

    // A note that announces chapters, with the real heading behind it.
    let file = src.join("遮天3.txt");
    fs::write(
        &file,
        concat!(
            "第442章 扑朔迷离\n正文九。\n",
            "　　第二章到了，第三章会很晚，大家明天早上看第四百四十三章狠人传承者\n",
            "　　正文十。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天3").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "遮天3")
        .unwrap();
    assert!(book.volumes.is_empty());
    let mut names = titles(&book.chapters);
    names.sort();
    assert_eq!(names, vec!["第442章 扑朔迷离", "第四百四十三章 狠人传承者"]);
    let body = |title: &str| {
        let chapter = book
            .chapters
            .iter()
            .find(|chapter| chapter.title == title)
            .unwrap();
        fs::read_to_string(root.join(&chapter.rel_path)).unwrap()
    };
    assert_eq!(
        body("第442章 扑朔迷离"),
        "# 第442章 扑朔迷离\n\n正文九。\n第二章到了，第三章会很晚，大家明天早上看\n"
    );
    assert_eq!(
        body("第四百四十三章 狠人传承者"),
        "# 第四百四十三章 狠人传承者\n\n正文十。\n"
    );

    // A chapter listed out of order, and notes to readers at a paragraph's end.
    let file = src.join("阳神.txt");
    fs::write(
        &file,
        [
            "第236章 炼化雷劫高手\n",
            "正文。\n",
            "第237章炼化雷劫高手！下\n",
            "　　?阳神\n",
            "　　第二百三十五章法力大进。\n",
            "　　真空大手印。\n",
            "　　番茄傍晚六点会更新第238章。\n",
            "　　第二章到，第三章很快就好。二十分钟内。r1152\n",
            "　　s\n",
            "第238章 大结局\n",
            "正文。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "阳神").unwrap();
    assert_eq!(
        loose(&root, "阳神"),
        vec![
            // Display order: 第二百… sorts before 第236….
            (
                "第二百三十五章 法力大进。".to_string(),
                "# 第二百三十五章 法力大进。\n\n真空大手印。\n番茄傍晚六点会更新第238章。\n\
                 第二章到，第三章很快就好。二十分钟内。r1152\ns\n"
                    .to_string()
            ),
            (
                "第236章 炼化雷劫高手".to_string(),
                "# 第236章 炼化雷劫高手\n\n正文。\n".to_string()
            ),
            (
                "第237章 炼化雷劫高手！下".to_string(),
                "# 第237章 炼化雷劫高手！下\n\n?阳神\n".to_string()
            ),
            (
                "第238章 大结局".to_string(),
                "# 第238章 大结局\n\n正文。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "有 1 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“第二百三十五章 法力大进。”。"
        ]
    );

    // A site prints the title of the chapter after next right behind every
    // heading; the text under the pair is the first chapter's.
    let file = src.join("苟在初圣.txt");
    fs::write(
        &file,
        [
            "第296章 真是一群剑种啊！\n",
            "正文零。\n",
            "第297章赶海李氏（第四更补！）\n",
            "第299章长曜宝光洞天\n",
            "正文一。\n",
            "第298章越级偷袭，所向披靡！\n",
            "第300章惊悚一幕，再遇昂霄！\n",
            "【长曜宝光洞天】\n",
            "正文二。\n",
            "第299章长曜宝光洞天\n",
            "第301章人在剑阁心初圣\n",
            "正文三。\n",
            "第300章惊悚一幕，再遇昂霄！\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "苟在初圣").unwrap();
    assert_eq!(
        loose(&root, "苟在初圣"),
        vec![
            (
                "第296章 真是一群剑种啊！".to_string(),
                "# 第296章 真是一群剑种啊！\n\n正文零。\n".to_string()
            ),
            (
                "第297章 赶海李氏（第四更补！）".to_string(),
                "# 第297章 赶海李氏（第四更补！）\n\n第299章长曜宝光洞天\n正文一。\n".to_string()
            ),
            (
                "第298章 越级偷袭，所向披靡！".to_string(),
                "# 第298章 越级偷袭，所向披靡！\n\n第300章惊悚一幕，再遇昂霄！\n\
                 【长曜宝光洞天】\n正文二。\n"
                    .to_string()
            ),
            (
                "第299章 长曜宝光洞天".to_string(),
                "# 第299章 长曜宝光洞天\n\n第301章人在剑阁心初圣\n正文三。\n".to_string()
            ),
            (
                "第300章 惊悚一幕，再遇昂霄！".to_string(),
                "# 第300章 惊悚一幕，再遇昂霄！\n\n正文四。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["正文里还有 3 行像后面几章的标题，按正文保留，例如“第299章长曜宝光洞天”。"]
    );

    // A chapter without text and then one whose number skips: the heading
    // after the text goes on from the second, so the text is its chapter.
    let file = src.join("空章.txt");
    fs::write(
        &file,
        [
            "第18章铺垫\n",
            "正文零。\n",
            "第19章只有标题\n",
            "第21章跳了一章\n",
            "正文甲。\n",
            "第22章继续\n",
            "正文乙。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "空章").unwrap();
    assert_eq!(
        loose(&root, "空章"),
        vec![
            (
                "第18章 铺垫".to_string(),
                "# 第18章 铺垫\n\n正文零。\n".to_string()
            ),
            (
                "第19章 只有标题".to_string(),
                "# 第19章 只有标题\n".to_string()
            ),
            (
                "第21章 跳了一章".to_string(),
                "# 第21章 跳了一章\n\n正文甲。\n".to_string()
            ),
            (
                "第22章 继续".to_string(),
                "# 第22章 继续\n\n正文乙。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 1 章只有标题没有正文，例如“第19章 只有标题”。"]
    );

    // `&nbsp;` between the words of a title, and the same heading repeated under it.
    let file = src.join("阳神2.txt");
    fs::write(
        &file,
        [
            "第107章剑中有神！\n正文。\n",
            "第108章围剿赵妃蓉&nbsp;&nbsp;上\n",
            "　　第108章围剿赵妃蓉上\n",
            "　　正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "阳神2").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "阳神2")
        .unwrap();
    assert_eq!(
        titles(&book.chapters),
        vec!["第107章 剑中有神！", "第108章 围剿赵妃蓉上"]
    );
    assert!(result.report.warnings.is_empty());

    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_the_text_under_the_right_heading_when_a_site_prints_later_titles() {
    let root = temp_vault("import-site-lines");
    let src = temp_vault("source-site-lines");

    // The site's leftover line names the next chapter, not the one after next.
    let file = src.join("下一章.txt");
    fs::write(
        &file,
        [
            "第283章 万劫不复我亦往！\n",
            "第284章果位坠落！\n",
            "正文一。\n",
            "第284章 果位坠落！\n",
            "第285章好一场盛宴！\n",
            "正文二。\n",
            "第285章 好一场盛宴！\n",
            "第286章飞雪的算计！\n",
            "正文三。\n",
            "第286章 飞雪的算计！\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "下一章").unwrap();
    assert_eq!(
        loose(&root, "下一章"),
        vec![
            (
                "第283章 万劫不复我亦往！".to_string(),
                "# 第283章 万劫不复我亦往！\n\n第284章果位坠落！\n正文一。\n".to_string()
            ),
            (
                "第284章 果位坠落！".to_string(),
                "# 第284章 果位坠落！\n\n第285章好一场盛宴！\n正文二。\n".to_string()
            ),
            (
                "第285章 好一场盛宴！".to_string(),
                "# 第285章 好一场盛宴！\n\n第286章飞雪的算计！\n正文三。\n".to_string()
            ),
            (
                "第286章 飞雪的算计！".to_string(),
                "# 第286章 飞雪的算计！\n\n正文四。\n".to_string()
            ),
        ]
    );
    // Each leftover line repeats the heading of the chapter after it, so the
    // report has nothing to say: no heading was left unsplit.
    assert!(result.report.warnings.is_empty());

    // A chapter out of order and a repeated one put the numbers out of step;
    // the headings find their own text again once the chapters run in order.
    // Where the download itself lacks chapter 285, its text goes under the
    // later number, as the headings alone cannot tell.
    let file = src.join("乱序.txt");
    fs::write(
        &file,
        [
            "第283章 万劫不复我亦往！\n",
            "正文零。\n",
            "第284章果位坠落！\n",
            "第285章好一场盛宴！\n",
            "正文甲。\n",
            "第286章昂霄入局！\n",
            "正文乙。\n",
            "第285章好一场盛宴！\n",
            "第287章飞雪的算计！\n",
            "正文丙。\n",
            "第286章昂霄入局！\n",
            "第288章吃屎去吧！\n",
            "正文丁。\n",
            "第287章飞雪的算计！\n",
            "第289章第十世，入剑阁！\n",
            "正文戊。\n",
            "第288章吃屎去吧！\n",
            "第290章云家姐妹花\n",
            "正文己。\n",
            "第289章第十世，入剑阁！\n",
            "正文庚。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "乱序").unwrap();
    // Sorted by title and text, as a title stored twice has no order of its own.
    let mut chapters = loose(&root, "乱序");
    chapters.sort();
    assert_eq!(
        chapters,
        vec![
            (
                "第283章 万劫不复我亦往！".to_string(),
                "# 第283章 万劫不复我亦往！\n\n正文零。\n".to_string()
            ),
            (
                "第284章 果位坠落！".to_string(),
                "# 第284章 果位坠落！\n".to_string()
            ),
            (
                "第285章 好一场盛宴！".to_string(),
                "# 第285章 好一场盛宴！\n\n正文甲。\n".to_string()
            ),
            (
                "第285章 好一场盛宴！".to_string(),
                "# 第285章 好一场盛宴！\n\n第287章飞雪的算计！\n正文丙。\n".to_string()
            ),
            (
                "第286章 昂霄入局！".to_string(),
                "# 第286章 昂霄入局！\n\n正文乙。\n".to_string()
            ),
            (
                "第286章 昂霄入局！".to_string(),
                "# 第286章 昂霄入局！\n\n第288章吃屎去吧！\n正文丁。\n".to_string()
            ),
            (
                "第287章 飞雪的算计！".to_string(),
                "# 第287章 飞雪的算计！\n\n第289章第十世，入剑阁！\n正文戊。\n".to_string()
            ),
            (
                "第288章 吃屎去吧！".to_string(),
                "# 第288章 吃屎去吧！\n\n第290章云家姐妹花\n正文己。\n".to_string()
            ),
            (
                "第289章 第十世，入剑阁！".to_string(),
                "# 第289章 第十世，入剑阁！\n\n正文庚。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "正文里还有 4 行像后面几章的标题，按正文保留，例如“第287章飞雪的算计！”。",
            "有 1 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“第285章 好一场盛宴！”。",
            "有 1 章只有标题没有正文，例如“第284章 果位坠落！”。",
        ]
    );

    // A site repeats a chapter's title in front of its notice of the chapter
    // after; both stay at the end of the chapter as text.
    let file = src.join("遮天.txt");
    fs::write(
        &file,
        [
            "第一千二百六十一章 道之源\n",
            "正文零。\n",
            "第一千二百六十二章天地不认可\n",
            "正文一。\n",
            "第一千二百六十二章天地不认可\n",
            "第一千二百六十二章天地不认可，到第一千二百六十三章道源洗脚\n",
            "第一千二百六十三章道源洗脚\n",
            "正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天").unwrap();
    assert_eq!(
        loose(&root, "遮天"),
        vec![
            (
                "第一千二百六十一章 道之源".to_string(),
                "# 第一千二百六十一章 道之源\n\n正文零。\n".to_string()
            ),
            (
                "第一千二百六十二章 天地不认可".to_string(),
                "# 第一千二百六十二章 天地不认可\n\n正文一。\n第一千二百六十二章天地不认可\n\
                 第一千二百六十二章天地不认可，到第一千二百六十三章道源洗脚\n"
                    .to_string()
            ),
            (
                "第一千二百六十三章 道源洗脚".to_string(),
                "# 第一千二百六十三章 道源洗脚\n\n正文二。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());

    // The same heading printed again with another number is one chapter.
    let file = src.join("完美世界.txt");
    fs::write(
        &file,
        [
            "第1874章 平静\n",
            "正文零。\n",
            "第1875章来头逆天的小狗崽\n",
            "第一千八百二十章来头逆天的小狗崽\n",
            "正文一。\n",
            "第1876章 后续\n",
            "正文二。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "完美世界").unwrap();
    assert_eq!(
        loose(&root, "完美世界"),
        vec![
            (
                "第1874章 平静".to_string(),
                "# 第1874章 平静\n\n正文零。\n".to_string()
            ),
            (
                "第1875章 来头逆天的小狗崽".to_string(),
                "# 第1875章 来头逆天的小狗崽\n\n第一千八百二十章来头逆天的小狗崽\n正文一。\n"
                    .to_string()
            ),
            (
                "第1876章 后续".to_string(),
                "# 第1876章 后续\n\n正文二。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());

    // The site's line names a chapter further on still, five ahead; the
    // heading after the text is read against the chapter's own number.
    let file = src.join("跳章残留.txt");
    fs::write(
        &file,
        [
            "第332章 平静\n",
            "正文零。\n",
            "第333章我要去虐菜！\n",
            "第335章天门开！\n",
            "正文一。\n",
            "第334章忠不可言呐！\n",
            "第339章三见昂霄\n",
            "正文二。\n",
            "第335章天门开！\n",
            "第340章有人求金！？\n",
            "正文三。\n",
            "第336章夺宝\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "跳章残留").unwrap();
    assert_eq!(
        loose(&root, "跳章残留"),
        vec![
            (
                "第332章 平静".to_string(),
                "# 第332章 平静\n\n正文零。\n".to_string()
            ),
            (
                "第333章 我要去虐菜！".to_string(),
                "# 第333章 我要去虐菜！\n\n第335章天门开！\n正文一。\n".to_string()
            ),
            (
                "第334章 忠不可言呐！".to_string(),
                "# 第334章 忠不可言呐！\n\n第339章三见昂霄\n正文二。\n".to_string()
            ),
            (
                "第335章 天门开！".to_string(),
                "# 第335章 天门开！\n\n第340章有人求金！？\n正文三。\n".to_string()
            ),
            (
                "第336章 夺宝".to_string(),
                "# 第336章 夺宝\n\n正文四。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

/// Chapters directly under `正文/` as `title | body`, by title, for books
/// whose numbers do not run in order and so do not sort like the book does.
fn by_title(root: &std::path::Path, book: &str) -> Vec<(String, String)> {
    let mut chapters = loose(root, book);
    chapters.sort_by(|a, b| a.0.cmp(&b.0));
    chapters
}

/// The same on the expected side.
fn sorted(mut chapters: Vec<(String, String)>) -> Vec<(String, String)> {
    chapters.sort_by(|a, b| a.0.cmp(&b.0));
    chapters
}

#[test]
fn txt_import_keeps_the_headings_after_a_header_with_a_mistyped_number() {
    let root = temp_vault("import-mistyped-number");
    let src = temp_vault("source-mistyped-number");

    // The site wrote chapter 668 as `第一百六十八章`; the headings after it
    // are glued to the paragraph before them and go on from 669.
    let file = src.join("遮天.txt");
    fs::write(
        &file,
        [
            "第六百六十七章太阳真经\n",
            "一张仙泪绿金书，洗尽神华，只剩下斑驳绿绣，没有一丝神力波动。\n",
            "第一百六十八章直面王族\n",
            "人体如一个水库，道行如水，战力则是合理利用这些水，而叶凡早已有了一定的神识道行。\n",
            "兄弟姐妹们，周一，请求推荐票砸来。也是月底了，呼唤下月票，最后几天了，有票的话，温柔的也好，猛烈的也好，请投来些吧……RA！第六百六十九章拔掉王族根基\n",
            "“，可是，他真的对付的了王家吗？！”有人怀疑，叶凡一个人来到神城，对抗一个根深蒂固的荒古世家，力量过于单薄。\n",
            "整片古园毁掉了，天价奇石都在燃烧，化成无穷源气，但却有瑰宝遗存下来，飞仙异象惊人。！第六百七十章太初古矿的眸光\n",
            "回味书库回味书库回-味库回味书库【写书不容易——为作者求月票及免费推荐票】\n",
            "(天第六百七十一章染帝血的星辰碎片\n",
            "姬家，虚空大帝亲nòng建成的古殿中，无尽星辰闪烁，这是一片永恒的虚空，似乎不属于这个世界。\n",
            "第六百七十二章订婚bī战\n",
            "桂huā飘香，月圆之夜，紫山之巅决一死战！\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天").unwrap();
    assert_eq!(
        by_title(&root, "遮天"),
        sorted(vec![
            (
                "第六百六十七章 太阳真经".to_string(),
                "# 第六百六十七章 太阳真经\n\n一张仙泪绿金书，洗尽神华，只剩下斑驳绿绣，没有一丝神力波动。\n".to_string()
            ),
            (
                "第六百六十八章 直面王族".to_string(),
                "# 第六百六十八章 直面王族\n\n人体如一个水库，道行如水，战力则是合理利用这些水，而叶凡早已有了一定的神识道行。\n兄弟姐妹们，周一，请求推荐票砸来。也是月底了，呼唤下月票，最后几天了，有票的话，温柔的也好，猛烈的也好，请投来些吧……RA！\n".to_string()
            ),
            (
                "第六百六十九章 拔掉王族根基".to_string(),
                "# 第六百六十九章 拔掉王族根基\n\n“，可是，他真的对付的了王家吗？！”有人怀疑，叶凡一个人来到神城，对抗一个根深蒂固的荒古世家，力量过于单薄。\n整片古园毁掉了，天价奇石都在燃烧，化成无穷源气，但却有瑰宝遗存下来，飞仙异象惊人。！\n".to_string()
            ),
            (
                "第六百七十章 太初古矿的眸光".to_string(),
                "# 第六百七十章 太初古矿的眸光\n\n回味书库回味书库回-味库回味书库【写书不容易——为作者求月票及免费推荐票】\n(天\n".to_string()
            ),
            (
                "第六百七十一章 染帝血的星辰碎片".to_string(),
                "# 第六百七十一章 染帝血的星辰碎片\n\n姬家，虚空大帝亲nòng建成的古殿中，无尽星辰闪烁，这是一片永恒的虚空，似乎不属于这个世界。\n".to_string()
            ),
            (
                "第六百七十二章 订婚bī战".to_string(),
                "# 第六百七十二章 订婚bī战\n\n桂huā飘香，月圆之夜，紫山之巅决一死战！\n".to_string()
            ),
        ])
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "有 1 章的章号和前后章对不上，已按前后章改正，例如“第一百六十八章 直面王族”改为“第六百六十八章 直面王族”。",
            "有 3 个章节标题粘在上一段末尾，已拆开。",
        ]
    );

    // The other way round: the number typed too high, and the chapters go on
    // from where they were.
    let file = src.join("大奉.txt");
    fs::write(
        &file,
        [
            "第233章 夜宴\n",
            "正文一。\n",
            "第三百三十四章疼吧\n",
            "“咔擦！”\n",
            "伊尔布的脖子传来骨头被捏碎的声音，也就是这一刹那，伊尔布掰断了自己的手指，让混合着鲜血的断指化作猩红扭曲的符咒。\n",
            "一枚枚猩红的符咒，将魏渊覆盖，从他体表渗透进去，他浑然不觉，只是低头看了看，嘴角勾起一抹笑意第二百三十五章魏渊的底牌\n",
            "正文三。\n",
            "第236章 之后\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "大奉").unwrap();
    assert_eq!(
        by_title(&root, "大奉"),
        sorted(vec![
            (
                "第233章 夜宴".to_string(),
                "# 第233章 夜宴\n\n正文一。\n".to_string()
            ),
            (
                "第二百三十四章 疼吧".to_string(),
                "# 第二百三十四章 疼吧\n\n“咔擦！”\n伊尔布的脖子传来骨头被捏碎的声音，也就是这一刹那，伊尔布掰断了自己的手指，让混合着鲜血的断指化作猩红扭曲的符咒。\n一枚枚猩红的符咒，将魏渊覆盖，从他体表渗透进去，他浑然不觉，只是低头看了看，嘴角勾起一抹笑意\n".to_string()
            ),
            (
                "第二百三十五章 魏渊的底牌".to_string(),
                "# 第二百三十五章 魏渊的底牌\n\n正文三。\n".to_string()
            ),
            (
                "第236章 之后".to_string(),
                "# 第236章 之后\n\n正文四。\n".to_string()
            ),
        ])
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "有 1 章的章号和前后章对不上，已按前后章改正，例如“第三百三十四章 疼吧”改为“第二百三十四章 疼吧”。",
            "有 1 个章节标题粘在上一段末尾，已拆开。",
        ]
    );

    // A chapter from somewhere else in the book pasted in; the book goes on
    // where it was.
    let file = src.join("莽荒.txt");
    fs::write(
        &file,
        [
            "第七章 问道\n",
            "正文一。\n",
            "第一百二十九章 伤亡\n",
            "正文二。\n",
            "第八章 伤亡\n",
            "他抬头望天，坚定无比，道：“南域，我又回归了，我来了！”第九章 归来\n",
            "正文三。\n",
            "第十章 风波\n",
            "正文四。\n",
        ]
        .concat(),
    )
    .unwrap();
    import_book_from_txt(&root, &file, "莽荒").unwrap();
    assert_eq!(
        by_title(&root, "莽荒"),
        sorted(vec![
            (
                "第七章 问道".to_string(),
                "# 第七章 问道\n\n正文一。\n".to_string()
            ),
            (
                "第一百二十九章 伤亡".to_string(),
                "# 第一百二十九章 伤亡\n\n正文二。\n".to_string()
            ),
            (
                "第八章 伤亡".to_string(),
                "# 第八章 伤亡\n\n他抬头望天，坚定无比，道：“南域，我又回归了，我来了！”\n"
                    .to_string()
            ),
            (
                "第九章 归来".to_string(),
                "# 第九章 归来\n\n正文三。\n".to_string()
            ),
            (
                "第十章 风波".to_string(),
                "# 第十章 风波\n\n正文四。\n".to_string()
            ),
        ])
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_splits_a_glued_heading_whose_number_went_back() {
    let root = temp_vault("import-glued-back");
    let src = temp_vault("source-glued-back");

    // The heading printed 249 where 246 belongs, so the two after it seem to
    // go back; each has text of its own, and the real 249 follows them glued.
    let file = src.join("云断.txt");
    fs::write(
        &file,
        [
            "第二百四十五章 冲动\n",
            "叶凡心中自语，他确实有种冲动，被姬家追杀到了北域都不得安生，摇光圣地年轻一代也跟着掺和，实在让他憋不住想出手。\n",
            "他之所以有这样的念头，是因为他得到了源天书，掌握了改天换地**，真身去大闹一场，事了拂衣去，对方难觅踪第二百四十六章云断\n",
            "第二百四十九章云断\n",
            "酒楼相邻赌石坊，生意非常好，进出这里的人不是修士，就是赌石者，出手阔绰大方。ｗＷｗ．２３ｕＳ．ｃｏＭ\n",
            "司徒风闻听此言，霍的转身，盯住第二百四十七章击毙天才\n",
            "云断山脉，高耸入天，横断白云，有的山峰下方葱葱绿绿、'而山巅之上则是白雪皑皑，具有两重奇景。２３Ｕｅｓ．ｃｏｍ\n",
            "晚间就这一章了，明天继第二百四十八章抬手掷山\n",
            "面对荒士世家的弟子，叶凡并没有任何敬畏，负手而立，当初场扫对方的颜面。２３Ｕｅｓ．ｃｏｍ\n",
            "“截天指！”姬云枫喝道，右手伸出，指如龙剪，如玉一般透明，截向天空，迎向抱山第二百四十九章镇杀荒古世家弟子\n",
            "虚空经，乃是古之虚空大帝观万物、捕捉永恒不变的法则而开创出的无上古经，深奥无比，有夺天地造化之妙。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "云断").unwrap();
    assert_eq!(
        by_title(&root, "云断"),
        sorted(vec![
            (
                "第二百四十五章 冲动".to_string(),
                "# 第二百四十五章 冲动\n\n叶凡心中自语，他确实有种冲动，被姬家追杀到了北域都不得安生，摇光圣地年轻一代也跟着掺和，实在让他憋不住想出手。\n他之所以有这样的念头，是因为他得到了源天书，掌握了改天换地**，真身去大闹一场，事了拂衣去，对方难觅踪第二百四十六章云断\n".to_string()
            ),
            (
                "第二百四十九章 云断".to_string(),
                "# 第二百四十九章 云断\n\n酒楼相邻赌石坊，生意非常好，进出这里的人不是修士，就是赌石者，出手阔绰大方。ｗＷｗ．２３ｕＳ．ｃｏＭ\n司徒风闻听此言，霍的转身，盯住\n".to_string()
            ),
            (
                "第二百四十七章 击毙天才".to_string(),
                "# 第二百四十七章 击毙天才\n\n云断山脉，高耸入天，横断白云，有的山峰下方葱葱绿绿、'而山巅之上则是白雪皑皑，具有两重奇景。２３Ｕｅｓ．ｃｏｍ\n晚间就这一章了，明天继\n".to_string()
            ),
            (
                "第二百四十八章 抬手掷山".to_string(),
                "# 第二百四十八章 抬手掷山\n\n面对荒士世家的弟子，叶凡并没有任何敬畏，负手而立，当初场扫对方的颜面。２３Ｕｅｓ．ｃｏｍ\n“截天指！”姬云枫喝道，右手伸出，指如龙剪，如玉一般透明，截向天空，迎向抱山\n".to_string()
            ),
            (
                "第二百四十九章 镇杀荒古世家弟子".to_string(),
                "# 第二百四十九章 镇杀荒古世家弟子\n\n虚空经，乃是古之虚空大帝观万物、捕捉永恒不变的法则而开创出的无上古经，深奥无比，有夺天地造化之妙。\n".to_string()
            ),
        ])
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "有 1 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“第二百四十七章 击毙天才”。",
            "有 3 个章节标题粘在上一段末尾，已拆开。",
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reports_glued_headings_left_in_the_text_but_not_repeated_titles() {
    let root = temp_vault("import-left-lines");
    let src = temp_vault("source-left-lines");

    // The next chapter's title glued to the chapter before it, and then the
    // heading itself: the title is repeated, nothing is left unsplit.
    let file = src.join("戏神.txt");
    fs::write(
        &file,
        concat!(
            "第一章 开始\n正文一。第二章 标题\n第二章 标题\n正文二。\n",
            "第三章 继续\n正文三。第四章 再来\n第四章 再来\n正文四。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "戏神").unwrap();
    assert_eq!(
        loose(&root, "戏神"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n正文一。第二章 标题\n".to_string()
            ),
            (
                "第二章 标题".to_string(),
                "# 第二章 标题\n\n正文二。\n".to_string()
            ),
            (
                "第三章 继续".to_string(),
                "# 第三章 继续\n\n正文三。第四章 再来\n".to_string()
            ),
            (
                "第四章 再来".to_string(),
                "# 第四章 再来\n\n正文四。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());

    // Headings of chapters the download has no text for stay in the text, and
    // the report counts them where they sit, at a paragraph's end.
    let file = src.join("遮天.txt");
    fs::write(
        &file,
        concat!(
            "第六十四章 谋妖族至宝\n",
            "“东荒人族至宝怎么还没有显现……”胖道士轻声嘀咕。\n",
            "叶凡也很好奇，不断听人说起那传说中的东荒人族至宝，看样子纵然是那些大人物们，都非常渴望，迫切想掌控在自己的手第六十五章神秘绿铜\n",
            "第六十六章 神秘绿铜\n“哧哧哧”\n",
            "破空之响不绝于耳，一道道神霞向破碎的石山冲来，像是有一片流星雨在飞射第六十七章青铜古棺\n",
            "第六十八章 古棺\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "遮天").unwrap();
    assert_eq!(
        result.report.warnings,
        vec![
            "正文里还有 2 行像后面几章的标题，按正文保留，例如“…控在自己的手第六十五章神秘绿铜”。",
            "有 1 章只有标题没有正文，例如“第六十八章 古棺”。",
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_a_title_printed_once_more_behind_its_heading_as_text() {
    let root = temp_vault("import-title-twice");
    let src = temp_vault("source-title-twice");

    // The site prints the heading once more on the line after it, behind a
    // stray sign: the chapter's own title, then a chapter's before it. The
    // text under the pair is the chapter's.
    let file = src.join("阳神.txt");
    fs::write(
        &file,
        [
            "第4章 玉亲王\n",
            "正文一。\n",
            "第5章十大境界\n",
            "　　?第五章十大境界(本章免费)\n",
            "　　“妖……”\n",
            "第119章大威天龙菩萨观\n",
            "　　?阳神第一百一十八章龙象法印！\n",
            "　　_看书就来＼泡＼书＼吧＼_无弹窗度快_。／／netbsp;“不错，我爷爷就是柔然大国师。”\n",
            "第120章 开天辟地\n",
            "正文三。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "阳神").unwrap();
    assert_eq!(
        loose(&root, "阳神"),
        vec![
            (
                "第4章 玉亲王".to_string(),
                "# 第4章 玉亲王\n\n正文一。\n".to_string()
            ),
            (
                "第5章 十大境界".to_string(),
                "# 第5章 十大境界\n\n?第五章十大境界(本章免费)\n“妖……”\n".to_string()
            ),
            (
                "第119章 大威天龙菩萨观".to_string(),
                "# 第119章 大威天龙菩萨观\n\n?阳神第一百一十八章龙象法印！\n_看书就来＼泡＼书＼吧＼_无弹窗度快_。／／netbsp;“不错，我爷爷就是柔然大国师。”\n".to_string()
            ),
            (
                "第120章 开天辟地".to_string(),
                "# 第120章 开天辟地\n\n正文三。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_leaves_titles_that_error_lines_carry_in_the_text() {
    let root = temp_vault("import-error-lines");
    let src = temp_vault("source-error-lines");

    // The download ends with the site's error lines, each naming the chapter
    // it failed to fetch; none of them has text of its own.
    let file = src.join("苟在初圣.txt");
    fs::write(
        &file,
        [
            "第394章憋屈的仙灵\n",
            "　　‘还好我早就跑路了！’\n",
            "　　“.畜生啊！”\n",
            "第395章全都带走！\n",
            "　　内容还在处理中,请稍后重第396章炼界之初（第四更！）\n",
            "　　内容还在处理中,请稍后重第397章七曜天急了\n",
            "　　内容还在处理中,请稍后重第398章劫数频至\n",
            "　　内容还在处理中,请稍后重第399章事在人为！\n",
            "　　内容还在处理中,请稍后重第400章一剑开天，筑基圆满！\n",
            "　　内容还在处理中,请稍后重更新放到晚上八点，五更！\n",
            "　　欸，我可真是个大善人！\n",
            "『还在连载中...』\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "苟在初圣").unwrap();
    assert_eq!(
        loose(&root, "苟在初圣"),
        vec![(
            "第394章 憋屈的仙灵".to_string(),
            "# 第394章 憋屈的仙灵\n\n‘还好我早就跑路了！’\n“.畜生啊！”\n第395章全都带走！\n内容还在处理中,请稍后重第396章炼界之初（第四更！）\n内容还在处理中,请稍后重第397章七曜天急了\n内容还在处理中,请稍后重第398章劫数频至\n内容还在处理中,请稍后重第399章事在人为！\n内容还在处理中,请稍后重第400章一剑开天，筑基圆满！\n内容还在处理中,请稍后重更新放到晚上八点，五更！\n欸，我可真是个大善人！\n『还在连载中...』\n".to_string()
        )]
    );
    assert_eq!(
        result.report.warnings,
        vec!["正文里还有 3 行像后面几章的标题，按正文保留，例如“第395章全都带走！”。"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_corrects_a_mistyped_chapter_number_only_where_one_number_fits() {
    let root = temp_vault("import-correct-numbers");
    let src = temp_vault("source-correct-numbers");

    // Chapter 6 is printed as 16 between chapters 5 and 7. A chapter printed
    // again under the number before it, and one pasted in from elsewhere with
    // no number free around it, keep the number they were printed with.
    let file = src.join("莽荒.txt");
    fs::write(
        &file,
        [
            "第五章 甲\n",
            "正文一。\n",
            "第十六章 定是动了情\n",
            "正文二。\n",
            "第七章 定是动了情\n",
            "正文三。\n",
            "第八章 乙\n",
            "正文四。\n",
            "第九章 丙\n",
            "正文五。\n",
            "第九章 丙（续）\n",
            "正文六。\n",
            "第十一章 丁\n",
            "正文七。\n",
            "第二十章 戊\n",
            "正文八。\n",
            "第一百二十九章 伤亡\n",
            "正文九。\n",
            "第二十一章 己\n",
            "正文十。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "莽荒").unwrap();
    assert_eq!(
        loose(&root, "莽荒"),
        vec![
            (
                "第五章 甲".to_string(),
                "# 第五章 甲\n\n正文一。\n".to_string()
            ),
            (
                "第六章 定是动了情".to_string(),
                "# 第六章 定是动了情\n\n正文二。\n".to_string()
            ),
            (
                "第七章 定是动了情".to_string(),
                "# 第七章 定是动了情\n\n正文三。\n".to_string()
            ),
            (
                "第八章 乙".to_string(),
                "# 第八章 乙\n\n正文四。\n".to_string()
            ),
            (
                "第九章 丙".to_string(),
                "# 第九章 丙\n\n正文五。\n".to_string()
            ),
            (
                "第九章 丙（续）".to_string(),
                "# 第九章 丙（续）\n\n正文六。\n".to_string()
            ),
            (
                "第十一章 丁".to_string(),
                "# 第十一章 丁\n\n正文七。\n".to_string()
            ),
            (
                "第二十章 戊".to_string(),
                "# 第二十章 戊\n\n正文八。\n".to_string()
            ),
            (
                "第二十一章 己".to_string(),
                "# 第二十一章 己\n\n正文十。\n".to_string()
            ),
            (
                "第一百二十九章 伤亡".to_string(),
                "# 第一百二十九章 伤亡\n\n正文九。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "有 2 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“第二十一章 己”“第九章 丙（续）”。",
            "有 1 章的章号和前后章对不上，已按前后章改正，例如“第十六章 定是动了情”改为“第六章 定是动了情”。",
        ]
    );

    // A number written with digits stays written with digits.
    let file = src.join("阿拉伯.txt");
    fs::write(
        &file,
        "第10章 甲\n正文一。\n第50章 乙\n正文二。\n第12章 丙\n正文三。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "阿拉伯").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "阿拉伯")
        .unwrap();
    assert_eq!(
        titles(&book.chapters),
        vec!["第10章 甲", "第11章 乙", "第12章 丙"]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 1 章的章号和前后章对不上，已按前后章改正，例如“第50章 乙”改为“第11章 乙”。"]
    );
    // A small number is corrected the same way.
    let file = src.join("小号.txt");
    fs::write(
        &file,
        concat!(
            "第九章 甲\n正文一。\n",
            "第十章 乙\n正文二。\n",
            "第二章 丁\n正文三。\n",
            "第十二章 戊\n正文四。\n",
            "第十三章 己\n正文五。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "小号").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "小号")
        .unwrap();
    assert_eq!(
        titles(&book.chapters),
        vec![
            "第九章 甲",
            "第十章 乙",
            "第十一章 丁",
            "第十二章 戊",
            "第十三章 己",
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 1 章的章号和前后章对不上，已按前后章改正，例如“第二章 丁”改为“第十一章 丁”。"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_leaves_a_long_line_after_a_special_word_in_the_text() {
    let root = temp_vault("import-long-special");
    let src = temp_vault("source-long-special");

    // The blurb after `简介：` is a sentence, longer than any title: it stays
    // in the chapter before the first heading.
    let file = src.join("书.txt");
    fs::write(
        &file,
        [
            "作者：某人\n",
            "简介：本书讲述了一个少年从微末之境一步步崛起，历尽三千年苦修，最终登临绝顶，俯瞰众生！\n",
            "这是简介的第一段。\n",
            "第一章 开始\n",
            "正文一。\n",
        ]
        .concat(),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "书").unwrap();
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "书".to_string(),
                "# 书\n\n作者：某人\n简介：本书讲述了一个少年从微末之境一步步崛起，历尽三千年苦修，最终登临绝顶，俯瞰众生！\n这是简介的第一段。\n"
                    .to_string()
            ),
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n正文一。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());

    // A short line after the word is a heading, as before.
    let file = src.join("短.txt");
    fs::write(
        &file,
        "简介：少年崛起的故事。\n第一段。\n第一章 开始\n正文一。\n",
    )
    .unwrap();
    import_book_from_txt(&root, &file, "短").unwrap();
    assert_eq!(
        loose(&root, "短"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n正文一。\n".to_string()
            ),
            (
                "简介：少年崛起的故事。".to_string(),
                "# 简介：少年崛起的故事。\n\n第一段。\n".to_string()
            ),
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_does_not_let_a_table_of_volumes_decide_the_volumes() {
    let root = temp_vault("import-toc-volumes");
    let src = temp_vault("source-toc-volumes");

    // A table of contents that lists only its volumes, then chapters that name
    // no volume: they do not all belong to the last volume listed.
    let file = src.join("书.txt");
    fs::write(
        &file,
        concat!(
            "第一卷 起源\n第二卷 崛起\n第三卷 巅峰\n\n",
            "第一章 初入\n正文一。\n第二章 成长\n正文二。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "书").unwrap();
    assert!(result.tree.books[0].volumes.is_empty());
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "第一章 初入".to_string(),
                "# 第一章 初入\n\n正文一。\n".to_string()
            ),
            (
                "第二章 成长".to_string(),
                "# 第二章 成长\n\n正文二。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec![
            "开头的目录里列出了卷标题（第一卷 起源、第二卷 崛起、第三卷 巅峰），但其后的章节没有写明卷号，没有按这些卷分卷。"
                .to_string()
        ]
    );

    // A volume that has text of its own is the book's, not a table's.
    let file = src.join("卷首语.txt");
    fs::write(
        &file,
        concat!(
            "第一卷 起风\n这是第一卷的卷首语。\n",
            "第二卷 落雨\n第一章 甲\n正文甲。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "卷首语").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "卷首语")
        .unwrap();
    let names: Vec<&str> = book
        .volumes
        .iter()
        .map(|volume| volume.name.as_str())
        .collect();
    assert_eq!(names, vec!["第一卷 起风", "第二卷 落雨"]);
    assert_eq!(titles(&book.volumes[0].chapters), vec!["第一卷 起风"]);
    assert_eq!(titles(&book.volumes[1].chapters), vec!["第一章 甲"]);
    assert_eq!(result.report.warnings, Vec::<String>::new());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_names_an_inferred_volume_as_its_own_chapters_write_numbers() {
    let root = temp_vault("import-inferred-style");
    let src = temp_vault("source-inferred-style");

    // One volume writes its chapter numbers in Chinese numerals, the next
    // with digits: each takes its own spelling. The teaser stays outside.
    let file = src.join("数字.txt");
    fs::write(
        &file,
        concat!(
            "第2981章 预告\n预告正文。\n",
            "第一章 甲\n正文一。\n第二章 乙\n正文二。\n",
            "第1章 丙\n正文三。\n第2章 丁\n正文四。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "数字").unwrap();
    let book = &result.tree.books[0];
    let names: Vec<&str> = book
        .volumes
        .iter()
        .map(|volume| volume.name.as_str())
        .collect();
    assert_eq!(names, vec!["第一卷", "第2卷"]);
    assert_eq!(titles(&book.chapters), vec!["第2981章 预告"]);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一章 甲", "第二章 乙"]
    );
    assert_eq!(
        titles(&book.volumes[1].chapters),
        vec!["第1章 丙", "第2章 丁"]
    );
    assert_eq!(
        result.report.warnings,
        vec!["开头 2 卷没有卷标题，已按章号重新计数推断分卷：第一卷、第2卷。".to_string()]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_leaves_signs_after_the_chapter_number_out_of_titles() {
    let root = temp_vault("import-signs");
    let src = temp_vault("source-signs");

    // A sign or a zero-width character right after the number is not a
    // separator: the stored title gets the one space every glued title gets.
    let file = src.join("标题.txt");
    fs::write(
        &file,
        concat!(
            "第一章 开始\n正文一。\n",
            "第二章！风云\n正文二。\n",
            "第三章\u{200B}再会\n正文三。\n",
            "他走了第四章！归来\n正文四。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "标题").unwrap();
    assert_eq!(
        loose(&root, "标题"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n\n正文一。\n".to_string()
            ),
            (
                "第二章 风云".to_string(),
                "# 第二章 风云\n\n正文二。\n".to_string()
            ),
            (
                "第三章 再会".to_string(),
                "# 第三章 再会\n\n正文三。\n他走了\n".to_string()
            ),
            (
                "第四章 归来".to_string(),
                "# 第四章 归来\n\n正文四。\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 1 个章节标题粘在上一段末尾，已拆开。".to_string()]
    );

    // A bare number with a sign after it is a reader's note, not a chapter.
    let file = src.join("附言.txt");
    fs::write(
        &file,
        concat!(
            "第一章 甲\n正文一。\n",
            "——\n第二章！\n",
            "第三章 乙\n正文二。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "附言").unwrap();
    assert_eq!(
        loose(&root, "附言"),
        vec![
            (
                "第一章 甲".to_string(),
                "# 第一章 甲\n\n正文一。\n——\n第二章！\n".to_string()
            ),
            (
                "第三章 乙".to_string(),
                "# 第三章 乙\n\n正文二。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_takes_a_number_no_book_has_as_text() {
    let root = temp_vault("import-huge-number");
    let src = temp_vault("source-huge-number");

    // Twenty digits do not number a chapter or a volume; the lines stay in the
    // text and the headings after them are read as before.
    let file = src.join("书.txt");
    fs::write(
        &file,
        concat!(
            "第一章 甲\n正文一。\n",
            "第18446744073709551615章 独行者\n正文二。\n",
            "他走了第三章 乙\n正文三。\n",
            "第18446744073709551615卷 起风\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "书").unwrap();
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "第一章 甲".to_string(),
                "# 第一章 甲\n\n正文一。\n第18446744073709551615章 独行者\n正文二。\n他走了\n"
                    .to_string()
            ),
            (
                "第三章 乙".to_string(),
                "# 第三章 乙\n\n正文三。\n第18446744073709551615卷 起风\n".to_string()
            ),
        ]
    );
    assert_eq!(
        result.report.warnings,
        vec!["有 1 个章节标题粘在上一段末尾，已拆开。".to_string()]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reads_the_rarer_heading_forms() {
    let root = temp_vault("import-rarer-forms");
    let src = temp_vault("source-rarer-forms");

    // A volume named without a number, the end marker of a volume in full-width
    // brackets, and a volume whose unit comes last.
    let file = src.join("册.txt");
    fs::write(
        &file,
        concat!(
            "中卷\n这是中卷的卷首语。\n第十一章 乙\n正文十一。\n",
            "第三卷（完结）\n留在正文里。\n",
            "下册\n第十二章 丙\n正文十二。\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "册").unwrap();
    let book = &result.tree.books[0];
    let volume = |name: &str| {
        book.volumes
            .iter()
            .find(|volume| volume.name == name)
            .unwrap()
    };
    assert_eq!(
        titles(&volume("中卷").chapters),
        vec!["中卷", "第十一章 乙"]
    );
    assert_eq!(titles(&volume("下册").chapters), vec!["第十二章 丙"]);
    assert_eq!(
        fs::read_to_string(root.join("册/正文/中卷/第十一章 乙.md")).unwrap(),
        "# 第十一章 乙\n\n正文十一。\n第三卷（完结）\n留在正文里。\n"
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());

    // `正文卷` before a chapter, a special word that goes on into prose, an
    // English volume and a chapter with a Roman numeral.
    let file = src.join("英文.txt");
    fs::write(
        &file,
        concat!(
            "前言不搭后叙，这话不假。\n",
            "正文卷 第10章 甲\n正文十。\n",
            "Part II 旅程\nChapter IV 风暴\nText four.\n",
        ),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "英文").unwrap();
    let book = result
        .tree
        .books
        .iter()
        .find(|book| book.rel_path == "英文")
        .unwrap();
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(titles(&book.volumes[0].chapters), vec!["Chapter IV 风暴"]);
    assert_eq!(
        loose(&root, "英文"),
        vec![
            (
                "第10章 甲".to_string(),
                "# 第10章 甲\n\n正文十。\n".to_string()
            ),
            (
                "英文".to_string(),
                "# 英文\n\n前言不搭后叙，这话不假。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_reports_chapters_far_longer_than_usual_on_average() {
    let root = temp_vault("import-average");
    let src = temp_vault("source-average");

    // No chapter is over 50 000 characters, but every one is far longer than
    // web novels write: headings went unnoticed somewhere.
    let long = "字".repeat(31_000);
    let file = src.join("平均.txt");
    fs::write(
        &file,
        format!("第一章 甲\n{long}\n第二章 乙\n{long}\n第三章 丙\n{long}\n"),
    )
    .unwrap();
    let result = import_book_from_txt(&root, &file, "平均").unwrap();
    assert_eq!(
        result.report.warnings,
        vec!["平均每章约 3 万字，远超常见的两到六千字，可能还有没识别出的章节标题。"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
