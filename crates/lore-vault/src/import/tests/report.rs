use super::*;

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
    let result = import_book_from_txt(&writer(&root), &file, "简介").unwrap();
    assert!(result.report.warnings.is_empty());
    assert_eq!(
        loose(&root, "简介"),
        vec![
            (
                "第一章 初入".to_string(),
                "# 第一章 初入\n正文一。\n".to_string()
            ),
            (
                "简介".to_string(),
                "# 简介\n《长夜》\n作者：某人\n简介：这是一个很长的故事。\n\n楔子：风起。\n"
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
    let result = import_book_from_txt(&writer(&root), &file, "简介2").unwrap();
    assert_eq!(
        loose(&root, "简介2"),
        vec![
            (
                "序章，神秘的女婴。".to_string(),
                "# 序章，神秘的女婴。\n序章正文。\n".to_string()
            ),
            (
                "简介：这是一个很长的故事。".to_string(),
                "# 简介：这是一个很长的故事。\n讲的是一个很长的故事。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "超长").unwrap();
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
    let result = import_book_from_txt(&writer(&root), &file, "残留").unwrap();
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
    let result = import_book_from_txt(&writer(&root), &file, "戏神").unwrap();
    assert_eq!(
        loose(&root, "戏神"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n正文一。第二章 标题\n".to_string()
            ),
            (
                "第二章 标题".to_string(),
                "# 第二章 标题\n正文二。\n".to_string()
            ),
            (
                "第三章 继续".to_string(),
                "# 第三章 继续\n正文三。第四章 再来\n".to_string()
            ),
            (
                "第四章 再来".to_string(),
                "# 第四章 再来\n正文四。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "遮天").unwrap();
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
    let result = import_book_from_txt(&writer(&root), &file, "书").unwrap();
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "书".to_string(),
                "# 书\n作者：某人\n简介：本书讲述了一个少年从微末之境一步步崛起，历尽三千年苦修，最终登临绝顶，俯瞰众生！\n这是简介的第一段。\n"
                    .to_string()
            ),
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n正文一。\n".to_string()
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
    import_book_from_txt(&writer(&root), &file, "短").unwrap();
    assert_eq!(
        loose(&root, "短"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n正文一。\n".to_string()
            ),
            (
                "简介：少年崛起的故事。".to_string(),
                "# 简介：少年崛起的故事。\n第一段。\n".to_string()
            ),
        ]
    );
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
    let result = import_book_from_txt(&writer(&root), &file, "平均").unwrap();
    assert_eq!(
        result.report.warnings,
        vec!["平均每章约 3 万字，远超常见的两到六千字，可能还有没识别出的章节标题。"]
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
