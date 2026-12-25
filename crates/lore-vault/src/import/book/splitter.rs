//! Walking the lines between headings: which chapter or volume each
//! stretch of text belongs to.

use std::borrow::Cow;
use std::cmp::Reverse;

use crate::import::book::{Placement, RawChapter, normalize_body};
use crate::import::headings::{ChapterHeading, Heading, VolumeHeading};

use super::volumes::same_volume;

/// State while walking the lines between headings.
pub(super) struct Splitter<'a> {
    lines: &'a [Cow<'a, str>],
    /// Volume designators in order of first appearance; `name` is always `None`.
    pub(super) volumes: Vec<VolumeHeading>,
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
    pub(super) fn volume_names(&self) -> Vec<Option<String>> {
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

    pub(super) fn new(lines: &'a [Cow<'a, str>]) -> Self {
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
    pub(super) fn run(
        &mut self,
        headings: &[(usize, Heading)],
        misplaced: &[bool],
        ignored: &[usize],
    ) {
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
    pub(super) fn take_chapters(&mut self, source_title: &str) -> Vec<RawChapter> {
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
