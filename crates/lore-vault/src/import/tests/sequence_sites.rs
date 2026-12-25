use super::*;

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
