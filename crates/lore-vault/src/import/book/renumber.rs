//! Chapter numbers the download mistyped, set right where the chapters
//! before and after leave exactly one number.

use crate::import::book::{Placement, RawChapter};
use crate::import::headings::{SEQUENCE_GAP, renumbered};

/// Chapters whose number the download mistyped, where the chapters before and
/// after leave exactly one number for them: `第一百六十八章直面王族` between
/// chapters 667 and 669 is chapter 668. The sidebar orders chapters by that
/// number, so the title takes the number its neighbours give it. A number
/// within a few of the right one is left as written: downloads repeat chapters
/// under the number before. Returns each title as it was and as it is now.
pub(super) fn correct_numbers(chapters: &mut [RawChapter]) -> Vec<(String, String)> {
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
