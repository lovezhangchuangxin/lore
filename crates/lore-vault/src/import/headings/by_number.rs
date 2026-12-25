//! Headings found by their chapter number, wherever in the line they sit,
//! and the rules that tell whether a number carries on from the one before.

use std::borrow::Cow;

use lore_core::format_numeral;

use super::line::normalize_marker;
use super::{
    CHAPTER_UNITS, CLOSERS, ChapterHeading, Heading, SEPARATORS, SEQUENCE_GAP, SEQUENCE_MAX_CHARS,
    heading_number, is_invisible, is_junk, loose_text, split_numerals, titled, unit_is_measure,
};

/// `第N章标题` at any byte of a line, to the end of the line: the title may
/// hold any punctuation, but must be there and must not announce a chapter,
/// as `第一章到` does.
pub(super) fn parse_by_number(text: &str) -> Option<ChapterHeading> {
    let replaced: Cow<'_, str> = if text.contains("&nbsp;") {
        Cow::Owned(text.replace("&nbsp;", " "))
    } else {
        Cow::Borrowed(text)
    };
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
pub(super) fn title_part(title: &str) -> &str {
    let body = title.strip_prefix('第').unwrap_or(title);
    let Some((_, rest)) = split_numerals(body) else {
        return title;
    };
    let unit_len = rest.chars().next().map_or(0, |unit| unit.len_utf8());
    rest[unit_len..].trim_start_matches(|ch| is_invisible(ch) || SEPARATORS.contains(ch))
}

/// Whether chapter number `number` carries on from `expected`, the number
/// after the last heading; a chapter in parts repeats its number.
pub(super) fn carries_on(number: u64, expected: Option<u64>, title: &str) -> bool {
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
pub(super) fn steps_back(number: u64, expected: Option<u64>) -> bool {
    expected.is_some_and(|expected| number < expected && expected - number <= SEQUENCE_GAP)
}

/// Whether `number` carries on from the stream of chapter numbers: the number
/// after the last heading, or the one a heading that jumped away from the
/// stream left.
pub(super) fn follows(number: u64, expected: Option<u64>, spare: Option<u64>, title: &str) -> bool {
    carries_on(number, expected, title) || carries_on(number, spare, title)
}

/// The heading with `number` in place of the chapter number it carries, written
/// as that one was: `第一百六十八章 直面王族`, which is chapter 668, becomes
/// `第六百六十八章 直面王族`.
pub(in crate::import) fn renumbered(title: &str, number: u64, arabic: bool) -> Option<String> {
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
pub(in crate::import) fn names_chapter(heading: &ChapterHeading, title: &str) -> bool {
    loose_text(&heading.title) == loose_text(title)
}

/// Every heading `第N章…` a line holds with the byte it starts at, wherever
/// in the line that is: the heading of a chapter after the one the line sits
/// in, left in the text. One glued behind prose ends within
/// [`SEQUENCE_MAX_CHARS`]; a line that starts with one may be of any length.
pub(in crate::import) fn headings_in_line(
    line: &str,
) -> impl Iterator<Item = (usize, ChapterHeading)> + '_ {
    let trimmed = line.trim_matches(is_invisible);
    // A line without `第` holds no heading, and nearly every line holds none.
    let mut whole = if line.contains('第') {
        parse_by_number(trimmed)
    } else {
        None
    };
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

/// The chapter number to expect after a heading.
pub(super) fn next_expected(heading: &Heading, expected: Option<u64>) -> Option<u64> {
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
