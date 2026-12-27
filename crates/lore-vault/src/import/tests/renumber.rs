use super::*;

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
    let result = import_book_from_txt(&writer(&root), &file, "莽荒").unwrap();
    assert_eq!(
        loose(&root, "莽荒"),
        vec![
            (
                "第五章 甲".to_string(),
                "# 第五章 甲\n正文一。\n".to_string()
            ),
            (
                "第六章 定是动了情".to_string(),
                "# 第六章 定是动了情\n正文二。\n".to_string()
            ),
            (
                "第七章 定是动了情".to_string(),
                "# 第七章 定是动了情\n正文三。\n".to_string()
            ),
            (
                "第八章 乙".to_string(),
                "# 第八章 乙\n正文四。\n".to_string()
            ),
            (
                "第九章 丙".to_string(),
                "# 第九章 丙\n正文五。\n".to_string()
            ),
            (
                "第九章 丙（续）".to_string(),
                "# 第九章 丙（续）\n正文六。\n".to_string()
            ),
            (
                "第十一章 丁".to_string(),
                "# 第十一章 丁\n正文七。\n".to_string()
            ),
            (
                "第二十章 戊".to_string(),
                "# 第二十章 戊\n正文八。\n".to_string()
            ),
            (
                "第二十一章 己".to_string(),
                "# 第二十一章 己\n正文十。\n".to_string()
            ),
            (
                "第一百二十九章 伤亡".to_string(),
                "# 第一百二十九章 伤亡\n正文九。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "阿拉伯").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "小号").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "标题").unwrap();
    assert_eq!(
        loose(&root, "标题"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n正文一。\n".to_string()
            ),
            (
                "第二章 风云".to_string(),
                "# 第二章 风云\n正文二。\n".to_string()
            ),
            (
                "第三章 再会".to_string(),
                "# 第三章 再会\n正文三。\n他走了\n".to_string()
            ),
            (
                "第四章 归来".to_string(),
                "# 第四章 归来\n正文四。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "附言").unwrap();
    assert_eq!(
        loose(&root, "附言"),
        vec![
            (
                "第一章 甲".to_string(),
                "# 第一章 甲\n正文一。\n——\n第二章！\n".to_string()
            ),
            (
                "第三章 乙".to_string(),
                "# 第三章 乙\n正文二。\n".to_string()
            ),
        ]
    );
    assert_eq!(result.report.warnings, Vec::<String>::new());
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
