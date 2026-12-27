use super::*;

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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    assert_eq!(result.rel_path, "长夜");
    assert!(!result.report.used_fallback);
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let fallback = import_book_from_txt(&writer(&root), &plain, "无标题").unwrap();
    assert!(fallback.report.used_fallback);
    let tree = scan_vault(&root).unwrap();
    let fallback_book = tree
        .books
        .iter()
        .find(|book| book.rel_path == "无标题")
        .unwrap();
    assert_eq!(fallback_book.chapters[0].title, "无标题");
    assert_eq!(
        fs::read_to_string(root.join("无标题/正文/无标题.md")).unwrap(),
        "# 无标题\n只是普通正文，没有章节标题。\n"
    );

    // Source file is untouched.
    assert!(fs::read_to_string(&file).unwrap().contains("\r\n"));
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
    let result = import_book_from_txt(&writer(&root), &file, "旧书").unwrap();
    assert_eq!(result.report.source_encoding, "UTF-16LE");
    let tree = scan_vault(&root).unwrap();
    assert_eq!(tree.books[0].chapters[0].title, "第1章 开始");
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(
        fs::read_to_string(root.join("旧书/正文/第1章 开始.md")).unwrap(),
        "# 第1章 开始\n正文\n"
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
        "# 第1章 初入\n正文一。\n"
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
    import_book_from_txt(&writer(&root), &toc, "目录").unwrap();
    let tree = scan_vault(&root).unwrap();
    let toc_book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "莽荒").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];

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
        "# 第一章 水府四殿\n正文一。\n"
    );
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
    import_book_from_txt(&writer(&root), &file, "形态").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
        "# 第九章：冒号\n正文九。\n第一回合他赢了\n第一节课下了\n"
    );
    assert_eq!(body("Prologue"), "# Prologue\nPrologue text.\n");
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
    let result = import_book_from_txt(&writer(&root), &file, "诡秘").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
        vec![("诡秘".to_string(), "# 诡秘\n内容简介\n".to_string())]
    );
    assert_eq!(
        fs::read_to_string(root.join("诡秘/正文/第一部 小丑/第一章 绯红.md")).unwrap(),
        "# 第一章 绯红\n正文一。\n第一部总结\n正文。\n"
    );
    let last = fs::read_to_string(root.join("诡秘/正文/上卷/第二章 上卷.md")).unwrap();
    assert_eq!(
        last,
        "# 第二章 上卷\n正文四。\n第二卷 (完)\n留在正文里。\n第一部分讲完了\n第二部手机\n"
    );
    assert!(result.report.warnings.is_empty());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_one_line_per_paragraph_and_intentional_blank_lines() {
    let root = temp_vault("import-body");
    let src = temp_vault("source-body");
    let file = src.join("缩进.txt");
    fs::write(
        &file,
        "第一章　开始\n　　第一段。  \n　　第二段。\n\n　　第三段。\n　\u{200B}零宽开头的段。\n第二章 结束\n\n　　正文二。\n",
    )
    .unwrap();
    import_book_from_txt(&writer(&root), &file, "缩进").unwrap();
    assert_eq!(
        loose(&root, "缩进"),
        vec![
            (
                "第一章　开始".to_string(),
                "# 第一章　开始\n第一段。\n第二段。\n\n第三段。\n零宽开头的段。\n".to_string()
            ),
            (
                "第二章 结束".to_string(),
                "# 第二章 结束\n正文二。\n".to_string()
            ),
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_keeps_multiple_internal_blank_paragraphs_but_trims_chapter_edges() {
    let root = temp_vault("import-blank-paragraphs");
    let src = temp_vault("source-blank-paragraphs");
    let file = src.join("空段.txt");
    fs::write(
        &file,
        "\n\n第一章 开始\n\n\n第一段。\n \n\n第二段。\n\n\n第二章 结束\n\n正文二。\n\n\n",
    )
    .unwrap();
    import_book_from_txt(&writer(&root), &file, "空段").unwrap();
    assert_eq!(
        loose(&root, "空段"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n第一段。\n\n\n第二段。\n".to_string()
            ),
            (
                "第二章 结束".to_string(),
                "# 第二章 结束\n正文二。\n".to_string()
            ),
        ]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn txt_import_fallback_keeps_internal_blank_and_invisible_lines_but_trims_edges() {
    let root = temp_vault("import-fallback-blank");
    let src = temp_vault("source-fallback-blank");
    let file = src.join("空行兜底.txt");
    fs::write(&file, "\n\n第一段。\n\u{200B}\u{3000}\n\n第二段。\n\n\n").unwrap();
    import_book_from_txt(&writer(&root), &file, "空行兜底").unwrap();
    assert_eq!(
        loose(&root, "空行兜底"),
        vec![(
            "空行兜底".to_string(),
            "# 空行兜底\n第一段。\n\n\n第二段。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "括号").unwrap();
    assert_eq!(
        loose(&root, "括号"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n他说（然后停住了。\n“《长夜》（（（……\n".to_string()
            ),
            (
                "第二章（续） 归来".to_string(),
                "# 第二章（续） 归来\n正文二。\n".to_string()
            ),
        ]
    );
    assert!(result.report.warnings.is_empty());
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
    let result = import_book_from_txt(&writer(&root), &file, "册").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
        "# 第十一章 乙\n正文十一。\n第三卷（完结）\n留在正文里。\n"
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
    let result = import_book_from_txt(&writer(&root), &file, "英文").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
                "# 第10章 甲\n正文十。\n".to_string()
            ),
            (
                "英文".to_string(),
                "# 英文\n前言不搭后叙，这话不假。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
