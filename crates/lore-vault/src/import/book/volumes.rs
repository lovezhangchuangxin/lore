//! Volumes: the chapter that sits in each, a heading that names a volume
//! its text is not in, and the volumes a book shows by its chapter numbers
//! alone.

use std::collections::HashMap;

use lore_core::format_numeral;

use crate::import::book::{Placement, RawChapter};
use crate::import::headings::{Heading, RESTART_NUMBER, VolumeHeading};

/// A stretch of another volume this short, enclosed by the same volume on both
/// sides, is made of misplaced chapters.
const MISPLACED_HEADINGS: usize = 3;

/// Whether two headings designate the same volume.
pub(super) fn same_volume(left: &VolumeHeading, right: &VolumeHeading) -> bool {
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
pub(super) fn misplaced_headings(headings: &[(usize, Heading)]) -> Vec<bool> {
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
pub(super) fn infer_volumes(chapters: &mut [RawChapter], volume_count: usize) -> Vec<String> {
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
