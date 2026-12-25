//! Chapter and volume headings as downloaded TXT files write them: the form
//! rules that know a heading on a line of its own, and the scan of the whole
//! text that also finds headings by their chapter number.

use std::borrow::Cow;
use std::collections::HashSet;

use lore_core::{format_numeral, is_numeral, parse_numeral};

/// Words that are a chapter of their own, longest first, so that `番外篇` is
/// not read as `番外`.
const SPECIAL_HEADINGS: [&str; 19] = [
    "完本感言",
    "完结感言",
    "番外篇",
    "特别篇",
    "序章",
    "序言",
    "序幕",
    "楔子",
    "引子",
    "引言",
    "前言",
    "简介",
    "文案",
    "尾声",
    "后记",
    "终章",
    "大结局",
    "番外",
    "外传",
];

/// Between a marker and its title.
const SEPARATORS: &str = "：:、．.·—-";
const CHAPTER_UNITS: &str = "章节回话";
const VOLUME_UNITS: &str = "卷部集篇册";
const OPENERS: &str = "【[（(「『〈《";
const CLOSERS: &str = "】]）)」』〉》";
const DECORATIONS: &str = "=*~＊～_·•※★☆◆◇■□●○◎-—–";

const VOLUME_SEPARATORS: &str = " \t\u{3000}:：、．.·—-";

/// A chapter number this low after a higher one may be the first chapter of a volume.
pub(super) const RESTART_NUMBER: u64 = 3;

/// How many chapters may be missing before a heading found by its number no
/// longer counts as carrying on from the one before.
pub(super) const SEQUENCE_GAP: u64 = 3;

/// The largest number a heading may carry and still count as one.
const MAX_NUMBER: u64 = 999_999;

/// Longest text from `第N章` to the end of a line that can be a heading found
/// by its number.
const SEQUENCE_MAX_CHARS: usize = 40;

/// Chapter part of a heading line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ChapterHeading {
    pub(super) title: String,
    /// Number after `第` when it parses; notices volumes that start over.
    pub(super) number: Option<u64>,
    /// The number is written with Arabic digits, as in `第6章`.
    pub(super) arabic: bool,
}

/// `第X卷` and the name that may follow it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct VolumeHeading {
    /// Parsed `X`; `第六卷` and `第6卷` are the same volume.
    pub(super) number: Option<u64>,
    /// Designator as written.
    pub(super) label: String,
    /// Text between the designator and a chapter marker, such as `破茧成蝶`.
    pub(super) name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Heading {
    /// `第X章 标题`, `序章`, `楔子`…
    Chapter(ChapterHeading),
    /// `第X卷` or `第X卷 卷名` on a line of its own.
    VolumeHeader(VolumeHeading),
    /// `第X卷 卷名 第Y章 标题`: a chapter that names its volume.
    VolumeChapter(VolumeHeading, ChapterHeading),
    /// `第X章 第Y章 标题`, a volume designator whose `卷` was mistyped as `章`,
    /// as the heading read either way: the whole line, or its `第Y章` part.
    Nested(ChapterHeading, ChapterHeading),
}

/// Characters that take no room on the page: whitespace, the full-width space
/// paragraphs are indented with, and zero-width characters.
pub(super) fn is_invisible(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}'
        )
}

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

/// A unit followed directly by one of these is a measure word in prose:
/// `第一回合他赢了`, `第三节课`, `第一部手机`.
fn unit_is_measure(unit: char, next: char) -> bool {
    matches!(
        (unit, next),
        (
            '回',
            '合' | '来' | '事' | '去' | '访' | '忆' | '顾' | '应' | '答' | '音' | '头' | '过'
        ) | ('节', '课')
            | ('话', '题' | '语')
            | ('部', '分' | '赛' | '游' | '门' | '落' | '是')
            | ('集', '合' | '和')
            | ('篇', '张')
    )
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
fn normalize_marker(line: &str) -> Cow<'_, str> {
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

/// Split off a leading run of numerals, which must not be empty.
fn split_numerals(text: &str) -> Option<(&str, &str)> {
    let end = text
        .char_indices()
        .find(|(_, ch)| !is_numeral(*ch))
        .map_or(text.len(), |(index, _)| index);
    (end > 0).then(|| text.split_at(end))
}

/// The number written in a heading, and whether it used Arabic digits. A run
/// of numerals longer than any book numbers its chapters is not a number.
fn heading_number(numerals: &str) -> (Option<u64>, bool) {
    (
        parse_numeral(numerals).filter(|number| *number <= MAX_NUMBER),
        numerals
            .chars()
            .any(|ch| ch.is_ascii_digit() || ('０'..='９').contains(&ch)),
    )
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

/// A zero-width character, or a sign such sites leave after the chapter
/// number: `第5章！标题` and `第5章\u{200B}标题` are stored as `第5章 标题`.
fn is_junk(ch: char) -> bool {
    (!ch.is_whitespace() && is_invisible(ch)) || "！!～~".contains(ch)
}

/// The title as stored: the heading as written, with one space between the
/// chapter number and a title glued to it (`第7章武经` → `第7章 武经`).
/// `dropped` bytes before `tail` were a bracket around the number or a sign
/// after it, and are left out.
fn titled(text: &str, tail: &str, dropped: usize) -> String {
    let separated = tail
        .chars()
        .next()
        .is_none_or(|first| first.is_whitespace() || SEPARATORS.contains(first));
    // `（上）`, `（续） 归来`: a part number in brackets right after the chapter
    // number reads better without the space.
    let part = tail
        .chars()
        .next()
        .is_some_and(|first| OPENERS.contains(first))
        && tail.chars().take(5).any(|ch| CLOSERS.contains(ch));
    let number = &text[..text.len() - tail.len() - dropped];
    if separated || part {
        return format!("{number}{tail}");
    }
    format!("{number} {tail}")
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
fn is_sentence_note(line: &str) -> bool {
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
    } else if "上中下".contains(first) {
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
        number: if "上中下".contains(first) {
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
fn bare_chapter(title: &str) -> bool {
    let body = title.strip_prefix('第').unwrap_or(title);
    split_numerals(body).is_some_and(|(_, rest)| {
        let Some(unit) = rest.chars().next() else {
            return false;
        };
        CHAPTER_UNITS.contains(unit) && rest[unit.len_utf8()..].is_empty()
    })
}

/// The heading on a line of its own, by its form.
pub(super) fn parse_heading(raw: &str) -> Option<Heading> {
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

/// `第N章标题` at any byte of a line, to the end of the line: the title may
/// hold any punctuation, but must be there and must not announce a chapter,
/// as `第一章到` does.
pub(super) fn parse_by_number(text: &str) -> Option<ChapterHeading> {
    let replaced = text.replace("&nbsp;", " ");
    let spaces = replaced.trim_end_matches(is_invisible);
    let normalized = normalize_marker(spaces);
    let body = normalized.strip_prefix('第')?;
    let (numerals, rest) = split_numerals(body)?;
    let unit = rest.chars().next()?;
    if !CHAPTER_UNITS.contains(unit) {
        return None;
    }
    let written = &rest[unit.len_utf8()..];
    let tail = written.trim_start_matches(|ch| is_invisible(ch) || "！!～~—-".contains(ch));
    // `第一章到`, `第二章到了`: the line announces a chapter. A title that
    // begins with 到 (`到底是谁`) is a title.
    let announces = |tail: &str| {
        tail.strip_prefix('到').is_some_and(|rest| {
            rest.chars()
                .next()
                .is_none_or(|next| !next.is_alphanumeric() || "了啦咯喽".contains(next))
        })
    };
    // A title has a word in it and a full stop, if any, only at its end:
    // `第三章。` and `第三章很快就好。二十分钟内。` are notes to readers.
    let sentence = tail
        .trim_end_matches(|ch: char| {
            ch == '。' || matches!(ch, '"' | '\'' | '”' | '’') || CLOSERS.contains(ch)
        })
        .contains('。');
    if tail.is_empty()
        || sentence
        || announces(tail)
        || tail.chars().all(|ch| !ch.is_alphanumeric())
        || tail
            .chars()
            .next()
            .is_some_and(|next| unit_is_measure(unit, next))
    {
        return None;
    }
    let (number, arabic) = heading_number(numerals);
    let kept = written.trim_start_matches(is_junk);
    Some(ChapterHeading {
        // The tail as written, so that a separator already there is kept as it
        // is; a sign or zero-width character right after the number is left out.
        title: titled(&normalized, kept, written.len() - kept.len()),
        number,
        arabic,
    })
}

/// The title after the chapter number, `别无选择的前进` in `第514章 别无选择的前进`.
fn title_part(title: &str) -> &str {
    let body = title.strip_prefix('第').unwrap_or(title);
    let Some((_, rest)) = split_numerals(body) else {
        return title;
    };
    let unit_len = rest.chars().next().map_or(0, |unit| unit.len_utf8());
    rest[unit_len..].trim_start_matches(|ch| is_invisible(ch) || SEPARATORS.contains(ch))
}

/// Whether chapter number `number` carries on from `expected`, the number
/// after the last heading; a chapter in parts repeats its number.
fn carries_on(number: u64, expected: Option<u64>, title: &str) -> bool {
    let Some(expected) = expected else {
        return false;
    };
    (expected <= number && number <= expected + SEQUENCE_GAP)
        || (number + 1 == expected
            && title_part(title).starts_with(|ch: char| "上中下续（(".contains(ch)))
}

/// Whether the number is one of the few before `expected`: a download that
/// lists chapters out of order prints such a heading after the chapters that
/// follow it, on a line of its own or glued to a paragraph.
fn steps_back(number: u64, expected: Option<u64>) -> bool {
    expected.is_some_and(|expected| number < expected && expected - number <= SEQUENCE_GAP)
}

/// Whether `number` carries on from the stream of chapter numbers: the number
/// after the last heading, or the one a heading that jumped away from the
/// stream left.
fn follows(number: u64, expected: Option<u64>, spare: Option<u64>, title: &str) -> bool {
    carries_on(number, expected, title) || carries_on(number, spare, title)
}

/// The first `第N章` from `from` on that `accepts`.
fn find_by_number(
    line: &str,
    from: usize,
    accepts: impl Fn(u64, &str) -> bool,
) -> Option<(usize, ChapterHeading)> {
    let mut at = from;
    while let Some(found) = line[at..].find('第') {
        let start = at + found;
        let candidate = &line[start..];
        if candidate.len() <= SEQUENCE_MAX_CHARS * 4
            && candidate.chars().count() <= SEQUENCE_MAX_CHARS
            && let Some(heading) = parse_by_number(candidate)
            && heading
                .number
                .is_some_and(|number| accepts(number, &heading.title))
        {
            return Some((start, heading));
        }
        at = start + '第'.len_utf8();
    }
    None
}

/// The title of a heading as stored.
fn title_of(heading: &Heading) -> &str {
    match heading {
        Heading::Chapter(chapter) | Heading::Nested(chapter, _) => &chapter.title,
        Heading::VolumeChapter(_, chapter) => &chapter.title,
        Heading::VolumeHeader(volume) => &volume.label,
    }
}

/// The chapter numbers to expect once `heading` stands: the one after it, and
/// the one expected before it when its number jumped away from the stream.
/// Sites mistype a number now and then (`第一百六十八章直面王族` is chapter
/// 668), and the chapters after it go on with the numbers from before, as
/// `第六百六十九章拔掉王族根基` glued to a paragraph does. The earlier
/// expectation lasts until a heading shows which of the two the book follows.
fn expected_after(
    heading: &Heading,
    expected: Option<u64>,
    spare: Option<u64>,
) -> (Option<u64>, Option<u64>) {
    let after = next_expected(heading, expected);
    let Some(number) = number_of(heading) else {
        return (after, None);
    };
    let title = title_of(heading);
    // Forward, or one of the few numbers before.
    let continues = |from: Option<u64>| {
        from.is_some_and(|from| {
            carries_on(number, Some(from), title) || steps_back(number, Some(from))
        })
    };
    match expected {
        // The stream goes on; an earlier expectation stays only where both fit.
        Some(_) if continues(expected) => (after, spare.filter(|_| continues(spare))),
        // The book came back to the stream a heading had jumped away from.
        Some(_) if continues(spare) => (after, None),
        // A jump: the stream left behind waits beside the new number.
        Some(_) => (after, expected),
        None => (after, None),
    }
}

/// The heading a line comes right behind, while that heading has no text of
/// its own yet.
#[derive(Clone, Copy)]
struct Behind<'a> {
    heading: &'a Heading,
    /// That heading has no text of its own yet.
    empty: bool,
    /// Its number goes back: it may be a site's line that repeats the title of
    /// the chapter before the next heading.
    back: bool,
}

/// What the scan knows when it reads a line.
#[derive(Clone, Copy)]
struct Look<'a> {
    /// The chapter number after the last heading that stands.
    expected: Option<u64>,
    /// The number expected before a heading jumped away from the chapter
    /// numbers; a heading may carry on from it still.
    spare: Option<u64>,
    /// A heading found by its number waits to be settled; nothing may start
    /// over then.
    pending: bool,
    /// That heading has no text yet, so that a line reads as its text first.
    waiting: bool,
    /// Titles of the headings that stand so far, without spaces and punctuation.
    seen: &'a HashSet<String>,
    /// The heading the line comes right behind, while that heading has
    /// nothing under it yet.
    behind: Option<Behind<'a>>,
}

/// A heading as the scan found it on one line.
#[derive(Debug, Clone)]
struct Found {
    heading: Heading,
    /// Byte of the line where the heading starts when it is glued to the end
    /// of the paragraph before it; the text before it is prose.
    glued_at: Option<usize>,
    /// It counts once the chapter turns out to have text: a heading found by
    /// its chapter number rather than by its form, one whose number goes
    /// back, or a special heading that reads as a sentence.
    by_number: bool,
    /// The number the next heading must carry for this one to count: the
    /// first chapter of a volume whose header is missing.
    needs_next: Option<u64>,
    /// The number is exactly the one after the last heading, not one that a
    /// missing chapter skipped over or one that went back.
    exact: bool,
    /// A second heading glued right behind the first on the same line, and
    /// where it starts in the line: `第126章众妙之门，第127章玄黄`.
    second: Option<(usize, ChapterHeading)>,
    /// It comes right behind the heading with this number, which has no text
    /// of its own yet; the heading after the text tells whose text that is.
    doubtful: Option<u64>,
    /// Its form alone makes it stand, so that it is a chapter without text.
    trusted: bool,
}

fn number_of(heading: &Heading) -> Option<u64> {
    match heading {
        Heading::Chapter(chapter) | Heading::VolumeChapter(_, chapter) => chapter.number,
        Heading::Nested(outer, inner) => outer.number.or(inner.number),
        Heading::VolumeHeader(_) => None,
    }
}

/// The heading's title without spaces and punctuation, for telling a repeated
/// heading from a different one.
fn loose_title(heading: &Heading) -> String {
    loose_text(title_of(heading))
}

/// A title without spaces and punctuation, for telling a repeated heading
/// from a different one.
fn loose_text(title: &str) -> String {
    title.chars().filter(|ch| ch.is_alphanumeric()).collect()
}

/// The heading with `number` in place of the chapter number it carries, written
/// as that one was: `第一百六十八章 直面王族`, which is chapter 668, becomes
/// `第六百六十八章 直面王族`.
pub(super) fn renumbered(title: &str, number: u64, arabic: bool) -> Option<String> {
    let body = title.strip_prefix('第')?;
    let (_, rest) = split_numerals(body)?;
    let unit = rest.chars().next()?;
    if !CHAPTER_UNITS.contains(unit) {
        return None;
    }
    let number = u32::try_from(number).ok()?;
    let numerals = if arabic {
        number.to_string()
    } else {
        format_numeral(number)
    };
    Some(format!("第{numerals}{rest}"))
}

/// Whether a heading names the chapter whose title is `title`, as a download
/// does that repeats the title of the chapter after the one before it, glued
/// to its last paragraph.
pub(super) fn names_chapter(heading: &ChapterHeading, title: &str) -> bool {
    loose_text(&heading.title) == loose_text(title)
}

/// Every heading `第N章…` a line holds with the byte it starts at, wherever
/// in the line that is: the heading of a chapter after the one the line sits
/// in, left in the text. One glued behind prose ends within
/// [`SEQUENCE_MAX_CHARS`]; a line that starts with one may be of any length.
pub(super) fn headings_in_line(line: &str) -> impl Iterator<Item = (usize, ChapterHeading)> + '_ {
    let mut whole = parse_by_number(line.trim_matches(is_invisible));
    // Where the whole line's heading starts, so that the scan does not yield
    // it a second time.
    let mut skip = whole
        .is_some()
        .then(|| line.len() - line.trim_start_matches(is_invisible).len());
    let mut at = 0;
    std::iter::from_fn(move || {
        if let Some(heading) = whole.take() {
            return Some((0, heading));
        }
        while let Some(found) = line[at..].find('第') {
            let start = at + found;
            at = start + '第'.len_utf8();
            if skip.is_some_and(|skip| skip == start) {
                skip = None;
                continue;
            }
            let candidate = &line[start..];
            if candidate.chars().count() <= SEQUENCE_MAX_CHARS
                && let Some(heading) = parse_by_number(candidate)
            {
                return Some((start, heading));
            }
        }
        None
    })
}

/// Whether a heading starts with the title of one read before and says more,
/// as sites' notices do: `第一千二百零六章域外落幕，到第一千二百零七章大敌遍地`
/// starts with the title of chapter 1206. A heading repeated as it was is a
/// chapter listed twice.
fn goes_on_from_a_heading(heading: &Heading, seen: &HashSet<String>) -> bool {
    let loose = loose_title(heading);
    seen.iter()
        .any(|title| loose.starts_with(title.as_str()) && loose != *title)
}

/// Whether a line opens with a chapter or volume heading, whichever number
/// and whatever follows it: `第三章的正文。`, `第一章到`, `第三卷写完了`.
fn looks_like_heading(line: &str) -> bool {
    parse_heading(line).is_some()
        || (line.chars().count() <= SEQUENCE_MAX_CHARS
            && line
                .strip_prefix('第')
                .and_then(|body| split_numerals(body))
                .is_some_and(|(_, rest)| {
                    rest.chars().next().is_some_and(|unit| {
                        CHAPTER_UNITS.contains(unit) || VOLUME_UNITS.contains(unit)
                    })
                }))
}

/// A second heading glued right behind the first on the same line,
/// `第126章众妙之门，第127章玄黄`: where it starts in the line, the first
/// heading as it ends there, and the second.
fn second_heading(
    line: &str,
    offset: usize,
    first: &ChapterHeading,
) -> Option<(usize, ChapterHeading, ChapterHeading)> {
    let number = first.number?;
    let body = line.strip_prefix('第')?;
    let (numerals, rest) = split_numerals(body)?;
    let unit_len = rest.chars().next()?.len_utf8();
    let mut at = '第'.len_utf8() + numerals.len() + unit_len;
    while let Some(found) = line.get(at..).and_then(|rest| rest.find('第')) {
        let start = at + found;
        let candidate = &line[start..];
        if candidate.chars().count() <= SEQUENCE_MAX_CHARS
            && let Some(second) = parse_by_number(candidate)
            && second
                .number
                .is_some_and(|next| number < next && next <= number + SEQUENCE_GAP)
        {
            // The first heading ends where the second begins.
            let end = line[..start].trim_end_matches(|ch: char| {
                is_invisible(ch) || SEPARATORS.contains(ch) || ch == '，'
            });
            // `第1206章域外落幕，到第1207章大敌遍地` says where a stretch of
            // chapters ends; the first title does not count to the second.
            if end.ends_with('到') {
                return None;
            }
            let heading = parse_by_number(end)?;
            return Some((offset + start, heading, second));
        }
        at = start + '第'.len_utf8();
    }
    None
}

/// The first chapter heading on a line that starts with one, with a second
/// heading glued behind it when there is one.
fn line_heading(
    line: &str,
    offset: usize,
    heading: ChapterHeading,
) -> (Heading, Option<(usize, ChapterHeading)>) {
    match second_heading(line, offset, &heading) {
        Some((at, first, second)) => (Heading::Chapter(first), Some((at, second))),
        None => (Heading::Chapter(heading), None),
    }
}

fn look<'a>(
    expected: Option<u64>,
    spare: Option<u64>,
    pending: bool,
    waiting: bool,
    seen: &'a HashSet<String>,
    behind: Option<Behind<'a>>,
) -> Look<'a> {
    Look {
        expected,
        spare,
        pending,
        waiting,
        seen,
        behind,
    }
}

fn detect(raw: &str, look: Look<'_>) -> Option<Found> {
    let Look {
        expected,
        spare,
        pending,
        waiting,
        seen,
        behind,
    } = look;
    // A heading right behind another one may be a site's line naming a
    // chapter further on; it waits for the heading after the text under it.
    // One with the next number right behind a heading whose number went back
    // is the heading after a line that repeated a chapter's title, and one
    // that repeats the number before it comes after a note: `第12章明天发`,
    // then `第12章 风起`.
    let skips = |heading: &Heading| {
        let Behind {
            heading: before,
            back,
            ..
        } = behind?;
        let (Heading::Chapter(chapter), Heading::Chapter(previous)) = (heading, before) else {
            return None;
        };
        let (number, before_number) = (chapter.number?, previous.number?);
        // The same heading written again with another number is one chapter.
        let again =
            number < before_number && title_part(&chapter.title) == title_part(&previous.title);
        (number > before_number + 1 || again || (number == before_number + 1 && !back))
            .then_some(before_number)
    };
    let carries = |number: Option<u64>, title: &str| {
        number.is_some_and(|number| follows(number, expected, spare, title))
    };
    let on = |number: u64, title: &str| follows(number, expected, spare, title);
    let line = raw.trim_matches(is_invisible);
    if line.is_empty() {
        return None;
    }
    let offset = line.as_ptr() as usize - raw.as_ptr() as usize;
    let form = (line.chars().count() <= 80)
        .then(|| parse_heading(line))
        .flatten();
    if let Some(heading) = form {
        // A compact line whose number does not carry on may be a note glued in
        // front of the real heading: `第三章完第八十六章生死险境`.
        if let Heading::Chapter(chapter) = &heading
            && expected.is_some()
            && !carries(chapter.number, &chapter.title)
            && title_glued(line)
            && let Some((start, found)) = find_by_number(line, '第'.len_utf8(), on)
        {
            let (heading, second) = line_heading(&line[start..], offset + start, found);
            return Some(Found {
                heading,
                second,
                doubtful: None,
                trusted: false,
                glued_at: Some(offset + start),
                by_number: true,
                needs_next: None,
                exact: false,
            });
        }
        let (heading, second) = match &heading {
            Heading::Chapter(chapter) if chapter.number.is_some() => {
                line_heading(line, offset, chapter.clone())
            }
            _ => (heading, None),
        };
        // A chapter whose number goes back and whose title was already read is
        // the previous chapter's title printed at a chapter's end, as sites do;
        // it is a chapter only if it has text. `简介：这是一个很长的故事。`
        // is the label of the text under it, or a note.
        let trusted = !is_sentence_note(line)
            && !(matches!(&heading, Heading::Chapter(chapter) if !carries(chapter.number, &chapter.title))
                && seen.contains(&loose_title(&heading)));
        let doubtful = (second.is_none()).then(|| skips(&heading)).flatten();
        let by_number = !trusted || doubtful.is_some();
        return Some(Found {
            by_number,
            exact: number_of(&heading).is_some_and(|number| expected == Some(number)),
            heading,
            second,
            doubtful,
            trusted,
            glued_at: None,
            needs_next: None,
        });
    }
    // A heading that starts the line but breaks the form rules, as `第7章武经，道经。` does.
    if line.chars().count() <= SEQUENCE_MAX_CHARS
        && line.starts_with('第')
        && let Some(heading) = parse_by_number(line)
        && let Some(number) = heading.number
    {
        let (heading, second) = line_heading(line, offset, heading);
        let doubtful = (second.is_none()).then(|| skips(&heading)).flatten();
        let found = Found {
            heading,
            second,
            doubtful,
            trusted: false,
            glued_at: None,
            by_number: true,
            needs_next: None,
            exact: expected == Some(number),
        };
        let title = match &found.heading {
            Heading::Chapter(chapter) => chapter.title.as_str(),
            _ => "",
        };
        match expected {
            Some(_) if carries_on(number, expected, title) => return Some(found),
            // The book came back to the numbers a mistyped heading left.
            Some(_) if carries_on(number, spare, title) => {
                return Some(Found {
                    exact: false,
                    ..found
                });
            }
            // The first chapters of a volume that lost its header start over, as
            // does the first chapter of a text whose headings all break the form
            // rules. Nothing else may wait then.
            Some(after) if !pending && number <= RESTART_NUMBER && number < after => {
                return Some(Found {
                    needs_next: Some(number),
                    exact: false,
                    ..found
                });
            }
            None if !pending => {
                return Some(Found {
                    needs_next: Some(number),
                    exact: false,
                    ..found
                });
            }
            // A chapter a few numbers back, in a book that lists them out of
            // order: `第二百三十五章法力大进。` after chapter 237. It counts
            // only with text of its own, so a site's line that repeats the
            // title of a chapter before the next heading stays text.
            Some(after)
                if !waiting
                    && number < after
                    && after - number <= SEQUENCE_GAP
                    && !goes_on_from_a_heading(&found.heading, seen) =>
            {
                return Some(Found {
                    exact: false,
                    ..found
                });
            }
            _ => {}
        }
    }
    // A heading glued to the end of the paragraph before it:
    // `罗彬绞尽脑汁的思第614章再悟`. A line that starts with `第` was read
    // above; a later one may still carry a heading. One a few numbers back
    // counts as it does on a line of its own: only with text of its own.
    let from = if line.starts_with('第') {
        '第'.len_utf8()
    } else {
        0
    };
    let found = find_by_number(line, from, on).or_else(|| {
        (!waiting)
            .then(|| {
                find_by_number(line, from, |number, _| {
                    steps_back(number, expected) || steps_back(number, spare)
                })
            })
            .flatten()
            .filter(|(_, heading)| {
                !goes_on_from_a_heading(&Heading::Chapter(heading.clone()), seen)
            })
    });
    let (start, heading) = found?;
    let candidate = Heading::Chapter(heading.clone());
    // Right behind a heading that has nothing under it yet, the line is a
    // title the site printed once more, with a stray sign in front of it: the
    // chapter's own or the one before (`?第五章十大境界(本章免费)`,
    // `?阳神第一百一十八章龙象法印！`), or one further on. A heading glued to
    // a paragraph ends the paragraph, so it never comes right behind one.
    let printed_again = |behind: Behind<'_>| {
        matches!(
            (number_of(&candidate), number_of(behind.heading)),
            (Some(number), Some(before)) if number <= before || number > before + 1
        )
    };
    if behind
        .filter(|behind| behind.empty)
        .is_some_and(printed_again)
    {
        return None;
    }
    // The line may open with a chapter heading of its own: `第126章众妙之门，第127章玄黄`
    // holds two, while `第1206章域外落幕，到第1207章大敌遍地` is a notice of
    // where a stretch of chapters ends, and `第三卷的风波第10章标题` has prose
    // in front of the heading.
    if start > 0
        && looks_like_heading(line)
        && let Some(first) =
            parse_by_number(line[..start].trim_end_matches(|ch: char| {
                is_invisible(ch) || SEPARATORS.contains(ch) || ch == '，'
            }))
    {
        let (first, second) = line_heading(line, offset, first);
        let number = number_of(&first);
        return second.map(|second| Found {
            exact: expected == number,
            heading: first,
            second: Some(second),
            doubtful: None,
            trusted: false,
            glued_at: None,
            by_number: false,
            needs_next: None,
        });
    }
    let (heading, second) = line_heading(&line[start..], offset + start, heading);
    Some(Found {
        exact: number_of(&heading) == expected,
        heading,
        second,
        doubtful: None,
        trusted: false,
        glued_at: Some(offset + start),
        by_number: true,
        needs_next: None,
    })
}

/// Whether the title follows the chapter number with nothing between them.
fn title_glued(line: &str) -> bool {
    let body = line.strip_prefix('第').unwrap_or(line);
    let Some((_, rest)) = split_numerals(body) else {
        return false;
    };
    let Some(unit) = rest.chars().next() else {
        return false;
    };
    rest[unit.len_utf8()..]
        .chars()
        .next()
        .is_some_and(|next| !next.is_whitespace() && !SEPARATORS.contains(next))
}

#[derive(Default)]
pub(super) struct Scan<'a> {
    /// Lines of the book; a line that carried a heading glued to its end is
    /// cut in two.
    pub(super) lines: Vec<Cow<'a, str>>,
    /// Heading at each line, in order.
    pub(super) headings: Vec<(usize, Heading)>,
    /// Headings cut from the end of the paragraph before them.
    pub(super) cut_headings: usize,
    /// Chapter numbers whose title followed on the next line.
    pub(super) merged_titles: usize,
}

/// The heading that confirms a restart candidate, waiting with it for the
/// heading after it.
struct Confirming<'a> {
    heading: Heading,
    raw: &'a str,
    glued_at: Option<usize>,
    /// Where in the candidate's lines the confirming chapter's own lines begin.
    from: usize,
}

/// A heading that counts only once its chapter has text, with the lines of
/// that chapter, until the chapter proves to have text or the next heading
/// shows it to be prose.
///
/// A restart candidate needs two headings after it that count on from it; the
/// first waits inside it as [`Pending::confirming`], and takes the lines after
/// its own once the second has come.
struct Pending<'a> {
    heading: Heading,
    /// The line the heading was found on.
    raw: &'a str,
    glued_at: Option<usize>,
    /// Lines after the heading's, down to the line being read.
    body: Vec<&'a str>,
    /// The number the next heading must carry for this one to count: the
    /// first chapter of a volume whose header is missing.
    needs_next: Option<u64>,
    exact: bool,
    /// The heading came right behind another one, with this number, that has
    /// no text of its own yet. A site prints the title of a chapter further
    /// on right after a heading (`第297章赶海李氏`, then `第299章长曜宝光洞天`),
    /// so the text under it may be the chapter before; the heading after the
    /// text tells whose it is.
    doubtful: Option<u64>,
    /// Its form alone makes it stand, so that it is a chapter without text.
    trusted: bool,
    /// Its number goes back from the one expected.
    back: bool,
    confirming: Option<Confirming<'a>>,
    /// The chapter has text before the next heading.
    has_text: bool,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Verdict {
    /// The heading stands; its chapter has text.
    Commit,
    /// The line is prose after all.
    Revert,
    /// The line repeats the heading that follows it.
    Drop,
}

fn settle(open: &Pending<'_>, next: Option<&Heading>) -> Verdict {
    if let Some(need) = open.needs_next
        && !next
            .and_then(number_of)
            .is_some_and(|number| need < number && number <= need + SEQUENCE_GAP)
    {
        return Verdict::Revert;
    }
    if !open.has_text
        && open.glued_at.is_none()
        && next.is_some_and(|next| loose_title(next) == loose_title(&open.heading))
    {
        return Verdict::Drop;
    }
    // The heading came right behind another one. The heading after the text
    // counts on from this one: the text is this chapter's, and the heading
    // before was a chapter without text. It counts on from the one before:
    // this heading named a chapter further on, and the text is that chapter's.
    if let (Some(before), Some(number), Some(next)) = (
        open.doubtful,
        number_of(&open.heading),
        next.and_then(number_of),
    ) {
        let counts_on = |from: u64| from < next && next <= from + SEQUENCE_GAP;
        if counts_on(number) {
            return Verdict::Commit;
        }
        if counts_on(before) {
            return Verdict::Revert;
        }
    }
    if open.has_text {
        return Verdict::Commit;
    }
    // One that its form alone makes stand is a chapter without text, as it is
    // when no heading comes right behind it: an entry of a table of contents.
    if open.doubtful.is_some() && open.trusted {
        return Verdict::Commit;
    }
    Verdict::Revert
}

/// Whether `next` is a heading that comes right behind `open`, which has no
/// text yet. `open` keeps its place then and `next` waits, since the text
/// that follows may be `open`'s chapter.
fn skips_ahead(open: &Pending<'_>, next: &Found) -> bool {
    open.glued_at.is_none() && open.needs_next.is_none() && next.doubtful.is_some()
}

/// The last heading written, while nothing but blank lines follow it.
fn fresh_heading<'a>(scan: &'a Scan<'_>) -> Option<&'a Heading> {
    let (index, heading) = scan.headings.last()?;
    scan.lines[index + 1..]
        .iter()
        .all(|line| line.trim_matches(is_invisible).is_empty())
        .then_some(heading)
}

/// The chapter number to expect after a heading.
fn next_expected(heading: &Heading, expected: Option<u64>) -> Option<u64> {
    match heading {
        Heading::VolumeHeader(_) => None,
        Heading::Chapter(chapter) => chapter.number.map(|number| number + 1),
        Heading::VolumeChapter(_, chapter) => chapter.number.map(|number| number + 1),
        // The inner number counts when it carries on; otherwise the outer does.
        Heading::Nested(outer, inner) => {
            if inner.number == expected {
                inner.number.map(|number| number + 1)
            } else {
                outer.number.map(|number| number + 1)
            }
        }
    }
}

/// Whether the next line reads as the title of a bare chapter number.
fn looks_like_title(raw: &str) -> bool {
    let line = raw.trim_matches(is_invisible);
    !line.is_empty()
        && line.chars().count() <= 20
        && !line.contains([
            '。', '！', '？', '…', '，', '；', '：', '!', '?', '.', ',', ';', ':',
        ])
        && !line.starts_with(|ch: char| "“‘\"「『（(【《".contains(ch))
        && parse_heading(line).is_none()
}

/// Whether bare chapter numbers are followed by their title on the next line
/// often enough to read every one of them so.
fn titles_follow_numbers(source: &[&str]) -> bool {
    let mut bare = 0usize;
    let mut followed = 0usize;
    for (index, raw) in source.iter().enumerate() {
        let line = raw.trim_matches(is_invisible);
        if !(line.chars().count() <= 80)
            || !matches!(parse_heading(line), Some(Heading::Chapter(ref chapter)) if bare_chapter(&chapter.title))
        {
            continue;
        }
        bare += 1;
        let next = source[index + 1..]
            .iter()
            .find(|next| !next.trim_matches(is_invisible).is_empty());
        if next.is_some_and(|next| looks_like_title(next)) {
            followed += 1;
        }
    }
    followed >= 2 && followed * 2 >= bare
}

/// Read the text: its lines, cut where a heading was glued to the end of a
/// paragraph, and the heading on each line.
pub(super) fn scan_headings(text: &str) -> Scan<'_> {
    let source: Vec<&str> = text.split('\n').collect();
    let merge_titles = titles_follow_numbers(&source);
    let mut scan = Scan::default();
    // Lines taken into the title of the heading before them.
    let mut taken: Vec<usize> = Vec::new();
    let mut expected: Option<u64> = None;
    // The number expected before a heading jumped away from the chapter numbers.
    let mut spare: Option<u64> = None;
    let mut seen: HashSet<String> = HashSet::new();
    // The heading that waits for text of its own, if any.
    let mut open: Option<Pending<'_>> = None;
    let mut index = 0;
    while index < source.len() {
        let raw = source[index];
        if taken.binary_search(&index).is_ok() {
            index += 1;
            continue;
        }
        let pending = open.is_some();
        let waiting = open.as_ref().is_some_and(|open| !open.has_text);
        // The heading this line comes right behind: one that waits with no
        // text of its own yet, or the last one written with nothing under it.
        let behind = match open.as_ref() {
            Some(top) if !top.has_text && top.needs_next.is_none() && top.glued_at.is_none() => {
                Some(Behind {
                    heading: &top.heading,
                    empty: true,
                    back: top.back,
                })
            }
            Some(_) => None,
            None => fresh_heading(&scan).map(|heading| Behind {
                heading,
                empty: true,
                back: false,
            }),
        };
        // The heading after a restart candidate confirms it with the next number, or goes on with the chapters before it.
        let (mut found, confirms) = match open.as_ref().and_then(|open| open.needs_next) {
            Some(need) => {
                let need = open
                    .as_ref()
                    .and_then(|open| open.confirming.as_ref())
                    .and_then(|confirming| number_of(&confirming.heading))
                    .unwrap_or(need);
                match detect(
                    raw,
                    look(Some(need), spare, pending, waiting, &seen, behind),
                )
                .filter(|found| {
                    number_of(&found.heading)
                        .is_some_and(|number| need < number && number <= need + SEQUENCE_GAP)
                }) {
                    found @ Some(_) => (found, true),
                    None => (
                        detect(raw, look(expected, spare, pending, waiting, &seen, behind)),
                        false,
                    ),
                }
            }
            // While a heading that came right behind another one waits, the
            // next heading is read against the number after the one before:
            // that is the heading that shows the waiting one to be a site's line.
            None => (
                detect(
                    raw,
                    look(
                        open.as_ref()
                            .and_then(|open| match open.doubtful {
                                Some(before) => Some(before + 1),
                                None => number_of(&open.heading).map(|number| number + 1),
                            })
                            .map_or(expected, Some),
                        spare,
                        pending,
                        waiting,
                        &seen,
                        behind,
                    ),
                ),
                false,
            ),
        };
        // The line was taken as a heading that confirms a restart candidate.
        let mut held = false;
        if let (Some(top), Some(line_found)) = (open.as_mut(), found.clone())
            && confirms
        {
            if let Some(confirming) = top.confirming.take() {
                // The second confirming heading: the candidate stands, and the
                // first takes the lines after it.
                let mut candidate = open.take().unwrap();
                // The candidate keeps the lines before the confirming heading's,
                // and the text before that heading on its line.
                let body = candidate.body.split_off(confirming.from);
                candidate.body.extend(
                    confirming
                        .glued_at
                        .map(|at| confirming.raw[..at].trim_end_matches(is_invisible))
                        .filter(|prefix| !prefix.is_empty()),
                );
                write_pending(&mut scan, &candidate, Verdict::Commit);
                seen.insert(loose_title(&candidate.heading));
                let promoted = Pending {
                    has_text: body
                        .iter()
                        .any(|line| !line.trim_matches(is_invisible).is_empty()),
                    heading: confirming.heading,
                    raw: confirming.raw,
                    glued_at: confirming.glued_at,
                    body,
                    needs_next: None,
                    exact: true,
                    doubtful: None,
                    trusted: true,
                    back: false,
                    confirming: None,
                };
                expected = next_expected(&promoted.heading, expected);
                spare = None;
                open = Some(promoted);
                // Read again as the heading after the one that was promoted.
                let behind = open.as_ref().map(|top| Behind {
                    heading: &top.heading,
                    empty: !top.has_text,
                    back: top.back,
                });
                found = detect(raw, look(expected, spare, false, false, &seen, behind));
            } else {
                // The first heading that counts on from the candidate waits inside it.
                top.confirming = Some(Confirming {
                    heading: line_found.heading,
                    raw,
                    glued_at: line_found.glued_at,
                    from: top.body.len(),
                });
                held = true;
            }
        }
        if held {
            index += 1;
            continue;
        }
        if let Some(top) = open.as_mut() {
            let verdict = settle(top, found.as_ref().map(|found| &found.heading));
            if found.is_none() {
                let line = raw.trim_matches(is_invisible);
                // A line that reads as a heading is not the text of a heading
                // found out of sequence.
                top.has_text |= !line.is_empty() && (top.exact || !looks_like_heading(line));
                top.body.push(raw);
                index += 1;
                continue;
            }
            // A heading found by its number that has no text may still head
            // the text that follows, when the next heading skips over the
            // number after it; that one waits for the heading after the text.
            let stands = verdict == Verdict::Commit
                || (verdict == Verdict::Revert
                    && found.as_ref().is_some_and(|next| skips_ahead(top, next)));
            if stands {
                let committed = open.take().unwrap();
                write_pending(&mut scan, &committed, Verdict::Commit);
                seen.insert(loose_title(&committed.heading));
                (expected, spare) = expected_after(&committed.heading, expected, spare);
            } else {
                let reverted = open.take().unwrap();
                write_pending(&mut scan, &reverted, verdict);
                // The line is text after all: read it again against the headings that stand.
                found = detect(raw, look(expected, spare, false, false, &seen, None));
            }
        }
        let Some(found) = found else {
            scan.lines.push(Cow::Borrowed(raw));
            index += 1;
            continue;
        };
        // Two headings on one line confirm each other.
        if let Some((second_at, second)) = found.second {
            let start = found
                .glued_at
                .unwrap_or(raw.len() - raw.trim_start_matches(is_invisible).len());
            // The text before them belongs to the chapter before.
            let prefix = raw[..start].trim_end_matches(is_invisible);
            if !prefix.is_empty() {
                scan.lines.push(Cow::Borrowed(prefix));
            }
            let first = raw[start..second_at].trim_end_matches(is_invisible);
            scan.lines.push(Cow::Borrowed(first));
            scan.headings
                .push((scan.lines.len() - 1, found.heading.clone()));
            seen.insert(loose_title(&found.heading));
            let second = Heading::Chapter(second);
            scan.lines.push(Cow::Borrowed(
                raw[second_at..].trim_end_matches(is_invisible),
            ));
            scan.headings.push((scan.lines.len() - 1, second.clone()));
            seen.insert(loose_title(&second));
            let (_, kept) = expected_after(&found.heading, expected, spare);
            expected = next_expected(&second, expected);
            spare = kept;
            if found.glued_at.is_some() {
                scan.cut_headings += 1;
            }
            index += 1;
            continue;
        }
        if found.by_number {
            // The text before a glued heading belongs to the chapter before it,
            // unless the line turns out to be prose.
            if let Some(at) = found.glued_at {
                let prefix = raw[..at].trim_end_matches(is_invisible);
                if !prefix.is_empty() {
                    scan.lines.push(Cow::Borrowed(prefix));
                }
            }
            let number = number_of(&found.heading);
            open = Some(Pending {
                heading: found.heading,
                raw,
                glued_at: found.glued_at,
                body: Vec::new(),
                needs_next: found.needs_next,
                exact: found.exact,
                doubtful: found.doubtful,
                trusted: found.trusted,
                back: number.is_some_and(|number| expected.is_some_and(|after| number < after)),
                confirming: None,
                has_text: false,
            });
        } else {
            let mut heading = found.heading;
            // `第514章` on one line and its title on the next.
            if merge_titles
                && let Heading::Chapter(chapter) = &heading
                && bare_chapter(&chapter.title)
                && let Some(next) = (index + 1..source.len())
                    .find(|next| !source[*next].trim_matches(is_invisible).is_empty())
                && looks_like_title(source[next])
            {
                let title = source[next].trim_matches(is_invisible);
                heading = Heading::Chapter(ChapterHeading {
                    title: format!("{} {title}", chapter.title),
                    ..chapter.clone()
                });
                taken.push(next);
                scan.merged_titles += 1;
            }
            seen.insert(loose_title(&heading));
            scan.lines.push(Cow::Borrowed(raw));
            scan.headings.push((scan.lines.len() - 1, heading.clone()));
            (expected, spare) = expected_after(&heading, expected, spare);
        }
        index += 1;
    }
    if let Some(open) = open.take() {
        let verdict = settle(&open, None);
        write_pending(&mut scan, &open, verdict);
    }
    scan
}

fn write_pending<'a>(scan: &mut Scan<'a>, open: &Pending<'a>, verdict: Verdict) {
    // The line of a confirming heading sits between the candidate's own lines
    // and the ones after it.
    let body = |scan: &mut Scan<'a>| match &open.confirming {
        Some(confirming) => {
            let lines = open.body[..confirming.from]
                .iter()
                .chain(std::iter::once(&confirming.raw))
                .chain(open.body[confirming.from..].iter());
            scan.lines.extend(lines.map(|line| Cow::Borrowed(*line)));
        }
        None => {
            scan.lines
                .extend(open.body.iter().map(|line| Cow::Borrowed(*line)));
        }
    };
    match verdict {
        Verdict::Commit => {
            let heading_line = match open.glued_at {
                Some(at) => Cow::Borrowed(open.raw[at..].trim_end_matches(is_invisible)),
                None => Cow::Borrowed(open.raw),
            };
            scan.lines.push(heading_line);
            scan.headings
                .push((scan.lines.len() - 1, open.heading.clone()));
            if open.glued_at.is_some() {
                scan.cut_headings += 1;
            }
            body(scan);
        }
        Verdict::Revert => {
            // The line goes back into the text as it was written.
            if open.glued_at.is_some() {
                scan.lines.pop();
            }
            scan.lines.push(Cow::Borrowed(open.raw));
            body(scan);
        }
        // A heading found by its number on a line of its own, with no chapter
        // under it and the same heading again after it.
        Verdict::Drop => body(scan),
    }
}
