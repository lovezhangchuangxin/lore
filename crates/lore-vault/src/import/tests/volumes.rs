use super::*;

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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];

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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];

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
    assert_eq!(kept, "# 第四章 赤明九天图\n接得上的正文。\n");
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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];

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
    import_book_from_txt(&writer(&root), &arabic, "数字").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &slips, "重号").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &flat, "不分卷").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
            format!("# {title}\n{body}\n")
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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
    assert_eq!(book.volumes.len(), 1);
    assert_eq!(
        titles(&book.volumes[0].chapters),
        vec!["第一章 归家", "第二章 归途"]
    );
    assert_eq!(
        fs::read_to_string(root.join("长夜/正文/第十四卷 回归大夏/第一章 归家.md")).unwrap(),
        "# 第一章 归家\n正文一。\n这一段仍是第一章的正文。\n"
    );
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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &file, "数字").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
