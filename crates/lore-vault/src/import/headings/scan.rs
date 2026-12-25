//! The scan of the whole text: which lines are headings, in order, with a
//! heading found by its number held back until its chapter shows text.

use std::borrow::Cow;
use std::collections::HashSet;

use super::by_number::next_expected;
use super::detect::{Behind, Found, detect, expected_after, look, looks_like_heading};
use super::line::{bare_chapter, parse_heading};
use super::{ChapterHeading, Heading, SEQUENCE_GAP, is_invisible, loose_title, number_of};

#[derive(Default)]
pub(in crate::import) struct Scan<'a> {
    /// Lines of the book; a line that carried a heading glued to its end is
    /// cut in two.
    pub(in crate::import) lines: Vec<Cow<'a, str>>,
    /// Heading at each line, in order.
    pub(in crate::import) headings: Vec<(usize, Heading)>,
    /// Headings cut from the end of the paragraph before them.
    pub(in crate::import) cut_headings: usize,
    /// Chapter numbers whose title followed on the next line.
    pub(in crate::import) merged_titles: usize,
}

/// The heading that confirms a restart candidate, waiting with it for the
/// heading after it.
struct Confirming<'a> {
    heading: Heading,
    raw: &'a str,
    glued_at: Option<usize>,
    /// Where in the candidate's lines the confirming chapter's own lines begin.
    from: usize,
}

/// A heading that counts only once its chapter has text, with the lines of
/// that chapter, until the chapter proves to have text or the next heading
/// shows it to be prose.
///
/// A restart candidate needs two headings after it that count on from it; the
/// first waits inside it as [`Pending::confirming`], and takes the lines after
/// its own once the second has come.
struct Pending<'a> {
    heading: Heading,
    /// The line the heading was found on.
    raw: &'a str,
    glued_at: Option<usize>,
    /// Lines after the heading's, down to the line being read.
    body: Vec<&'a str>,
    /// The number the next heading must carry for this one to count: the
    /// first chapter of a volume whose header is missing.
    needs_next: Option<u64>,
    exact: bool,
    /// The heading came right behind another one, with this number, that has
    /// no text of its own yet. A site prints the title of a chapter further
    /// on right after a heading (`第297章赶海李氏`, then `第299章长曜宝光洞天`),
    /// so the text under it may be the chapter before; the heading after the
    /// text tells whose it is.
    doubtful: Option<u64>,
    /// Its form alone makes it stand, so that it is a chapter without text.
    trusted: bool,
    /// Its number goes back from the one expected.
    back: bool,
    confirming: Option<Confirming<'a>>,
    /// The chapter has text before the next heading.
    has_text: bool,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Verdict {
    /// The heading stands; its chapter has text.
    Commit,
    /// The line is prose after all.
    Revert,
    /// The line repeats the heading that follows it.
    Drop,
}

fn settle(open: &Pending<'_>, next: Option<&Heading>) -> Verdict {
    if let Some(need) = open.needs_next
        && !next
            .and_then(number_of)
            .is_some_and(|number| need < number && number <= need + SEQUENCE_GAP)
    {
        return Verdict::Revert;
    }
    if !open.has_text
        && open.glued_at.is_none()
        && next.is_some_and(|next| loose_title(next) == loose_title(&open.heading))
    {
        return Verdict::Drop;
    }
    // The heading came right behind another one. The heading after the text
    // counts on from this one: the text is this chapter's, and the heading
    // before was a chapter without text. It counts on from the one before:
    // this heading named a chapter further on, and the text is that chapter's.
    if let (Some(before), Some(number), Some(next)) = (
        open.doubtful,
        number_of(&open.heading),
        next.and_then(number_of),
    ) {
        let counts_on = |from: u64| from < next && next <= from + SEQUENCE_GAP;
        if counts_on(number) {
            return Verdict::Commit;
        }
        if counts_on(before) {
            return Verdict::Revert;
        }
    }
    if open.has_text {
        return Verdict::Commit;
    }
    // One that its form alone makes stand is a chapter without text, as it is
    // when no heading comes right behind it: an entry of a table of contents.
    if open.doubtful.is_some() && open.trusted {
        return Verdict::Commit;
    }
    Verdict::Revert
}

/// Whether `next` is a heading that comes right behind `open`, which has no
/// text yet. `open` keeps its place then and `next` waits, since the text
/// that follows may be `open`'s chapter.
fn skips_ahead(open: &Pending<'_>, next: &Found) -> bool {
    open.glued_at.is_none() && open.needs_next.is_none() && next.doubtful.is_some()
}

/// The last heading written, while nothing but blank lines follow it.
fn fresh_heading<'a>(scan: &'a Scan<'_>) -> Option<&'a Heading> {
    let (index, heading) = scan.headings.last()?;
    scan.lines[index + 1..]
        .iter()
        .all(|line| line.trim_matches(is_invisible).is_empty())
        .then_some(heading)
}

/// Whether the next line reads as the title of a bare chapter number.
fn looks_like_title(raw: &str) -> bool {
    let line = raw.trim_matches(is_invisible);
    !line.is_empty()
        && line.chars().count() <= 20
        && !line.contains([
            '。', '！', '？', '…', '，', '；', '：', '!', '?', '.', ',', ';', ':',
        ])
        && !line.starts_with(|ch: char| "“‘\"「『（(【《".contains(ch))
        && parse_heading(line).is_none()
}

/// Whether bare chapter numbers are followed by their title on the next line
/// often enough to read every one of them so.
fn titles_follow_numbers(source: &[&str]) -> bool {
    let mut bare = 0usize;
    let mut followed = 0usize;
    for (index, raw) in source.iter().enumerate() {
        let line = raw.trim_matches(is_invisible);
        if !(line.chars().count() <= 80)
            || !matches!(parse_heading(line), Some(Heading::Chapter(ref chapter)) if bare_chapter(&chapter.title))
        {
            continue;
        }
        bare += 1;
        let next = source[index + 1..]
            .iter()
            .find(|next| !next.trim_matches(is_invisible).is_empty());
        if next.is_some_and(|next| looks_like_title(next)) {
            followed += 1;
        }
    }
    followed >= 2 && followed * 2 >= bare
}

/// Read the text: its lines, cut where a heading was glued to the end of a
/// paragraph, and the heading on each line.
pub(in crate::import) fn scan_headings(text: &str) -> Scan<'_> {
    let source: Vec<&str> = text.split('\n').collect();
    let merge_titles = titles_follow_numbers(&source);
    let mut scan = Scan::default();
    // Lines taken into the title of the heading before them.
    let mut taken: Vec<usize> = Vec::new();
    let mut expected: Option<u64> = None;
    // The number expected before a heading jumped away from the chapter numbers.
    let mut spare: Option<u64> = None;
    let mut seen: HashSet<String> = HashSet::new();
    // The heading that waits for text of its own, if any.
    let mut open: Option<Pending<'_>> = None;
    let mut index = 0;
    while index < source.len() {
        let raw = source[index];
        if taken.binary_search(&index).is_ok() {
            index += 1;
            continue;
        }
        let pending = open.is_some();
        let waiting = open.as_ref().is_some_and(|open| !open.has_text);
        // The heading this line comes right behind: one that waits with no
        // text of its own yet, or the last one written with nothing under it.
        let behind = match open.as_ref() {
            Some(top) if !top.has_text && top.needs_next.is_none() && top.glued_at.is_none() => {
                Some(Behind {
                    heading: &top.heading,
                    empty: true,
                    back: top.back,
                })
            }
            Some(_) => None,
            None => fresh_heading(&scan).map(|heading| Behind {
                heading,
                empty: true,
                back: false,
            }),
        };
        // The heading after a restart candidate confirms it with the next number, or goes on with the chapters before it.
        let (mut found, confirms) = match open.as_ref().and_then(|open| open.needs_next) {
            Some(need) => {
                let need = open
                    .as_ref()
                    .and_then(|open| open.confirming.as_ref())
                    .and_then(|confirming| number_of(&confirming.heading))
                    .unwrap_or(need);
                match detect(
                    raw,
                    look(Some(need), spare, pending, waiting, &seen, behind),
                )
                .filter(|found| {
                    number_of(&found.heading)
                        .is_some_and(|number| need < number && number <= need + SEQUENCE_GAP)
                }) {
                    found @ Some(_) => (found, true),
                    None => (
                        detect(raw, look(expected, spare, pending, waiting, &seen, behind)),
                        false,
                    ),
                }
            }
            // While a heading that came right behind another one waits, the
            // next heading is read against the number after the one before:
            // that is the heading that shows the waiting one to be a site's line.
            None => (
                detect(
                    raw,
                    look(
                        open.as_ref()
                            .and_then(|open| match open.doubtful {
                                Some(before) => Some(before + 1),
                                None => number_of(&open.heading).map(|number| number + 1),
                            })
                            .map_or(expected, Some),
                        spare,
                        pending,
                        waiting,
                        &seen,
                        behind,
                    ),
                ),
                false,
            ),
        };
        // The line was taken as a heading that confirms a restart candidate.
        let mut held = false;
        if let (Some(top), Some(line_found)) = (open.as_mut(), found.clone())
            && confirms
        {
            if let Some(confirming) = top.confirming.take() {
                // The second confirming heading: the candidate stands, and the
                // first takes the lines after it.
                let mut candidate = open.take().unwrap();
                // The candidate keeps the lines before the confirming heading's,
                // and the text before that heading on its line.
                let body = candidate.body.split_off(confirming.from);
                candidate.body.extend(
                    confirming
                        .glued_at
                        .map(|at| confirming.raw[..at].trim_end_matches(is_invisible))
                        .filter(|prefix| !prefix.is_empty()),
                );
                write_pending(&mut scan, &candidate, Verdict::Commit);
                seen.insert(loose_title(&candidate.heading));
                let promoted = Pending {
                    has_text: body
                        .iter()
                        .any(|line| !line.trim_matches(is_invisible).is_empty()),
                    heading: confirming.heading,
                    raw: confirming.raw,
                    glued_at: confirming.glued_at,
                    body,
                    needs_next: None,
                    exact: true,
                    doubtful: None,
                    trusted: true,
                    back: false,
                    confirming: None,
                };
                expected = next_expected(&promoted.heading, expected);
                spare = None;
                open = Some(promoted);
                // Read again as the heading after the one that was promoted.
                let behind = open.as_ref().map(|top| Behind {
                    heading: &top.heading,
                    empty: !top.has_text,
                    back: top.back,
                });
                found = detect(raw, look(expected, spare, false, false, &seen, behind));
            } else {
                // The first heading that counts on from the candidate waits inside it.
                top.confirming = Some(Confirming {
                    heading: line_found.heading,
                    raw,
                    glued_at: line_found.glued_at,
                    from: top.body.len(),
                });
                held = true;
            }
        }
        if held {
            index += 1;
            continue;
        }
        if let Some(top) = open.as_mut() {
            let verdict = settle(top, found.as_ref().map(|found| &found.heading));
            if found.is_none() {
                let line = raw.trim_matches(is_invisible);
                // A line that reads as a heading is not the text of a heading
                // found out of sequence.
                top.has_text |= !line.is_empty() && (top.exact || !looks_like_heading(line));
                top.body.push(raw);
                index += 1;
                continue;
            }
            // A heading found by its number that has no text may still head
            // the text that follows, when the next heading skips over the
            // number after it; that one waits for the heading after the text.
            let stands = verdict == Verdict::Commit
                || (verdict == Verdict::Revert
                    && found.as_ref().is_some_and(|next| skips_ahead(top, next)));
            if stands {
                let committed = open.take().unwrap();
                write_pending(&mut scan, &committed, Verdict::Commit);
                seen.insert(loose_title(&committed.heading));
                (expected, spare) = expected_after(&committed.heading, expected, spare);
            } else {
                let reverted = open.take().unwrap();
                write_pending(&mut scan, &reverted, verdict);
                // The line is text after all: read it again against the headings that stand.
                found = detect(raw, look(expected, spare, false, false, &seen, None));
            }
        }
        let Some(found) = found else {
            scan.lines.push(Cow::Borrowed(raw));
            index += 1;
            continue;
        };
        // Two headings on one line confirm each other.
        if let Some((second_at, second)) = found.second {
            let start = found
                .glued_at
                .unwrap_or(raw.len() - raw.trim_start_matches(is_invisible).len());
            // The text before them belongs to the chapter before.
            let prefix = raw[..start].trim_end_matches(is_invisible);
            if !prefix.is_empty() {
                scan.lines.push(Cow::Borrowed(prefix));
            }
            let first = raw[start..second_at].trim_end_matches(is_invisible);
            scan.lines.push(Cow::Borrowed(first));
            scan.headings
                .push((scan.lines.len() - 1, found.heading.clone()));
            seen.insert(loose_title(&found.heading));
            let second = Heading::Chapter(second);
            scan.lines.push(Cow::Borrowed(
                raw[second_at..].trim_end_matches(is_invisible),
            ));
            scan.headings.push((scan.lines.len() - 1, second.clone()));
            seen.insert(loose_title(&second));
            let (_, kept) = expected_after(&found.heading, expected, spare);
            expected = next_expected(&second, expected);
            spare = kept;
            if found.glued_at.is_some() {
                scan.cut_headings += 1;
            }
            index += 1;
            continue;
        }
        if found.by_number {
            // The text before a glued heading belongs to the chapter before it,
            // unless the line turns out to be prose.
            if let Some(at) = found.glued_at {
                let prefix = raw[..at].trim_end_matches(is_invisible);
                if !prefix.is_empty() {
                    scan.lines.push(Cow::Borrowed(prefix));
                }
            }
            let number = number_of(&found.heading);
            open = Some(Pending {
                heading: found.heading,
                raw,
                glued_at: found.glued_at,
                body: Vec::new(),
                needs_next: found.needs_next,
                exact: found.exact,
                doubtful: found.doubtful,
                trusted: found.trusted,
                back: number.is_some_and(|number| expected.is_some_and(|after| number < after)),
                confirming: None,
                has_text: false,
            });
        } else {
            let mut heading = found.heading;
            // `第514章` on one line and its title on the next.
            if merge_titles
                && let Heading::Chapter(chapter) = &heading
                && bare_chapter(&chapter.title)
                && let Some(next) = (index + 1..source.len())
                    .find(|next| !source[*next].trim_matches(is_invisible).is_empty())
                && looks_like_title(source[next])
            {
                let title = source[next].trim_matches(is_invisible);
                heading = Heading::Chapter(ChapterHeading {
                    title: format!("{} {title}", chapter.title),
                    ..chapter.clone()
                });
                taken.push(next);
                scan.merged_titles += 1;
            }
            seen.insert(loose_title(&heading));
            scan.lines.push(Cow::Borrowed(raw));
            scan.headings.push((scan.lines.len() - 1, heading.clone()));
            (expected, spare) = expected_after(&heading, expected, spare);
        }
        index += 1;
    }
    if let Some(open) = open.take() {
        let verdict = settle(&open, None);
        write_pending(&mut scan, &open, verdict);
    }
    scan
}

fn write_pending<'a>(scan: &mut Scan<'a>, open: &Pending<'a>, verdict: Verdict) {
    // The line of a confirming heading sits between the candidate's own lines
    // and the ones after it.
    let body = |scan: &mut Scan<'a>| match &open.confirming {
        Some(confirming) => {
            let lines = open.body[..confirming.from]
                .iter()
                .chain(std::iter::once(&confirming.raw))
                .chain(open.body[confirming.from..].iter());
            scan.lines.extend(lines.map(|line| Cow::Borrowed(*line)));
        }
        None => {
            scan.lines
                .extend(open.body.iter().map(|line| Cow::Borrowed(*line)));
        }
    };
    match verdict {
        Verdict::Commit => {
            let heading_line = match open.glued_at {
                Some(at) => Cow::Borrowed(open.raw[at..].trim_end_matches(is_invisible)),
                None => Cow::Borrowed(open.raw),
            };
            scan.lines.push(heading_line);
            scan.headings
                .push((scan.lines.len() - 1, open.heading.clone()));
            if open.glued_at.is_some() {
                scan.cut_headings += 1;
            }
            body(scan);
        }
        Verdict::Revert => {
            // The line goes back into the text as it was written.
            if open.glued_at.is_some() {
                scan.lines.pop();
            }
            scan.lines.push(Cow::Borrowed(open.raw));
            body(scan);
        }
        // A heading found by its number on a line of its own, with no chapter
        // under it and the same heading again after it.
        Verdict::Drop => body(scan),
    }
}
