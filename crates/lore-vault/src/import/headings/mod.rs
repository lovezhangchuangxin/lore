//! Chapter and volume headings as downloaded TXT files write them: the form
//! rules that know a heading on a line of its own, and the scan of the whole
//! text that also finds headings by their chapter number.

mod by_number;
mod detect;
mod line;
mod scan;

use lore_core::{is_numeral, parse_numeral};

pub(super) use by_number::{headings_in_line, names_chapter, renumbered};
pub(super) use scan::{Scan, scan_headings};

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

/// The title of a heading as stored.
fn title_of(heading: &Heading) -> &str {
    match heading {
        Heading::Chapter(chapter) | Heading::Nested(chapter, _) => &chapter.title,
        Heading::VolumeChapter(_, chapter) => &chapter.title,
        Heading::VolumeHeader(volume) => &volume.label,
    }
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
