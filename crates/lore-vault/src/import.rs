use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use lore_core::{format_numeral, is_numeral, read_text_file};

use crate::error::VaultError;
use crate::headings::{
    ChapterHeading, Heading, RESTART_NUMBER, SEQUENCE_GAP, Scan, VolumeHeading, headings_in_line,
    is_invisible, names_chapter, renumbered, scan_headings,
};
use crate::model::{ImportBookResult, ImportDocumentResult, ImportReport};
use crate::ops::ordinary_parent_for_import;
use crate::ops::unique_document_target;
use crate::paths::{
    CONTENT_DIR, LORE_DIR, canonical_root, clean_title, exists, sanitize_stem, staging_sibling,
    unique_child, validate_entry_name,
};
use crate::scan::scan_vault;

/// A stretch of another volume this short, enclosed by the same volume on both
/// sides, is made of misplaced chapters.
const MISPLACED_HEADINGS: usize = 3;

/// Whether two headings designate the same volume.
fn same_volume(left: &VolumeHeading, right: &VolumeHeading) -> bool {
    match (left.number, right.number) {
        (Some(left), Some(right)) => left == right,
        _ => left.label == right.label,
    }
}

fn volume_key(heading: &Heading) -> Option<String> {
    match heading {
        Heading::Chapter(_) | Heading::Nested(..) => None,
        Heading::VolumeHeader(volume) | Heading::VolumeChapter(volume, _) => Some(
            volume
                .number
                .map_or_else(|| volume.label.clone(), |number| number.to_string()),
        ),
    }
}

/// Headings that name a volume other than the one the text is in.
///
/// Downloaded novels sometimes carry chapters of one volume inside another.
/// Such a heading is filed under the volume it names but must not become the
/// current volume, or chapters without a prefix after it would follow. A
/// stretch of at most [`MISPLACED_HEADINGS`] headings enclosed by the same other
/// volume is such a misplacement; otherwise only the longest stretch of a
/// volume owns its place. A heading that goes on with the chapter numbers of
/// the volume it sits in is not misplaced but mistitled, see [`Splitter`].
fn misplaced_headings(headings: &[(usize, Heading)]) -> Vec<bool> {
    // Consecutive headings of one volume form a stretch; plain chapters do not break it.
    let mut stretches: Vec<(String, usize)> = Vec::new();
    let mut stretch_of: Vec<Option<usize>> = Vec::with_capacity(headings.len());
    for (_, heading) in headings {
        let Some(key) = volume_key(heading) else {
            stretch_of.push(None);
            continue;
        };
        match stretches.last_mut() {
            Some((last, count)) if *last == key => *count += 1,
            _ => stretches.push((key, 1)),
        }
        stretch_of.push(Some(stretches.len() - 1));
    }

    let mut misplaced = vec![false; stretches.len()];
    loop {
        let mut merged = false;
        for start in 0..stretches.len() {
            if misplaced[start] {
                continue;
            }
            let key = &stretches[start].0;
            let mut enclosed = 0usize;
            let mut found = false;
            for index in start + 1..stretches.len() {
                if misplaced[index] {
                    continue;
                }
                if &stretches[index].0 == key {
                    found = enclosed > 0 && enclosed <= MISPLACED_HEADINGS;
                    break;
                }
                enclosed += stretches[index].1;
            }
            if found {
                for index in start + 1..stretches.len() {
                    if &stretches[index].0 == key {
                        break;
                    }
                    misplaced[index] = true;
                }
                merged = true;
                break;
            }
        }
        if !merged {
            break;
        }
    }

    // Stretches of a volume separated only by misplaced ones read as one, and
    // the longest of them owns the volume's place in the book.
    let mut runs: Vec<(String, usize, usize)> = Vec::new();
    let mut run_of: Vec<Option<usize>> = vec![None; stretches.len()];
    for (index, (key, count)) in stretches.iter().enumerate() {
        if misplaced[index] {
            continue;
        }
        match runs.last_mut() {
            Some((last, total, _)) if *last == *key => *total += count,
            _ => runs.push((key.clone(), *count, index)),
        }
        run_of[index] = Some(runs.len() - 1);
    }
    let mut longest: HashMap<&str, usize> = HashMap::new();
    for (index, (key, total, _)) in runs.iter().enumerate() {
        let better = longest
            .get(key.as_str())
            .is_none_or(|best| runs[*best].1 < *total);
        if better {
            longest.insert(key.as_str(), index);
        }
    }
    for (index, (key, _)) in stretches.iter().enumerate() {
        let elsewhere = run_of[index].is_some_and(|run| longest.get(key.as_str()) != Some(&run));
        misplaced[index] |= elsewhere;
    }

    stretch_of
        .into_iter()
        .map(|stretch| stretch.is_some_and(|index| misplaced[index]))
        .collect()
}

/// Chapter text as stored: one paragraph on each line, without the
/// indentation paragraphs carry in downloaded files and without blank lines.
fn normalize_body(lines: &[&str]) -> String {
    let mut kept = Vec::with_capacity(lines.len());
    for line in lines {
        let line = line.trim_matches(is_invisible);
        if !line.is_empty() {
            kept.push(line);
        }
    }
    kept.join("\n")
}

/// Where an imported chapter sits under `正文/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Placement {
    /// Directly under `正文/`, outside every volume.
    Loose,
    /// Before the first volume heading; may still join an inferred volume.
    Leading,
    /// In the volume at this index of `ParsedBook::volumes`.
    Volume(usize),
}

struct RawChapter {
    /// `None` for a volume preface, which takes the volume's name as its title.
    title: Option<String>,
    placement: Placement,
    number: Option<u64>,
    arabic: bool,
    body: String,
    /// Line of the heading this chapter starts at; `usize::MAX` without a heading.
    line: usize,
}

struct ParsedBook {
    chapters: Vec<RawChapter>,
    /// Volume folder titles in order of first appearance, inferred volumes last.
    volumes: Vec<String>,
    /// Number of trailing `volumes` entries inferred from chapter numbers.
    inferred: usize,
    /// Volumes a table of contents listed that no chapter was filed under.
    undivided: Vec<String>,
    /// No chapter heading was found; the whole text is one chapter.
    fallback: bool,
    /// What the import report says beyond the counts.
    notes: Vec<String>,
}

/// State while walking the lines between headings.
struct Splitter<'a> {
    lines: &'a [Cow<'a, str>],
    /// Volume designators in order of first appearance; `name` is always `None`.
    volumes: Vec<VolumeHeading>,
    /// How often each name was given to a volume at its own place in the book,
    /// in order of first appearance.
    name_counts: Vec<Vec<(String, usize)>>,
    /// First name a volume received from a misplaced heading, kept only for a
    /// volume that is never named at its own place.
    stray_names: Vec<Option<String>>,
    /// Volume that chapters without a prefix belong to.
    current: Option<usize>,
    /// Number of the last chapter opened in the current volume.
    last_number: Option<u64>,
    /// Number of the last chapter opened anywhere in the book.
    last_any: Option<u64>,
    /// Volume whose header was just read; text before its first chapter is its preface.
    preface_volume: Option<usize>,
    chapters: Vec<RawChapter>,
    open: Option<(RawChapter, Vec<&'a str>)>,
    preamble: Vec<&'a str>,
    preface: Vec<&'a str>,
    consumed: usize,
}

impl<'a> Splitter<'a> {
    /// Send the lines before `heading` to the chapter being filled, to the
    /// preface of the volume just announced, or to the preamble.
    fn absorb(&mut self, heading: usize) {
        let chunk: Vec<&'a str> = self.lines[self.consumed..heading]
            .iter()
            .map(|line| line.as_ref())
            .collect();
        if let Some((_, body)) = self.open.as_mut() {
            body.extend_from_slice(&chunk);
        } else if self.preface_volume.is_some() {
            self.preface.extend_from_slice(&chunk);
        } else {
            self.preamble.extend_from_slice(&chunk);
        }
        self.consumed = heading + 1;
    }

    fn close_chapter(&mut self) {
        if let Some((mut chapter, body)) = self.open.take() {
            chapter.body = normalize_body(&body);
            self.chapters.push(chapter);
        }
    }

    /// Text between a volume header and its first chapter becomes a chapter of
    /// that volume, named after the volume.
    fn flush_preface(&mut self) {
        let body = normalize_body(&self.preface);
        self.preface.clear();
        if let (Some(index), false) = (self.preface_volume, body.is_empty()) {
            self.chapters.push(RawChapter {
                title: None,
                placement: Placement::Volume(index),
                number: None,
                arabic: false,
                body,
                line: usize::MAX,
            });
        }
    }

    fn start_chapter(&mut self, line: usize, heading: &ChapterHeading, placement: Placement) {
        self.open = Some((
            RawChapter {
                title: Some(heading.title.clone()),
                placement,
                number: heading.number,
                arabic: heading.arabic,
                body: String::new(),
                line,
            },
            Vec::new(),
        ));
        self.last_any = heading.number;
        // Only the current volume's own chapters say which number it is at; a
        // misplaced chapter filed under another volume does not.
        if matches!((placement, self.current), (Placement::Volume(index), Some(current)) if index == current)
        {
            self.last_number = heading.number;
        }
    }

    fn enter_volume(&mut self, volume: &VolumeHeading, misplaced: bool) -> usize {
        let index = match self
            .volumes
            .iter()
            .position(|slot| same_volume(slot, volume))
        {
            Some(index) => index,
            None => {
                self.volumes.push(VolumeHeading {
                    name: None,
                    ..volume.clone()
                });
                self.name_counts.push(Vec::new());
                self.stray_names.push(None);
                self.volumes.len() - 1
            }
        };
        if let Some(name) = &volume.name {
            if misplaced {
                self.stray_names[index].get_or_insert_with(|| name.clone());
            } else {
                let counts = &mut self.name_counts[index];
                match counts
                    .iter_mut()
                    .find(|(seen, _)| seen.as_str() == name.as_str())
                {
                    Some((_, count)) => *count += 1,
                    None => counts.push((name.clone(), 1)),
                }
            }
        }
        if !misplaced {
            self.current = Some(index);
        }
        index
    }

    /// The name each volume was given most often at its own place; the first
    /// name breaks a tie, and a name from a misplaced heading serves a volume
    /// that has no other.
    fn volume_names(&self) -> Vec<Option<String>> {
        self.name_counts
            .iter()
            .zip(&self.stray_names)
            .map(|(counts, stray)| {
                counts
                    .iter()
                    .enumerate()
                    .min_by_key(|(position, (_, count))| (Reverse(*count), *position))
                    .map_or(stray.clone(), |(_, (name, _))| Some(name.clone()))
            })
            .collect()
    }

    fn new(lines: &'a [Cow<'a, str>]) -> Self {
        Self {
            lines,
            volumes: Vec::new(),
            name_counts: Vec::new(),
            stray_names: Vec::new(),
            current: None,
            last_number: None,
            last_any: None,
            preface_volume: None,
            chapters: Vec::new(),
            open: None,
            preamble: Vec::new(),
            preface: Vec::new(),
            consumed: 0,
        }
    }

    /// Read the whole text, leaving out the headings whose lines are in `ignored`.
    fn run(&mut self, headings: &[(usize, Heading)], misplaced: &[bool], ignored: &[usize]) {
        for ((line, heading), misplaced) in headings.iter().zip(misplaced) {
            self.absorb(*line);
            self.flush_preface();
            if ignored.contains(line) {
                continue;
            }
            // A misplaced volume header names no volume here, so the text
            // around it keeps flowing into the chapter being filled.
            let stray_header = *misplaced && matches!(heading, Heading::VolumeHeader(_));
            if !stray_header {
                self.close_chapter();
            }
            match heading {
                Heading::Chapter(chapter) => self.start_chapter(
                    *line,
                    chapter,
                    self.current.map_or(Placement::Leading, Placement::Volume),
                ),
                Heading::VolumeHeader(volume) => {
                    let index = self.enter_volume(volume, *misplaced);
                    if !*misplaced {
                        self.preface_volume = Some(index);
                        self.last_number = None;
                    }
                }
                Heading::VolumeChapter(volume, chapter) => {
                    // A misplaced heading that goes on with the chapter numbers of
                    // the current volume is mistitled, not misplaced: `第二十四卷 第二十五章`
                    // after `第十四卷 第二十四章` is that volume's twenty-fifth chapter.
                    // Only a stretch misplaced by [`misplaced_headings`] qualifies: a
                    // book that numbers its chapters across volumes goes on like this at
                    // every volume head.
                    let goes_on = chapter
                        .number
                        .zip(self.last_number)
                        .is_some_and(|(number, last)| number == last + 1);
                    let index = match self.current.filter(|_| *misplaced && goes_on) {
                        Some(current) => current,
                        None => self.enter_volume(volume, *misplaced),
                    };
                    self.start_chapter(*line, chapter, Placement::Volume(index));
                }
                Heading::Nested(outer, inner) => {
                    // The line names the chapter whose number goes on with the
                    // book's, `第八十六章` in `第三章 完第八十六章生死险境`;
                    // otherwise it is an ordinary chapter with an odd title.
                    let goes_on = inner
                        .number
                        .zip(self.last_any)
                        .is_some_and(|(number, last)| number == last + 1);
                    let chapter = if goes_on { inner } else { outer };
                    self.start_chapter(
                        *line,
                        chapter,
                        self.current.map_or(Placement::Leading, Placement::Volume),
                    );
                }
            }
        }
        self.absorb(self.lines.len());
        self.flush_preface();
        self.close_chapter();
    }

    /// The chapters read, with the text before the first heading in front as a
    /// chapter of its own so that nothing is lost.
    fn take_chapters(&mut self, source_title: &str) -> Vec<RawChapter> {
        let preamble = normalize_body(&self.preamble);
        let mut chapters = std::mem::take(&mut self.chapters);
        if !preamble.is_empty() {
            chapters.insert(
                0,
                RawChapter {
                    title: Some(source_title.to_string()),
                    placement: Placement::Loose,
                    number: None,
                    arabic: false,
                    body: preamble,
                    line: usize::MAX,
                },
            );
        }
        chapters
    }
}

/// Group the chapters that precede every volume heading.
///
/// Some novels number chapters from one in each volume but lost their volume
/// headers. A number falling back to [`RESTART_NUMBER`] or below after a higher
/// one starts a new volume only when the chapter after it counts on from there;
/// otherwise it is a misnumbered chapter. The volumes are named `第一卷`,
/// `第二卷`… in order. The chapters before the first such start stay outside
/// every volume when their first number is too high to open a volume with, as
/// a "latest chapter" notice at the top of a download is. A book that never
/// starts over keeps its chapters directly under `正文/`.
fn infer_volumes(chapters: &mut [RawChapter], volume_count: usize) -> Vec<String> {
    // Numbered chapters before every volume header, in order.
    let numbered: Vec<(usize, u64, bool)> = chapters
        .iter()
        .enumerate()
        .filter_map(|(index, chapter)| {
            let arabic = chapter.arabic;
            (chapter.placement == Placement::Leading)
                .then_some(chapter.number)
                .flatten()
                .map(|number| (index, number, arabic))
        })
        .collect();
    // Positions in `numbered` where a volume starts.
    let starts: Vec<usize> = (1..numbered.len())
        .filter(|&position| {
            let (number, previous) = (numbered[position].1, numbered[position - 1].1);
            number < previous
                && number <= RESTART_NUMBER
                && numbered
                    .get(position + 1)
                    .is_some_and(|&(_, next, _)| next == number + 1)
        })
        .collect();
    // The chapters before the first start are no volume when they do not begin low.
    if numbered.is_empty() {
        return Vec::new();
    }
    let notice_before = usize::from(numbered[0].1 > RESTART_NUMBER);
    if starts.len() + 1 < 2 + notice_before {
        return Vec::new();
    }
    let mut volumes: Vec<String> = Vec::new();
    let mut position = 0;
    let mut group: Option<usize> = None;
    for (index, chapter) in chapters.iter_mut().enumerate() {
        if chapter.placement != Placement::Leading {
            continue;
        }
        if numbered
            .get(position)
            .is_some_and(|&(at, _, _)| at == index)
        {
            group = Some(starts.iter().filter(|start| **start <= position).count());
            position += 1;
        }
        // A prologue or extra belongs to the volume it sits in, but never opens one.
        let Some(volume) = group.and_then(|group| group.checked_sub(notice_before)) else {
            continue;
        };
        chapter.placement = Placement::Volume(volume_count + volume);
        if volumes.len() <= volume {
            let number = u32::try_from(volume + 1).unwrap_or(u32::MAX);
            // Named as the first chapter of the volume writes its number.
            let first = match (volume, notice_before) {
                (0, 0) => 0,
                (volume, 0) => starts[volume - 1],
                (volume, _) => starts[volume],
            };
            let arabic = numbered[first].2;
            volumes.push(if arabic {
                format!("第{number}卷")
            } else {
                format!("第{}卷", format_numeral(number))
            });
        }
    }
    volumes
}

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
fn drop_empty_duplicates(chapters: &mut Vec<RawChapter>) -> Vec<usize> {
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
fn toc_volume_headers(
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

/// A line the report quotes for a heading left in the text: the heading and a
/// little of what comes before it when it sits at the end of the line.
fn leftover_example(line: &str, at: usize) -> String {
    let heading: String = line[at..].chars().take(24).collect();
    if at == 0 {
        return line.chars().take(30).collect();
    }
    let mut before: Vec<char> = line[..at].chars().rev().take(6).collect();
    before.reverse();
    format!("…{}{heading}", before.into_iter().collect::<String>())
}

/// Chapters whose number the download mistyped, where the chapters before and
/// after leave exactly one number for them: `第一百六十八章直面王族` between
/// chapters 667 and 669 is chapter 668. The sidebar orders chapters by that
/// number, so the title takes the number its neighbours give it. A number
/// within a few of the right one is left as written: downloads repeat chapters
/// under the number before. Returns each title as it was and as it is now.
fn correct_numbers(chapters: &mut [RawChapter]) -> Vec<(String, String)> {
    // Chapters are numbered within their volume; the chapters outside every
    // volume form a stream of their own, before the first volume and after it.
    let stream = |chapter: &RawChapter| match chapter.placement {
        Placement::Volume(index) => index,
        Placement::Loose => usize::MAX,
        Placement::Leading => usize::MAX - 1,
    };
    let mut corrected = Vec::new();
    for index in 0..chapters.len() {
        let chapter = &chapters[index];
        let Some(written) = chapter.number else {
            continue;
        };
        let here = stream(chapter);
        let numbered = |chapter: &RawChapter| chapter.number.filter(|_| stream(chapter) == here);
        let before = chapters[..index].iter().rev().find_map(numbered);
        let after = chapters[index + 1..].iter().find_map(numbered);
        let (Some(before), Some(after)) = (before, after) else {
            continue;
        };
        let Some(right) = before.checked_add(1) else {
            continue;
        };
        if right.checked_add(1) != Some(after) || written.abs_diff(right) <= SEQUENCE_GAP {
            continue;
        }
        let Some(title) = chapter.title.clone() else {
            continue;
        };
        let Some(fixed) = renumbered(&title, right, chapter.arabic) else {
            continue;
        };
        let chapter = &mut chapters[index];
        chapter.title = Some(fixed.clone());
        chapter.number = Some(right);
        corrected.push((title, fixed));
    }
    corrected
}

/// What the import report says beyond the counts.
fn report_notes(
    chapters: &[RawChapter],
    cut_headings: usize,
    merged_titles: usize,
    corrected: &[(String, String)],
) -> Vec<String> {
    let size = |body: &str| body.chars().filter(|ch| !ch.is_whitespace()).count();
    let mut notes = Vec::new();
    // Web novels write two to six thousand characters a chapter; a much longer
    // chapter means headings went unnoticed.
    let sizes: Vec<usize> = chapters.iter().map(|chapter| size(&chapter.body)).collect();
    let longest = sizes.iter().copied().max().unwrap_or(0);
    let average = sizes.iter().copied().sum::<usize>() / chapters.len().max(1);
    if longest > 50_000 {
        notes.push(format!(
            "最长的一章约 {} 万字，可能还有没识别出的章节标题。",
            (longest + 5_000) / 10_000
        ));
    } else if chapters.len() >= 2 && average > 30_000 {
        notes.push(format!(
            "平均每章约 {} 万字，远超常见的两到六千字，可能还有没识别出的章节标题。",
            (average + 5_000) / 10_000
        ));
    }
    // Lines inside a chapter that read like the heading of a chapter after
    // it, on the line or glued to the end of it. A download that repeats the
    // next chapter's title in front of its own heading does not count.
    let mut left: Vec<String> = Vec::new();
    for (index, chapter) in chapters.iter().enumerate() {
        let Some(number) = chapter.number else {
            continue;
        };
        let Some(after) = number.checked_add(SEQUENCE_GAP) else {
            continue;
        };
        let next_title = chapters
            .get(index + 1)
            .and_then(|next| next.title.as_deref());
        left.extend(chapter.body.lines().filter_map(|line| {
            headings_in_line(line)
                .find(|(_, heading)| {
                    heading
                        .number
                        .is_some_and(|next| number < next && next <= after)
                        && !next_title.is_some_and(|title| names_chapter(heading, title))
                })
                .map(|(at, _)| leftover_example(line, at))
        }));
    }
    if left.len() >= 2 {
        notes.push(format!(
            "正文里还有 {} 行像后面几章的标题，按正文保留，例如“{}”。",
            left.len(),
            left[0]
        ));
    }
    // Chapters whose number does not follow the one before, within a volume:
    // the download lists chapters out of order, repeats or mistypes numbers.
    // The title keeps the number as written.
    let mut repeated: Vec<(&str, bool)> = Vec::new();
    let mut before: Option<u64> = None;
    let mut volume: Option<usize> = None;
    for chapter in chapters {
        if let Placement::Volume(index) = chapter.placement {
            if volume != Some(index) {
                before = None;
            }
            volume = Some(index);
        }
        let Some(number) = chapter.number else {
            continue;
        };
        if number > RESTART_NUMBER
            && !chapter.body.is_empty()
            && before.is_some_and(|before| number <= before)
        {
            // A number far from the one before is the more telling example.
            let far = before.is_some_and(|before| before - number > SEQUENCE_GAP);
            repeated.push((chapter.title.as_deref().unwrap_or_default(), far));
        }
        before = Some(number);
    }
    if !repeated.is_empty() {
        repeated.sort_by_key(|(_, far)| !far);
        notes.push(format!(
            "有 {} 章的章号没有接着前一章往下数（排乱、写重或写错），标题按原文保留，例如“{}”。",
            repeated.len(),
            repeated
                .iter()
                .take(3)
                .map(|(title, _)| *title)
                .collect::<Vec<_>>()
                .join("”“")
        ));
    }
    if !corrected.is_empty() {
        notes.push(format!(
            "有 {} 章的章号和前后章对不上，已按前后章改正，例如“{}”改为“{}”。",
            corrected.len(),
            corrected[0].0,
            corrected[0].1
        ));
    }
    let empty = chapters.iter().filter(|chapter| chapter.body.is_empty());
    let (count, examples) = (
        empty.clone().count(),
        empty
            .take(3)
            .filter_map(|chapter| chapter.title.as_deref())
            .collect::<Vec<_>>(),
    );
    if count > 0 {
        notes.push(format!(
            "有 {count} 章只有标题没有正文，例如“{}”。",
            examples.join("”“")
        ));
    }
    if cut_headings > 0 {
        notes.push(format!(
            "有 {cut_headings} 个章节标题粘在上一段末尾，已拆开。"
        ));
    }
    if merged_titles > 0 {
        notes.push(format!("有 {merged_titles} 个章节标题分两行写，已合并。"));
    }
    notes
}

fn split_txt(text: &str, source_title: &str) -> ParsedBook {
    let Scan {
        lines,
        mut headings,
        cut_headings,
        merged_titles,
    } = scan_headings(text);
    let is_chapter = |heading: &Heading| {
        matches!(
            heading,
            Heading::Chapter(_) | Heading::VolumeChapter(..) | Heading::Nested(..)
        )
    };
    // A book divided by `第一集`-style lines and nothing else has chapters, not volumes.
    if !headings.is_empty() && !headings.iter().any(|(_, heading)| is_chapter(heading)) {
        for (_, heading) in &mut headings {
            if let Heading::VolumeHeader(volume) = heading {
                let title = volume.name.as_ref().map_or_else(
                    || volume.label.clone(),
                    |name| format!("{} {name}", volume.label),
                );
                *heading = Heading::Chapter(ChapterHeading {
                    title,
                    number: volume.number,
                    arabic: false,
                });
            }
        }
    }
    if !headings.iter().any(|(_, heading)| is_chapter(heading)) {
        let all: Vec<&str> = lines.iter().map(|line| line.as_ref()).collect();
        return ParsedBook {
            chapters: vec![RawChapter {
                title: Some(source_title.to_string()),
                placement: Placement::Loose,
                number: None,
                arabic: false,
                body: normalize_body(&all),
                line: usize::MAX,
            }],
            volumes: Vec::new(),
            inferred: 0,
            undivided: Vec::new(),
            fallback: true,
            notes: Vec::new(),
        };
    }

    let misplaced = misplaced_headings(&headings);

    // A first pass tells a table of contents from the book, so that the volume
    // headers the table lists can be left out of a second one.
    let mut state = Splitter::new(&lines);
    state.run(&headings, &misplaced, &[]);
    let mut chapters = state.take_chapters(source_title);
    let entries = drop_empty_duplicates(&mut chapters);
    let toc = toc_volume_headers(&lines, &headings, &entries);
    if !toc.is_empty() {
        let ignored: Vec<usize> = toc.iter().map(|(line, _)| *line).collect();
        state = Splitter::new(&lines);
        state.run(&headings, &misplaced, &ignored);
        chapters = state.take_chapters(source_title);
        drop_empty_duplicates(&mut chapters);
    }

    let names = state.volume_names();
    let volume_count = state.volumes.len();
    let inferred = infer_volumes(&mut chapters, volume_count);
    let corrected = correct_numbers(&mut chapters);
    let inferred_count = inferred.len();
    let mut volumes: Vec<String> = state
        .volumes
        .iter()
        .zip(&names)
        .map(|(volume, name)| match name {
            Some(name) => format!("{} {}", volume.label, name),
            None => volume.label.clone(),
        })
        .collect();
    volumes.extend(inferred);
    // The volumes a table of contents listed went unused when no chapter was
    // filed under a volume; the report says so, since the table is not kept.
    let undivided = if chapters
        .iter()
        .any(|chapter| matches!(chapter.placement, Placement::Volume(_)))
    {
        Vec::new()
    } else {
        toc.into_iter().map(|(_, title)| title).collect()
    };
    let notes = report_notes(&chapters, cut_headings, merged_titles, &corrected);
    ParsedBook {
        chapters,
        volumes,
        inferred: inferred_count,
        undivided,
        fallback: false,
        notes,
    }
}

fn source_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .filter(|stem| !stem.trim().is_empty())
        .unwrap_or_else(|| "导入内容".to_string())
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn base_report(
    file: &lore_core::TextFile,
    chapters: usize,
    volumes: usize,
    is_book: bool,
    fallback: bool,
) -> ImportReport {
    let mut warnings = Vec::new();
    if file.lossy {
        warnings
            .push("源文件存在无法可靠解码的字节，部分字符已替换为 �。源文件未被修改。".to_string());
    }
    ImportReport {
        source_encoding: file.encoding.clone(),
        source_newline: file.newline,
        source_bom: file.bom,
        lossy: file.lossy,
        chapters,
        volumes,
        is_book,
        used_fallback: fallback,
        warnings,
    }
}

fn write_imported_chapter(dir: &Path, title: &str, body: &str) -> Result<(), VaultError> {
    let stem = sanitize_stem(title, "未命名章节");
    let target = unique_child(dir, &stem, ".md");
    let content = if body.is_empty() {
        format!("# {title}\n")
    } else {
        format!("# {title}\n\n{body}\n")
    };
    lore_core::write_text_new(&target, &content)?;
    Ok(())
}

/// Create the folder of a volume when its first chapter is written.
fn volume_folder(
    folders: &mut [Option<String>],
    index: usize,
    content_dir: &Path,
    title: &str,
) -> Result<String, VaultError> {
    if let Some(folder) = &folders[index] {
        return Ok(folder.clone());
    }
    let stem = sanitize_stem(title, "未命名卷");
    let path = unique_child(content_dir, &stem, "");
    fs::create_dir(&path)?;
    let folder = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or(stem);
    folders[index] = Some(folder.clone());
    Ok(folder)
}

/// Import a TXT file as a new book, splitting volumes and chapters.
pub fn import_book_from_txt(
    root: &Path,
    source_path: &Path,
    name: &str,
) -> Result<ImportBookResult, VaultError> {
    let real_root = canonical_root(root)?;
    let name = validate_entry_name(name)?;
    if extension(source_path) != "txt" {
        return Err(VaultError::UnsupportedFormat(
            "导入为书目前只支持 TXT 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let source_title = source_stem(source_path);
    let parsed = split_txt(&file.text, &source_title);
    let target = real_root.join(&name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name));
    }

    let staging = staging_sibling(&target)?;
    fs::create_dir(&staging)?;
    let build = (|| -> Result<usize, VaultError> {
        let lore_dir = staging.join(LORE_DIR);
        let content_dir = staging.join(CONTENT_DIR);
        fs::create_dir(&lore_dir)?;
        fs::create_dir(&content_dir)?;
        fs::write(
            lore_dir.join("book.json"),
            format!(
                "{}\n",
                serde_json::to_string_pretty(&crate::model::BookMeta::new(&name))
                    .map_err(|err| VaultError::Io(std::io::Error::other(err)))?
            ),
        )?;
        let mut folders: Vec<Option<String>> = vec![None; parsed.volumes.len()];
        for chapter in &parsed.chapters {
            let (parent, title) = match chapter.placement {
                Placement::Volume(index) => {
                    let volume = &parsed.volumes[index];
                    let folder = volume_folder(&mut folders, index, &content_dir, volume)?;
                    (
                        content_dir.join(folder),
                        chapter.title.clone().unwrap_or_else(|| volume.clone()),
                    )
                }
                Placement::Loose | Placement::Leading => (
                    content_dir.clone(),
                    chapter.title.clone().unwrap_or_default(),
                ),
            };
            write_imported_chapter(&parent, &title, &chapter.body)?;
        }
        Ok(folders.iter().flatten().count())
    })();
    let volume_count = match build {
        Ok(count) => count,
        Err(err) => {
            let _ = crate::paths::remove_path(&staging);
            return Err(err);
        }
    };
    if let Err(err) = fs::rename(&staging, &target) {
        let _ = crate::paths::remove_path(&staging);
        return Err(VaultError::Io(err));
    }
    let mut report = base_report(
        &file,
        parsed.chapters.len(),
        volume_count,
        true,
        parsed.fallback,
    );
    if parsed.inferred > 0 {
        let names = parsed.volumes[parsed.volumes.len() - parsed.inferred..].join("、");
        report.warnings.push(format!(
            "开头 {} 卷没有卷标题，已按章号重新计数推断分卷：{}。",
            parsed.inferred, names
        ));
    }
    if !parsed.undivided.is_empty() {
        report.warnings.push(format!(
            "开头的目录里列出了卷标题（{}），但其后的章节没有写明卷号，没有按这些卷分卷。",
            parsed.undivided.join("、")
        ));
    }
    report.warnings.extend(parsed.notes.iter().cloned());
    Ok(ImportBookResult {
        tree: scan_vault(&real_root)?,
        rel_path: name,
        report,
    })
}

/// Import one TXT or Markdown file as an ordinary document.
pub fn import_document(
    root: &Path,
    source_path: &Path,
    parent_rel: Option<&str>,
    name: Option<&str>,
) -> Result<ImportDocumentResult, VaultError> {
    let real_root = canonical_root(root)?;
    let ext = extension(source_path);
    if ext != "txt" && ext != "md" {
        return Err(VaultError::UnsupportedFormat(
            "普通文档只支持导入 TXT 或 Markdown 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let (parent, mut parts) = ordinary_parent_for_import(&real_root, parent_rel)?;
    let requested = match name {
        Some(value) if !value.trim().is_empty() => clean_title(value, "文档")?,
        _ => source_stem(source_path),
    };
    let target = if name.is_some() {
        let stem = sanitize_stem(&requested, "未命名文档");
        let target = parent.join(format!("{stem}.md"));
        if exists(&target) {
            return Err(VaultError::AlreadyExists(format!(
                "{}/{stem}.md",
                parts.join("/")
            )));
        }
        target
    } else {
        unique_document_target(&parent, &requested)
    };
    let file_name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "未命名文档.md".to_string());
    lore_core::write_text_new(&target, &file.text)?;
    parts.push(file_name);
    let report = base_report(&file, 1, 0, false, false);
    Ok(ImportDocumentResult {
        tree: scan_vault(&real_root)?,
        rel_path: parts.join("/"),
        report,
    })
}
