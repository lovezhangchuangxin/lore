//! The book as its headings make it: chapters with their text, the volumes
//! they sit in, and the notes the import report makes of it.

mod notes;
mod renumber;
mod splitter;
mod toc;
mod volumes;

use crate::import::headings::{ChapterHeading, Heading, Scan, is_invisible, scan_headings};

use notes::report_notes;
use renumber::correct_numbers;
use splitter::Splitter;
use toc::{drop_empty_duplicates, toc_volume_headers};
use volumes::{infer_volumes, misplaced_headings};

/// Chapter text as stored: each source line is one paragraph, without the
/// indentation paragraphs carry in downloaded files. Blank lines inside the
/// body are intentional empty paragraphs and stay; blank lines hugging the
/// chapter boundaries are only layout around headings and are trimmed.
fn normalize_body(lines: &[&str]) -> String {
    let normalized: Vec<&str> = lines
        .iter()
        .map(|line| line.trim_matches(is_invisible))
        .collect();
    let start = normalized.iter().position(|line| !line.is_empty());
    let Some(start) = start else {
        return String::new();
    };
    let end = normalized
        .iter()
        .rposition(|line| !line.is_empty())
        .map_or(start + 1, |index| index + 1);
    normalized[start..end].join("\n")
}

/// Where an imported chapter sits under `正文/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Placement {
    /// Directly under `正文/`, outside every volume.
    Loose,
    /// Before the first volume heading; may still join an inferred volume.
    Leading,
    /// In the volume at this index of `ParsedBook::volumes`.
    Volume(usize),
}

pub(super) struct RawChapter {
    /// `None` for a volume preface, which takes the volume's name as its title.
    pub(super) title: Option<String>,
    pub(super) placement: Placement,
    pub(super) number: Option<u64>,
    pub(super) arabic: bool,
    pub(super) body: String,
    /// Line of the heading this chapter starts at; `usize::MAX` without a heading.
    pub(super) line: usize,
}

pub(super) struct ParsedBook {
    pub(super) chapters: Vec<RawChapter>,
    /// Volume folder titles in order of first appearance, inferred volumes last.
    pub(super) volumes: Vec<String>,
    /// Number of trailing `volumes` entries inferred from chapter numbers.
    pub(super) inferred: usize,
    /// Volumes a table of contents listed that no chapter was filed under.
    pub(super) undivided: Vec<String>,
    /// No chapter heading was found; the whole text is one chapter.
    pub(super) fallback: bool,
    /// What the import report says beyond the counts.
    pub(super) notes: Vec<String>,
}

pub(super) fn split_txt(text: &str, source_title: &str) -> ParsedBook {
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
