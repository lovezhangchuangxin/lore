use super::*;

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
    let result = import_book_from_txt(&writer(&root), &file, "天黑").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = &tree.books[0];
    assert!(book.volumes.is_empty());
    let chapters = loose(&root, "天黑");
    let shown: Vec<(&str, &str)> = chapters
        .iter()
        .map(|(title, body)| (title.as_str(), body.as_str()))
        .collect();
    assert_eq!(
        shown,
        vec![
            ("天黑", "# 天黑\n书头广告\n"),
            (
                "第1章 你是谁？",
                "# 第1章 你是谁？\n灯油灌口。\n罗彬绞尽脑汁的思\n"
            ),
            ("第2章 再悟", "# 第2章 再悟\n这里是浮龟山。\n他救了\n"),
            (
                "第三章 到来！",
                "# 第三章 到来！\n第三章的正文。\n第二章到。！\n"
            ),
            (
                "第四章 荒庐",
                "# 第四章 荒庐\n第四章的正文。\n第251章三更，求月票冲起\n"
            ),
            ("第252章 美丽的对手", "# 第252章 美丽的对手\n正文。\n"),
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
    import_book_from_txt(&writer(&root), &file, "求票").unwrap();
    assert_eq!(
        loose(&root, "求票"),
        vec![
            (
                "第一章 开始".to_string(),
                "# 第一章 开始\n正文一。\n第二章求票，今天没了\n".to_string()
            ),
            (
                "第二章 真的来了".to_string(),
                "# 第二章 真的来了\n正文二。\n".to_string()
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
    import_book_from_txt(&writer(&root), &file, "空格").unwrap();
    assert_eq!(
        loose(&root, "空格"),
        vec![
            (
                "第三章 开始".to_string(),
                "# 第三章 开始\n正文一。\n他走了\n".to_string()
            ),
            (
                "第四章 归来！".to_string(),
                "# 第四章 归来！\n正文二。\n".to_string()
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
    import_book_from_txt(&writer(&root), &file, "缺章").unwrap();
    assert_eq!(
        loose(&root, "缺章"),
        vec![
            (
                "第10章 甲".to_string(),
                "# 第10章 甲\n正文。\n一句话\n".to_string()
            ),
            (
                "第13章 丙".to_string(),
                "# 第13章 丙\n正文十三。\n一句话第18章戊\n正文。\n".to_string()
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
    import_book_from_txt(&writer(&root), &file, "上下").unwrap();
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
    import_book_from_txt(&writer(&root), &file, "卷内").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    import_book_from_txt(&writer(&root), &file, "双粘").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
        "# 第127章 玄黄\n正文七。\n"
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
    import_book_from_txt(&writer(&root), &file, "遮天").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "完美").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "遮天2").unwrap();
    assert_eq!(
        loose(&root, "遮天2"),
        vec![
            (
                "第36章 甲".to_string(),
                "# 第36章 甲\n正文六。\n“我是邪祟，别信我的话\n".to_string()
            ),
            (
                "第37章 开始，中途，最后，信息！".to_string(),
                "# 第37章 开始，中途，最后，信息！\n正文七。\n罗彬却搓了搓胳膊\n".to_string()
            ),
            (
                "第38章 “能影响山的人，会被猎取。”".to_string(),
                "# 第38章 “能影响山的人，会被猎取。”\n正文八。\n".to_string()
            ),
            (
                "第一千二百零六章 域外落幕".to_string(),
                "# 第一千二百零六章 域外落幕\n第一千二百零六章域外落幕，到第一千二百零七章大敌遍地\n晚霞洒落。\n"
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
    import_book_from_txt(&writer(&root), &file, "遮天3").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
        "# 第442章 扑朔迷离\n正文九。\n第二章到了，第三章会很晚，大家明天早上看\n"
    );
    assert_eq!(
        body("第四百四十三章 狠人传承者"),
        "# 第四百四十三章 狠人传承者\n正文十。\n"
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
    let result = import_book_from_txt(&writer(&root), &file, "阳神").unwrap();
    assert_eq!(
        loose(&root, "阳神"),
        vec![
            // Display order: 第二百… sorts before 第236….
            (
                "第二百三十五章 法力大进。".to_string(),
                "# 第二百三十五章 法力大进。\n真空大手印。\n番茄傍晚六点会更新第238章。\n\
                 第二章到，第三章很快就好。二十分钟内。r1152\ns\n"
                    .to_string()
            ),
            (
                "第236章 炼化雷劫高手".to_string(),
                "# 第236章 炼化雷劫高手\n正文。\n".to_string()
            ),
            (
                "第237章 炼化雷劫高手！下".to_string(),
                "# 第237章 炼化雷劫高手！下\n?阳神\n".to_string()
            ),
            (
                "第238章 大结局".to_string(),
                "# 第238章 大结局\n正文。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "苟在初圣").unwrap();
    assert_eq!(
        loose(&root, "苟在初圣"),
        vec![
            (
                "第296章 真是一群剑种啊！".to_string(),
                "# 第296章 真是一群剑种啊！\n正文零。\n".to_string()
            ),
            (
                "第297章 赶海李氏（第四更补！）".to_string(),
                "# 第297章 赶海李氏（第四更补！）\n第299章长曜宝光洞天\n正文一。\n".to_string()
            ),
            (
                "第298章 越级偷袭，所向披靡！".to_string(),
                "# 第298章 越级偷袭，所向披靡！\n第300章惊悚一幕，再遇昂霄！\n\
                 【长曜宝光洞天】\n正文二。\n"
                    .to_string()
            ),
            (
                "第299章 长曜宝光洞天".to_string(),
                "# 第299章 长曜宝光洞天\n第301章人在剑阁心初圣\n正文三。\n".to_string()
            ),
            (
                "第300章 惊悚一幕，再遇昂霄！".to_string(),
                "# 第300章 惊悚一幕，再遇昂霄！\n正文四。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "空章").unwrap();
    assert_eq!(
        loose(&root, "空章"),
        vec![
            (
                "第18章 铺垫".to_string(),
                "# 第18章 铺垫\n正文零。\n".to_string()
            ),
            (
                "第19章 只有标题".to_string(),
                "# 第19章 只有标题\n".to_string()
            ),
            (
                "第21章 跳了一章".to_string(),
                "# 第21章 跳了一章\n正文甲。\n".to_string()
            ),
            (
                "第22章 继续".to_string(),
                "# 第22章 继续\n正文乙。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "阳神2").unwrap();
    let tree = scan_vault(&root).unwrap();
    let book = tree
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
    let result = import_book_from_txt(&writer(&root), &file, "阳神").unwrap();
    assert_eq!(
        loose(&root, "阳神"),
        vec![
            (
                "第4章 玉亲王".to_string(),
                "# 第4章 玉亲王\n正文一。\n".to_string()
            ),
            (
                "第5章 十大境界".to_string(),
                "# 第5章 十大境界\n?第五章十大境界(本章免费)\n“妖……”\n".to_string()
            ),
            (
                "第119章 大威天龙菩萨观".to_string(),
                "# 第119章 大威天龙菩萨观\n?阳神第一百一十八章龙象法印！\n_看书就来＼泡＼书＼吧＼_无弹窗度快_。／／netbsp;“不错，我爷爷就是柔然大国师。”\n".to_string()
            ),
            (
                "第120章 开天辟地".to_string(),
                "# 第120章 开天辟地\n正文三。\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "苟在初圣").unwrap();
    assert_eq!(
        loose(&root, "苟在初圣"),
        vec![(
            "第394章 憋屈的仙灵".to_string(),
            "# 第394章 憋屈的仙灵\n‘还好我早就跑路了！’\n“.畜生啊！”\n第395章全都带走！\n内容还在处理中,请稍后重第396章炼界之初（第四更！）\n内容还在处理中,请稍后重第397章七曜天急了\n内容还在处理中,请稍后重第398章劫数频至\n内容还在处理中,请稍后重第399章事在人为！\n内容还在处理中,请稍后重第400章一剑开天，筑基圆满！\n内容还在处理中,请稍后重更新放到晚上八点，五更！\n欸，我可真是个大善人！\n『还在连载中...』\n".to_string()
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
    let result = import_book_from_txt(&writer(&root), &file, "书").unwrap();
    assert_eq!(
        loose(&root, "书"),
        vec![
            (
                "第一章 甲".to_string(),
                "# 第一章 甲\n正文一。\n第18446744073709551615章 独行者\n正文二。\n他走了\n"
                    .to_string()
            ),
            (
                "第三章 乙".to_string(),
                "# 第三章 乙\n正文三。\n第18446744073709551615卷 起风\n".to_string()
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
