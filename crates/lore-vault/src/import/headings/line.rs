//! A heading on a line of its own, known by its form: `第X章 标题`, `第X卷`,
//! the special words such as `序章`, `Chapter 1`, and what sites wrap them in.

use std::borrow::Cow;

use lore_core::{is_numeral, parse_numeral};

use super::{
    CHAPTER_UNITS, CLOSERS, ChapterHeading, DECORATIONS, Heading, MAX_NUMBER, OPENERS, SEPARATORS,
    SPECIAL_HEADINGS, VOLUME_SEPARATORS, VOLUME_UNITS, VolumeHeading, heading_number, is_invisible,
    is_junk, split_numerals, titled, unit_is_measure,
};

/// `上卷`、`中册`、`下卷`: a volume marked by its place instead of a number.
const POSITION_UNITS: &str = "上中下";

/// Characters of a numeral written the formal or the compound way, as the
/// plain numeral of the same value.
fn plain_numeral(ch: char) -> Option<&'static str> {
    match ch {
        '壹' => Some("一"),
        '贰' | '貳' => Some("二"),
        '叁' | '參' => Some("三"),
        '肆' => Some("四"),
        '伍' => Some("五"),
        '陆' | '陸' => Some("六"),
        '柒' => Some("七"),
        '捌' => Some("八"),
        '玖' => Some("九"),
        '拾' => Some("十"),
        '佰' => Some("百"),
        '仟' => Some("千"),
        '兩' => Some("两"),
        '萬' => Some("万"),
        '億' => Some("亿"),
        '廿' => Some("二十"),
        '卅' => Some("三十"),
        _ => None,
    }
}

/// The first byte of `text` that holds one of `set`.
fn first_in(text: &str, set: &str) -> Option<usize> {
    text.char_indices()
        .find(|(_, ch)| set.contains(*ch))
        .map(|(index, _)| index)
}

/// What sites wrap a heading in: `【第一章 初入】`, `=====第四章 再会=====`,
/// `【书名】【作者】第1章 标题`.
fn strip_decorations(line: &str) -> &str {
    let starts_heading = |text: &str| {
        let Some(first) = text.chars().next() else {
            return false;
        };
        first == '第'
            || OPENERS.contains(first)
            || first.is_ascii_alphabetic()
            || SPECIAL_HEADINGS.iter().any(|word| text.starts_with(word))
    };
    let mut line = line.trim_matches(is_invisible);
    for _ in 0..4 {
        let before = line;
        // A bracketed banner in front of the heading, as long as a heading follows it.
        while let Some(first) = line.chars().next()
            && OPENERS.contains(first)
            && let Some(close) =
                first_in(&line[first.len_utf8()..], CLOSERS).filter(|close| *close <= 60)
        {
            let rest = line[first.len_utf8() + close..]
                .trim_start_matches(|ch| CLOSERS.contains(ch))
                .trim_start_matches(is_invisible);
            if !starts_heading(rest) {
                break;
            }
            line = rest;
        }
        line = line.trim_start_matches(|ch| DECORATIONS.contains(ch) || OPENERS.contains(ch));
        line = line.trim_end_matches(|ch| DECORATIONS.contains(ch));
        // A closing bracket that nothing in the line opens wraps the heading.
        let unopened = line
            .chars()
            .filter(|ch| CLOSERS.contains(*ch))
            .count()
            .saturating_sub(line.chars().filter(|ch| OPENERS.contains(*ch)).count());
        for _ in 0..unopened {
            line = line.trim_end_matches(|ch| CLOSERS.contains(ch));
        }
        line = line.trim_matches(is_invisible);
        if line == before {
            break;
        }
    }
    line
}

/// `正文 第一章 初入`, `正文卷 第二章 夜雨`: a marker sites write before the text.
fn strip_body_marker(line: &str) -> &str {
    let rest = line
        .strip_prefix("正文卷")
        .or_else(|| line.strip_prefix("正文"))
        .map_or(line, |rest| rest.trim_start_matches(is_invisible));
    if rest.starts_with('第') { rest } else { line }
}

/// `第 1 章`, `第　二　章` and `第壹章` as `第1章` and `第二章`, so that the
/// number parses and titles look alike.
pub(super) fn normalize_marker(line: &str) -> Cow<'_, str> {
    let Some(after) = line.strip_prefix('第') else {
        return Cow::Borrowed(line);
    };
    let mut numerals = String::new();
    let mut changed = false;
    let mut unit_at = after.len();
    for (index, ch) in after.char_indices() {
        if ch.is_whitespace() || is_invisible(ch) {
            changed = true;
        } else if let Some(plain) = plain_numeral(ch) {
            numerals.push_str(plain);
            changed = true;
            unit_at = index + ch.len_utf8();
        } else if is_numeral(ch) {
            numerals.push(ch);
            unit_at = index + ch.len_utf8();
        } else {
            unit_at = index;
            break;
        }
    }
    let unit = after[unit_at..].chars().next().unwrap_or(' ');
    if !changed || !(CHAPTER_UNITS.contains(unit) || VOLUME_UNITS.contains(unit)) {
        return Cow::Borrowed(line);
    }
    Cow::Owned(format!("第{numerals}{}", &after[unit_at..]))
}

fn prepare_line(raw: &str) -> Cow<'_, str> {
    if !raw.contains("&nbsp;") {
        return normalize_marker(strip_body_marker(strip_decorations(raw)));
    }
    // Sites' pages leave `&nbsp;` between the words of a title once scraped.
    let spaces = raw.replace("&nbsp;", " ");
    Cow::Owned(normalize_marker(strip_body_marker(strip_decorations(&spaces))).into_owned())
}

fn valid_heading_tail(tail: &str, whole: &str, allow_compact: bool) -> bool {
    if tail.is_empty() {
        return true;
    }
    // No chapter title ends a sentence: "第一章.(未完待续。。)" is a note to readers.
    if tail.contains('。') {
        return false;
    }
    // "第一章到" and "第二章到~~~" announce a chapter to readers; no chapter is called "到".
    let mut words = tail.chars().filter(|ch| ch.is_alphanumeric());
    if words.next() == Some('到') && words.next().is_none() {
        return false;
    }
    let first = tail.chars().next().unwrap_or(' ');
    if first.is_whitespace() || SEPARATORS.contains(first) {
        return true;
    }
    if !allow_compact {
        // Special headings such as "番外一" may be followed directly by a
        // numeral, but prose like "番外会在完结后发布" is not a heading.
        return is_numeral(first)
            && tail.chars().count() <= 12
            && !tail.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ',']);
    }
    // Compact titles such as "第一章初入" are common in downloaded TXT files.
    // Keep the heuristic short and reject lines that read like prose.
    whole.chars().count() <= 30
        && !whole.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ','])
}

/// `第Y章 标题`; the leading `第` may be dropped after a volume designator.
fn parse_chapter_part(text: &str) -> Option<ChapterHeading> {
    let text = text.trim_matches(is_invisible);
    let body = text.strip_prefix('第').unwrap_or(text);
    let (numerals, rest) = split_numerals(body)?;
    let unit = rest.chars().next()?;
    if !CHAPTER_UNITS.contains(unit) {
        return None;
    }
    let mut tail = &rest[unit.len_utf8()..];
    if tail
        .chars()
        .next()
        .is_some_and(|next| unit_is_measure(unit, next))
    {
        return None;
    }
    // A bracket that wrapped the number: `《第二章》再会`.
    let mut dropped = tail.chars().next().map_or(0, |next| {
        usize::from(CLOSERS.contains(next)) * next.len_utf8()
    });
    tail = &tail[dropped..];
    let start = tail;
    tail = tail.trim_start_matches(is_junk);
    dropped += start.len() - tail.len();
    // `第一章！`: a bare number with a sign after it is a reader's note.
    if tail.is_empty() && start.len() != tail.len() {
        return None;
    }
    if !valid_heading_tail(tail, text, true) {
        return None;
    }
    let (number, arabic) = heading_number(numerals);
    Some(ChapterHeading {
        title: titled(text, tail, dropped),
        number,
        arabic,
    })
}

/// Split the text after a volume designator into the volume name and the
/// chapter marker that follows it, if there is one.
fn find_chapter_marker(tail: &str) -> Option<(&str, &str)> {
    for (index, ch) in tail.char_indices() {
        let after_di = tail[index..].strip_prefix('第');
        // Without `第` the number must stand on its own: `二十四章 标题`, not `百章斩`.
        if after_di.is_none() && (!is_numeral(ch) || !tail[..index].ends_with(char::is_whitespace))
        {
            continue;
        }
        let Some((_, rest)) = split_numerals(after_di.unwrap_or(&tail[index..])) else {
            continue;
        };
        let Some(unit) = rest.chars().next() else {
            continue;
        };
        if !CHAPTER_UNITS.contains(unit) {
            continue;
        }
        let after_unit = &rest[unit.len_utf8()..];
        if after_unit
            .chars()
            .next()
            .is_some_and(|next| unit_is_measure(unit, next))
        {
            continue;
        }
        if after_di.is_none()
            && !(after_unit.is_empty() || after_unit.starts_with(char::is_whitespace))
        {
            continue;
        }
        return Some((&tail[..index], &tail[index..]));
    }
    None
}

/// Volume name without the separators and quotes around it.
fn trim_volume_name(text: &str) -> &str {
    let trimmed =
        text.trim_matches(|ch: char| ch.is_whitespace() || VOLUME_SEPARATORS.contains(ch));
    trimmed
        .trim_matches(|ch| matches!(ch, '“' | '”' | '‘' | '’' | '"' | '「' | '」' | '『' | '』'))
        .trim()
}

/// `第二卷 (完)`, `第三卷（完结）`: a volume's end, not its beginning.
fn volume_ends(name: &str) -> bool {
    let inner =
        name.trim_matches(|ch| OPENERS.contains(ch) || CLOSERS.contains(ch) || is_invisible(ch));
    matches!(
        inner,
        "完" | "完结" | "完本" | "结束" | "全文完" | "全本完" | "终" | "终章"
    )
}

/// Volume names are short and never end a sentence; longer or punctuated text
/// after `第X卷` is something the author wrote to readers. A name that is
/// followed by a chapter marker may not contain a comma either, as in
/// `第三卷写完了，第四章明天发`.
fn is_clean_volume_name(name: &str, inline: bool) -> bool {
    if name.chars().count() > 16 || name.contains(['。', '！', '？', '…', '!', '?']) {
        return false;
    }
    !inline || !name.contains(['，', ','])
}

fn parse_volume_line(numerals: &str, tail: &str, unit: char) -> Option<Heading> {
    let (number, _) = heading_number(numerals);
    let designator = VolumeHeading {
        number,
        label: format!("第{numerals}{unit}"),
        name: None,
    };
    if let Some((before, chapter)) = find_chapter_marker(tail) {
        let name = trim_volume_name(before);
        if !name.is_empty() && (!is_clean_volume_name(name, true) || volume_ends(name)) {
            return None;
        }
        let name = (!name.is_empty()).then(|| name.to_string());
        return parse_chapter_part(chapter)
            .map(|chapter| Heading::VolumeChapter(VolumeHeading { name, ..designator }, chapter));
    }
    if !valid_heading_tail(tail, &designator.label, false) {
        return None;
    }
    let name = trim_volume_name(tail);
    if !name.is_empty() && (!is_clean_volume_name(name, false) || volume_ends(name)) {
        return None;
    }
    Some(Heading::VolumeHeader(VolumeHeading {
        name: (!name.is_empty()).then(|| name.to_string()),
        ..designator
    }))
}

/// A chapter heading inside the title of a chapter heading, as in
/// `第十七章 第五章 真灵` or `第二十四章 雾岩星主 第七章 第一次出手`.
fn nested_chapter(tail: &str) -> Option<&str> {
    let (name, chapter) = find_chapter_marker(tail)?;
    is_clean_volume_name(trim_volume_name(name), true).then_some(chapter)
}

/// `简介：这是一个很长的故事。`, `前言：本书纯属虚构。`: a special heading that
/// reads as a sentence is the label of the text under it, or a note; it is a
/// chapter only when it has text of its own.
pub(super) fn is_sentence_note(line: &str) -> bool {
    line.ends_with('。')
        && SPECIAL_HEADINGS
            .iter()
            .any(|word| line.strip_prefix(word).is_some_and(|tail| !tail.is_empty()))
}

fn parse_special(line: &str) -> Option<Heading> {
    let tail = SPECIAL_HEADINGS
        .iter()
        .find_map(|word| line.strip_prefix(word))?;
    if !special_tail_ok(tail, line) {
        return None;
    }
    // `简介：` is the chapter 简介, not a title that ends in a colon.
    let title = if tail
        .chars()
        .all(|ch| is_invisible(ch) || SEPARATORS.contains(ch))
    {
        &line[..line.len() - tail.len()]
    } else {
        line
    };
    Some(Heading::Chapter(ChapterHeading {
        title: title.to_string(),
        number: None,
        arabic: false,
    }))
}

fn special_tail_ok(tail: &str, whole: &str) -> bool {
    if tail.is_empty() {
        return true;
    }
    let first = tail.chars().next().unwrap_or(' ');
    // `番外 小剧场` is a heading; a longer line after `简介：` or `文案：` is
    // the blurb itself and reads as a sentence, which is text.
    if first.is_whitespace() || SEPARATORS.contains(first) {
        return whole.chars().count() <= 30;
    }
    // `尾声。`, `序章，神秘的女婴。`, `番外（上）`: punctuation or a bracket,
    // then a short title.
    if !first.is_alphanumeric() {
        let title = tail.trim_start_matches(|ch: char| !ch.is_alphanumeric());
        return whole.chars().count() <= 30 && title.chars().count() <= 20;
    }
    is_numeral(first)
        && tail.chars().count() <= 12
        && !tail.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ','])
}

/// `卷一 江湖`: the volume unit before its number; `上卷 风起`, `下册`: no number.
fn parse_volume_before_number(line: &str) -> Option<Heading> {
    let first = line.chars().next()?;
    let label_len = if VOLUME_UNITS.contains(first) {
        let (_, rest) = split_numerals(&line[first.len_utf8()..])?;
        if rest
            .chars()
            .next()
            .is_some_and(|next| unit_is_measure(first, next))
        {
            return None;
        }
        line.len() - rest.len()
    } else if POSITION_UNITS.contains(first) {
        let second = line[first.len_utf8()..].chars().next()?;
        VOLUME_UNITS
            .contains(second)
            .then_some(first.len_utf8() + second.len_utf8())?
    } else {
        return None;
    };
    let (label, tail) = line.split_at(label_len);
    if !valid_heading_tail(tail, label, false) {
        return None;
    }
    let name = trim_volume_name(tail);
    if !name.is_empty() && (!is_clean_volume_name(name, false) || volume_ends(name)) {
        return None;
    }
    Some(Heading::VolumeHeader(VolumeHeading {
        number: if POSITION_UNITS.contains(first) {
            None
        } else {
            parse_numeral(&label[first.len_utf8()..])
        },
        label: label.to_string(),
        name: (!name.is_empty()).then(|| name.to_string()),
    }))
}

fn parse_roman(text: &str) -> Option<u64> {
    if text.is_empty()
        || text.len() > 8
        || !text
            .chars()
            .all(|ch| "ivxlcdm".contains(ch.to_ascii_lowercase()))
    {
        return None;
    }
    let value = |ch: char| match ch.to_ascii_lowercase() {
        'i' => 1,
        'v' => 5,
        'x' => 10,
        'l' => 50,
        'c' => 100,
        'd' => 500,
        _ => 1000,
    };
    let mut total = 0u64;
    let mut highest = 0u64;
    for ch in text.chars().rev() {
        let digit = value(ch);
        total = if digit < highest {
            total - digit
        } else {
            total + digit
        };
        highest = highest.max(digit);
    }
    Some(total)
}

/// The number after `Chapter` or `Part`: Arabic or Roman.
fn english_number(text: &str) -> Option<(u64, &str)> {
    let end = text
        .char_indices()
        .find(|(_, ch)| !(ch.is_ascii_alphanumeric()))
        .map_or(text.len(), |(index, _)| index);
    let (token, rest) = text.split_at(end);
    if token.is_empty() || token.len() > 8 {
        return None;
    }
    if token.bytes().all(|byte| byte.is_ascii_digit()) {
        return token.parse().ok().map(|number| (number, rest));
    }
    parse_roman(token).map(|number| (number, rest))
}

/// `Chapter 1 Title`, `Part II Title`, `Prologue`.
fn parse_english(line: &str) -> Option<Heading> {
    if line.chars().count() > 60 {
        return None;
    }
    let word_end = line
        .find(|ch: char| !ch.is_ascii_alphabetic())
        .unwrap_or(line.len());
    let rest = line[word_end..].trim_start_matches(is_invisible);
    let word = line[..word_end].to_ascii_lowercase();
    let tail_ok = |tail: &str| {
        tail.is_empty()
            || tail
                .chars()
                .next()
                .is_some_and(|first| first.is_whitespace() || SEPARATORS.contains(first))
    };
    let title = || ChapterHeading {
        title: line.to_string(),
        number: None,
        arabic: false,
    };
    match word.as_str() {
        "chapter" => {
            let (number, tail) = english_number(rest)?;
            if !tail_ok(tail) {
                return None;
            }
            Some(Heading::Chapter(ChapterHeading {
                number: Some(number),
                arabic: rest.starts_with(|ch: char| ch.is_ascii_digit()),
                ..title()
            }))
        }
        "part" | "book" | "volume" => {
            let (number, tail) = english_number(rest)?;
            if !tail_ok(tail) {
                return None;
            }
            let (designator, name) = line.split_at(line.len() - tail.len());
            let name = trim_volume_name(name);
            Some(Heading::VolumeHeader(VolumeHeading {
                number: Some(number),
                label: designator.trim_end().to_string(),
                name: (!name.is_empty()).then(|| name.to_string()),
            }))
        }
        "prologue" | "epilogue" | "interlude" | "preface" | "foreword" | "afterword"
        | "introduction" => {
            let separated = rest
                .chars()
                .next()
                .is_some_and(|first| SEPARATORS.contains(first));
            (rest.is_empty() || (line.chars().count() <= 30 && separated))
                .then(|| Heading::Chapter(title()))
        }
        _ => None,
    }
}

/// Whether a heading is a bare chapter number, `第514章`, with no title.
pub(super) fn bare_chapter(title: &str) -> bool {
    let body = title.strip_prefix('第').unwrap_or(title);
    split_numerals(body).is_some_and(|(_, rest)| {
        let Some(unit) = rest.chars().next() else {
            return false;
        };
        CHAPTER_UNITS.contains(unit) && rest[unit.len_utf8()..].is_empty()
    })
}

/// Whether a heading can begin with `ch`, once what sits in front of it is
/// stripped: `第`, a special word, a volume unit or `上`/`中`/`下`, an English
/// word; or the `正文` marker, a decoration, a bracket or `&nbsp;` before one
/// of those.
fn can_begin_heading(ch: char) -> bool {
    ch == '第'
        || ch == '正'
        || ch == '&'
        || ch.is_ascii_alphabetic()
        || OPENERS.contains(ch)
        || DECORATIONS.contains(ch)
        || VOLUME_UNITS.contains(ch)
        || POSITION_UNITS.contains(ch)
        || SPECIAL_HEADINGS.iter().any(|word| word.starts_with(ch))
}

/// The heading on a line of its own, by its form.
pub(super) fn parse_heading(raw: &str) -> Option<Heading> {
    // Prose that begins with none of the characters a heading can begin with
    // is not a heading; most lines are such prose.
    if !raw
        .trim_start_matches(is_invisible)
        .starts_with(can_begin_heading)
    {
        return None;
    }
    let prepared = prepare_line(raw);
    let line = prepared.as_ref();
    if line.is_empty() || line.chars().count() > 80 {
        return None;
    }
    if let Some(heading) = parse_special(line) {
        return Some(heading);
    }
    if let Some(heading) = parse_volume_before_number(line) {
        return Some(heading);
    }
    if let Some(heading) = parse_english(line) {
        return Some(heading);
    }
    let after_di = line.strip_prefix('第')?;
    let (numerals, rest) = split_numerals(after_di)?;
    // A number no book gives its chapters or volumes is damage, not a heading.
    if parse_numeral(numerals).is_some_and(|number| number > MAX_NUMBER) {
        return None;
    }
    let unit = rest.chars().next()?;
    let tail = &rest[unit.len_utf8()..];
    if tail
        .chars()
        .next()
        .is_some_and(|next| unit_is_measure(unit, next))
    {
        return None;
    }
    match unit {
        '卷' | '部' | '集' | '篇' | '册' => parse_volume_line(numerals, tail, unit),
        '章' | '回' | '节' | '话' => {
            let chapter = parse_chapter_part(line)?;
            Some(match nested_chapter(tail) {
                Some(inner) => Heading::Nested(chapter, parse_chapter_part(inner)?),
                None => Heading::Chapter(chapter),
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The title of the heading of a line, as it is stored.
    fn title_of(line: &str) -> String {
        match parse_heading(line).unwrap_or_else(|| panic!("{line:?} is not a heading")) {
            Heading::Chapter(chapter) | Heading::Nested(chapter, _) => chapter.title,
            Heading::VolumeChapter(_, chapter) => chapter.title,
            Heading::VolumeHeader(volume) => volume.label,
        }
    }

    /// `parse_heading` turns away a line whose first character is not one a
    /// heading can begin with. These are all the kinds a heading can begin
    /// with; when one is added, the gate has to let it through.
    #[test]
    fn every_kind_of_heading_passes_the_gate() {
        let mut cases: Vec<(String, String)> = [
            ("第一章 初入", "第一章 初入"),
            ("第 1 章 初入", "第1章 初入"),
            ("第一卷 风起", "第一卷"),
            ("　第一章 初入", "第一章 初入"),
            ("正文 第一章 初入", "第一章 初入"),
            ("正文卷 第二章 夜雨", "第二章 夜雨"),
            ("&nbsp;&nbsp;第一章 初入", "第一章 初入"),
            ("【书名】【作者】第1章 标题", "第1章 标题"),
            ("=正文 第一章 初入", "第一章 初入"),
            ("Chapter 1 Title", "Chapter 1 Title"),
            ("Part II Title", "Part II"),
            ("Book 2 Title", "Book 2"),
            ("Volume III Title", "Volume III"),
            ("Prologue", "Prologue"),
            ("Epilogue", "Epilogue"),
            ("Interlude: A rest", "Interlude: A rest"),
        ]
        .into_iter()
        .map(|(line, title)| (line.to_string(), title.to_string()))
        .collect();
        for word in SPECIAL_HEADINGS {
            cases.push(((*word).into(), (*word).into()));
        }
        for unit in VOLUME_UNITS.chars() {
            cases.push((format!("{unit}一 江湖"), format!("{unit}一")));
        }
        for place in POSITION_UNITS.chars() {
            cases.push((format!("{place}卷 风起"), format!("{place}卷")));
        }
        for decoration in DECORATIONS.chars() {
            cases.push((
                format!("{decoration}第一章 初入{decoration}"),
                "第一章 初入".into(),
            ));
        }
        for (open, close) in OPENERS.chars().zip(CLOSERS.chars()) {
            cases.push((format!("{open}第一章 初入{close}"), "第一章 初入".into()));
        }
        for (line, expected) in &cases {
            assert_eq!(title_of(line), *expected, "{line:?}");
        }

        // Prose is no heading: the first three are turned away by the gate,
        // the last two begin with a character it admits and are not headings.
        for line in [
            "",
            "　　",
            "他转身看向窗外。",
            "第二天一早，他便动身了。",
            "x 第1章 标题",
        ] {
            assert_eq!(parse_heading(line), None, "{line:?}");
        }
    }
}
