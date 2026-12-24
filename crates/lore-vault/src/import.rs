use std::cmp::Reverse;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use lore_core::{format_numeral, is_numeral, parse_numeral, read_text_file};

use crate::error::VaultError;
use crate::model::{ImportBookResult, ImportDocumentResult, ImportReport};
use crate::ops::ordinary_parent_for_import;
use crate::ops::unique_document_target;
use crate::paths::{
    CONTENT_DIR, LORE_DIR, canonical_root, clean_title, exists, sanitize_stem, staging_sibling,
    unique_child, validate_entry_name,
};
use crate::scan::scan_vault;

/// A chapter number this low after a higher one means a new volume started.
const RESTART_NUMBER: u64 = 3;

/// A stretch of another volume this short, enclosed by the same volume on both
/// sides, is made of misplaced chapters.
const MISPLACED_HEADINGS: usize = 3;

/// Chapter part of a heading line.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ChapterHeading {
    title: String,
    /// Number after `第` when it parses; notices volumes that start over.
    number: Option<u64>,
    /// The number is written with Arabic digits, as in `第6章`.
    arabic: bool,
}

/// `第X卷` and the name that may follow it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct VolumeHeading {
    /// Parsed `X`; `第六卷` and `第6卷` are the same volume.
    number: Option<u64>,
    /// Designator as written.
    label: String,
    /// Text between the designator and a chapter marker, such as `破茧成蝶`.
    name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Heading {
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
    if first.is_whitespace() || "：:、．.·—-".contains(first) {
        return true;
    }
    if !allow_compact {
        // Special headings such as "番外一" may be followed directly by a
        // numeral, but prose like "番外会在完结后发布" is not a heading.
        let compact: String = tail.chars().take(12).collect();
        return is_numeral(first)
            && tail.chars().count() <= 12
            && !compact.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ',']);
    }
    // Compact titles such as "第一章初入" are common in downloaded TXT files.
    // Keep the heuristic short and reject lines that read like prose.
    whole.chars().count() <= 30
        && !whole.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ','])
}

/// Split off a leading run of numerals, which must not be empty.
fn split_numerals(text: &str) -> Option<(&str, &str)> {
    let end = text
        .char_indices()
        .find(|(_, ch)| !is_numeral(*ch))
        .map_or(text.len(), |(index, _)| index);
    (end > 0).then(|| text.split_at(end))
}

/// The number written in a heading, and whether it used Arabic digits.
fn heading_number(numerals: &str) -> (Option<u64>, bool) {
    (
        parse_numeral(numerals),
        numerals
            .chars()
            .any(|ch| ch.is_ascii_digit() || ('０'..='９').contains(&ch)),
    )
}

/// `第Y章 标题`; the leading `第` may be dropped after a volume designator.
fn parse_chapter_part(text: &str) -> Option<ChapterHeading> {
    let text = text.trim();
    let body = text.strip_prefix('第').unwrap_or(text);
    let (numerals, rest) = split_numerals(body)?;
    let unit = rest.chars().next()?;
    if !"章节回".contains(unit) {
        return None;
    }
    if !valid_heading_tail(&rest[unit.len_utf8()..], text, true) {
        return None;
    }
    let (number, arabic) = heading_number(numerals);
    Some(ChapterHeading {
        title: text.to_string(),
        number,
        arabic,
    })
}

const VOLUME_SEPARATORS: &str = " \t\u{3000}:：、．.·—-";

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
        if !"章节回".contains(unit) {
            continue;
        }
        let after_unit = &rest[unit.len_utf8()..];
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

fn parse_volume_line(numerals: &str, tail: &str) -> Option<Heading> {
    let (number, _) = heading_number(numerals);
    let designator = VolumeHeading {
        number,
        label: format!("第{numerals}卷"),
        name: None,
    };
    if let Some((before, chapter)) = find_chapter_marker(tail) {
        let name = trim_volume_name(before);
        if !name.is_empty() && !is_clean_volume_name(name, true) {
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
    if !name.is_empty() && !is_clean_volume_name(name, false) {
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

fn parse_heading(raw: &str) -> Option<Heading> {
    let line = raw.trim();
    if line.is_empty() || line.chars().count() > 80 {
        return None;
    }
    for prefix in ["序章", "楔子", "引子", "尾声", "后记", "番外篇", "番外"] {
        if let Some(tail) = line.strip_prefix(prefix) {
            if valid_heading_tail(tail, line, false) {
                return Some(Heading::Chapter(ChapterHeading {
                    title: line.to_string(),
                    number: None,
                    arabic: false,
                }));
            }
            return None;
        }
    }
    let after_di = line.strip_prefix('第')?;
    let (numerals, rest) = split_numerals(after_di)?;
    let unit = rest.chars().next()?;
    let tail = &rest[unit.len_utf8()..];
    match unit {
        '卷' => parse_volume_line(numerals, tail),
        '章' | '回' | '节' => {
            let chapter = parse_chapter_part(line)?;
            Some(match nested_chapter(tail) {
                Some(inner) => Heading::Nested(chapter, parse_chapter_part(inner)?),
                None => Heading::Chapter(chapter),
            })
        }
        _ => None,
    }
}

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

fn trim_blank_lines(lines: &[&str]) -> String {
    let mut start = 0usize;
    let mut end = lines.len();
    while start < end && lines[start].trim().is_empty() {
        start += 1;
    }
    while end > start && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    lines[start..end].join("\n")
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
}

/// State while walking the lines between headings.
struct Splitter<'a> {
    lines: &'a [&'a str],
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
        let chunk = &self.lines[self.consumed..heading];
        if let Some((_, body)) = self.open.as_mut() {
            body.extend_from_slice(chunk);
        } else if self.preface_volume.is_some() {
            self.preface.extend_from_slice(chunk);
        } else {
            self.preamble.extend_from_slice(chunk);
        }
        self.consumed = heading + 1;
    }

    fn close_chapter(&mut self) {
        if let Some((mut chapter, body)) = self.open.take() {
            chapter.body = trim_blank_lines(&body);
            self.chapters.push(chapter);
        }
    }

    /// Text between a volume header and its first chapter becomes a chapter of
    /// that volume, named after the volume.
    fn flush_preface(&mut self) {
        let body = trim_blank_lines(&self.preface);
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

    fn new(lines: &'a [&'a str]) -> Self {
        Self {
            lines,
            volumes: Vec::new(),
            name_counts: Vec::new(),
            stray_names: Vec::new(),
            current: None,
            last_number: None,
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
                    // The line names a chapter of the volume it sits in only when
                    // the inner number goes on with that volume's numbering;
                    // otherwise it is an ordinary chapter with an odd title.
                    let goes_on = inner
                        .number
                        .zip(self.last_number)
                        .is_some_and(|(number, last)| number == last + 1);
                    let chapter = if self.current.is_some() && goes_on {
                        inner
                    } else {
                        outer
                    };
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
        let preamble = trim_blank_lines(&self.preamble);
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
/// one starts a new volume, named `第一卷`, `第二卷`… in order. A book that never
/// starts over keeps its chapters directly under `正文/`.
fn infer_volumes(chapters: &mut [RawChapter], volume_count: usize) -> Vec<String> {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut last_number: Option<u64> = None;
    for (index, chapter) in chapters.iter().enumerate() {
        if chapter.placement != Placement::Leading {
            continue;
        }
        match chapter.number {
            Some(number) => {
                let restarts =
                    last_number.is_some_and(|last| number < last && number <= RESTART_NUMBER);
                if groups.is_empty() || restarts {
                    groups.push(Vec::new());
                }
                if let Some(group) = groups.last_mut() {
                    group.push(index);
                }
                last_number = Some(number);
            }
            // A prologue or extra belongs to the volume it sits in, but never opens one.
            None => {
                if let Some(group) = groups.last_mut() {
                    group.push(index);
                }
            }
        }
    }
    if groups.len() < 2 {
        return Vec::new();
    }
    groups
        .into_iter()
        .enumerate()
        .map(|(ordinal, group)| {
            let number = u32::try_from(ordinal + 1).unwrap_or(u32::MAX);
            let title = if chapters[group[0]].arabic {
                format!("第{number}卷")
            } else {
                format!("第{}卷", format_numeral(number))
            };
            for index in group {
                chapters[index].placement = Placement::Volume(volume_count + ordinal);
            }
            title
        })
        .collect()
}

/// Drop the chapters that carry a heading but no text because the same chapter
/// appears elsewhere: the entries of a table of contents, which lists titles
/// before the book, and a heading some sites repeat after its chapter with a
/// colon attached. Titles match give or take spacing and punctuation. Returns
/// the heading lines of the entries dropped for a later repeat.
fn drop_empty_duplicates(chapters: &mut Vec<RawChapter>) -> Vec<usize> {
    let loose_title = |title: &Option<String>| {
        title.as_ref().map(|title| {
            title
                .chars()
                .filter(|ch| ch.is_alphanumeric())
                .collect::<String>()
        })
    };
    let mut loose_titles: Vec<Option<String>> = chapters
        .iter()
        .map(|chapter| loose_title(&chapter.title))
        .collect();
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
/// too. Its chapter entries are dropped, but a volume header read as real would
/// make every chapter after the table belong to the last volume listed. A
/// volume header is part of the table when the next chapter heading is one of
/// the dropped entries, and the book has more than one of them; a heading that
/// merely repeats once is not a table. Returns their lines and titles.
fn toc_volume_headers(headings: &[(usize, Heading)], entries: &[usize]) -> Vec<(usize, String)> {
    let Some(&last) = entries.last() else {
        return Vec::new();
    };
    if entries.len() < 2 {
        return Vec::new();
    }
    let mut headers = Vec::new();
    for (index, (line, heading)) in headings.iter().enumerate() {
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
            let title = match &volume.name {
                Some(name) => format!("{} {}", volume.label, name),
                None => volume.label.clone(),
            };
            headers.push((*line, title));
        }
    }
    headers
}

fn split_txt(text: &str, source_title: &str) -> ParsedBook {
    let lines: Vec<&str> = text.split('\n').collect();
    let headings: Vec<(usize, Heading)> = lines
        .iter()
        .enumerate()
        .filter_map(|(index, raw)| Some((index, parse_heading(raw)?)))
        .collect();
    if !headings.iter().any(|(_, heading)| {
        matches!(
            heading,
            Heading::Chapter(_) | Heading::VolumeChapter(..) | Heading::Nested(..)
        )
    }) {
        return ParsedBook {
            chapters: vec![RawChapter {
                title: Some(source_title.to_string()),
                placement: Placement::Loose,
                number: None,
                arabic: false,
                body: trim_blank_lines(&lines),
                line: usize::MAX,
            }],
            volumes: Vec::new(),
            inferred: 0,
            undivided: Vec::new(),
            fallback: true,
        };
    }

    let misplaced = misplaced_headings(&headings);

    // A first pass tells a table of contents from the book, so that the volume
    // headers the table lists can be left out of a second one.
    let mut state = Splitter::new(&lines);
    state.run(&headings, &misplaced, &[]);
    let mut chapters = state.take_chapters(source_title);
    let entries = drop_empty_duplicates(&mut chapters);
    let toc = toc_volume_headers(&headings, &entries);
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
    ParsedBook {
        chapters,
        volumes,
        inferred: inferred_count,
        undivided,
        fallback: false,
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
