//! What the import report says about how a book was split: chapters far
//! longer than a web novel writes, headings left in the text, chapter numbers
//! out of order, and the headings that were cut or merged.

use super::{Placement, RawChapter};
use crate::import::headings::{RESTART_NUMBER, SEQUENCE_GAP, headings_in_line, names_chapter};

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

/// What the import report says beyond the counts.
pub(super) fn report_notes(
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
