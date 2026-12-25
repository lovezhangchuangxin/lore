//! Tables of contents at the start of a book, and titles the file repeats:
//! the chapters that carry a heading but no text because the chapter stands
//! elsewhere.

use std::borrow::Cow;

use lore_core::is_numeral;

use crate::import::book::RawChapter;
use crate::import::headings::{Heading, VolumeHeading, is_invisible};

/// A table of contents repeats a title with its page number after dot leaders
/// or a space: `第一章 初入………………1`, `第一章 初入 1`.
fn without_page_number(title: &str) -> &str {
    let is_leader = |ch: char| "…·.．~～-—_".contains(ch);
    let without_digits =
        title.trim_end_matches(|ch: char| ch.is_ascii_digit() || ('０'..='９').contains(&ch));
    let before = without_digits.trim_end_matches(is_invisible);
    if before.is_empty() || before.len() == title.len() {
        return title;
    }
    // Digits glued to the title are part of it: `第3章 45` is a chapter called 45.
    let spaced = before.len() < without_digits.len();
    if spaced || before.ends_with(is_leader) {
        before.trim_end_matches(|ch: char| is_leader(ch) || is_invisible(ch))
    } else {
        title
    }
}

/// Drop the chapters that carry a heading but no text because the same chapter
/// appears elsewhere: the entries of a table of contents, which lists titles
/// before the book, and a heading some sites repeat after its chapter with a
/// colon attached. Titles match give or take spacing and punctuation. Returns
/// the heading lines of the entries dropped for a later repeat.
pub(super) fn drop_empty_duplicates(chapters: &mut Vec<RawChapter>) -> Vec<usize> {
    // The title without its chapter number, so that `第1392章 连杀` and
    // `第一千三百九十二章 连杀` are one chapter the file names twice.
    let key = |chapter: &RawChapter| {
        let title = without_page_number(chapter.title.as_deref().unwrap_or_default());
        let text = title
            .strip_prefix('第')
            .filter(|_| chapter.number.is_some())
            .map_or(title, |body| {
                let numerals = body
                    .char_indices()
                    .find(|(_, ch)| !is_numeral(*ch))
                    .map_or(0, |(index, _)| index);
                let unit = body[numerals..]
                    .chars()
                    .next()
                    .map_or(0, |unit| unit.len_utf8());
                &body[numerals + unit..]
            });
        (
            chapter.number,
            text.chars()
                .filter(|ch| ch.is_alphanumeric())
                .collect::<String>(),
        )
    };
    let mut loose_titles: Vec<(Option<u64>, String)> = chapters.iter().map(key).collect();
    let mut entries = Vec::new();
    let mut index = 0;
    while index < chapters.len() {
        let title = &loose_titles[index];
        let repeated_later = loose_titles[index + 1..].iter().any(|later| later == title);
        let repeats_previous = index > 0
            && chapters[index - 1].placement == chapters[index].placement
            && &loose_titles[index - 1] == title;
        if chapters[index].body.trim().is_empty() && (repeated_later || repeats_previous) {
            if repeated_later {
                entries.push(chapters[index].line);
            }
            chapters.remove(index);
            loose_titles.remove(index);
        } else {
            index += 1;
        }
    }
    entries
}

/// Volume headers that belong to a table of contents at the start of the book.
///
/// Such a table lists chapter titles without text, and often the volume titles
/// too; one that lists only its volumes shows two or more volume headers in a
/// row, with no text between them, before the first chapter. A volume header
/// read as real would make every chapter after the table belong to the last
/// volume listed. A volume header is part of the table when the next chapter
/// heading is one of the dropped entries and the book has more than one of
/// them; a heading that merely repeats once is not a table. Returns their lines
/// and titles.
pub(super) fn toc_volume_headers(
    lines: &[Cow<'_, str>],
    headings: &[(usize, Heading)],
    entries: &[usize],
) -> Vec<(usize, String)> {
    let title = |volume: &VolumeHeading| match &volume.name {
        Some(name) => format!("{} {}", volume.label, name),
        None => volume.label.clone(),
    };
    let mut headers: Vec<(usize, String)> = Vec::new();
    // Volume headers in a row before the first chapter, with nothing but blank
    // lines between them: a volume of the book has chapters or text of its own.
    let row = headings
        .iter()
        .take_while(|(_, heading)| matches!(heading, Heading::VolumeHeader(_)))
        .count();
    let row = if row >= 2
        && headings[..row].windows(2).all(|pair| {
            lines[pair[0].0 + 1..pair[1].0]
                .iter()
                .all(|line| line.trim().is_empty())
        }) {
        row
    } else {
        0
    };
    headers.extend(
        headings[..row]
            .iter()
            .filter_map(|(line, heading)| match heading {
                Heading::VolumeHeader(volume) => Some((*line, title(volume))),
                _ => None,
            }),
    );
    let Some(&last) = entries.last() else {
        return headers;
    };
    if entries.len() < 2 {
        return headers;
    }
    for (index, (line, heading)) in headings.iter().enumerate().skip(row) {
        if *line >= last {
            break;
        }
        let Heading::VolumeHeader(volume) = heading else {
            continue;
        };
        let next_chapter = headings[index + 1..]
            .iter()
            .find(|(_, heading)| !matches!(heading, Heading::VolumeHeader(_)));
        if next_chapter.is_some_and(|(line, _)| entries.contains(line)) {
            headers.push((*line, title(volume)));
        }
    }
    headers
}
