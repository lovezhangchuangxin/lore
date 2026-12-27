use super::*;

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
    import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &own, "自带卷标题").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "修炼").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &file, "戏神").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
                "# 第514章 别无选择的前进\n夜雨绵绵。\n冷漠凝视二第515章回家的路\n".to_string()
            ),
            (
                "第515章 回家的路".to_string(),
                "# 第515章 回家的路\n正文。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "短句").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
fn txt_import_drops_table_of_contents_entries_that_carry_a_page_number() {
    let root = temp_vault("import-toc-pages");
    let src = temp_vault("source-toc-pages");
    let file = src.join("目录.txt");
    fs::write(
        &file,
        "目录\n第一章 初入………………1\n第二章 夜雨………………2\n第一章 初入\n正文一。\n第二章 夜雨\n正文二。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&writer(&root), &file, "目录").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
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
    let result = import_book_from_txt(&writer(&root), &file, "目录2").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "书").unwrap();
    let tree = scan_vault(&root).unwrap();
    assert!(tree.books[0].volumes.is_empty());
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "第一章 初入".to_string(),
                "# 第一章 初入\n正文一。\n".to_string()
            ),
            (
                "第二章 成长".to_string(),
                "# 第二章 成长\n正文二。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "卷首语").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
