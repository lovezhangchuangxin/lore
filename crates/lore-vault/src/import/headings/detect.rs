//! Whether a line holds a heading, given the headings read before it and
//! the chapter number they lead to expect.

use std::collections::HashSet;

use super::by_number::{
    carries_on, follows, next_expected, parse_by_number, steps_back, title_part,
};
use super::line::{is_sentence_note, parse_heading};
use super::{
    CHAPTER_UNITS, ChapterHeading, Heading, RESTART_NUMBER, SEPARATORS, SEQUENCE_GAP,
    SEQUENCE_MAX_CHARS, VOLUME_UNITS, is_invisible, loose_title, number_of, split_numerals,
    title_of,
};

/// The first `第N章` from `from` on that `accepts`.
fn find_by_number(
    line: &str,
    from: usize,
    accepts: impl Fn(u64, &str) -> bool,
) -> Option<(usize, ChapterHeading)> {
    let mut at = from;
    while let Some(found) = line[at..].find('第') {
        let start = at + found;
        let candidate = &line[start..];
        if candidate.len() <= SEQUENCE_MAX_CHARS * 4
            && candidate.chars().count() <= SEQUENCE_MAX_CHARS
            && let Some(heading) = parse_by_number(candidate)
            && heading
                .number
                .is_some_and(|number| accepts(number, &heading.title))
        {
            return Some((start, heading));
        }
        at = start + '第'.len_utf8();
    }
    None
}

/// The chapter numbers to expect once `heading` stands: the one after it, and
/// the one expected before it when its number jumped away from the stream.
/// Sites mistype a number now and then (`第一百六十八章直面王族` is chapter
/// 668), and the chapters after it go on with the numbers from before, as
/// `第六百六十九章拔掉王族根基` glued to a paragraph does. The earlier
/// expectation lasts until a heading shows which of the two the book follows.
pub(super) fn expected_after(
    heading: &Heading,
    expected: Option<u64>,
    spare: Option<u64>,
) -> (Option<u64>, Option<u64>) {
    let after = next_expected(heading, expected);
    let Some(number) = number_of(heading) else {
        return (after, None);
    };
    let title = title_of(heading);
    // Forward, or one of the few numbers before.
    let continues = |from: Option<u64>| {
        from.is_some_and(|from| {
            carries_on(number, Some(from), title) || steps_back(number, Some(from))
        })
    };
    match expected {
        // The stream goes on; an earlier expectation stays only where both fit.
        Some(_) if continues(expected) => (after, spare.filter(|_| continues(spare))),
        // The book came back to the stream a heading had jumped away from.
        Some(_) if continues(spare) => (after, None),
        // A jump: the stream left behind waits beside the new number.
        Some(_) => (after, expected),
        None => (after, None),
    }
}

/// The heading a line comes right behind, while that heading has no text of
/// its own yet.
#[derive(Clone, Copy)]
pub(super) struct Behind<'a> {
    pub(super) heading: &'a Heading,
    /// That heading has no text of its own yet.
    pub(super) empty: bool,
    /// Its number goes back: it may be a site's line that repeats the title of
    /// the chapter before the next heading.
    pub(super) back: bool,
}

/// What the scan knows when it reads a line.
#[derive(Clone, Copy)]
pub(super) struct Look<'a> {
    /// The chapter number after the last heading that stands.
    pub(super) expected: Option<u64>,
    /// The number expected before a heading jumped away from the chapter
    /// numbers; a heading may carry on from it still.
    pub(super) spare: Option<u64>,
    /// A heading found by its number waits to be settled; nothing may start
    /// over then.
    pub(super) pending: bool,
    /// That heading has no text yet, so that a line reads as its text first.
    pub(super) waiting: bool,
    /// Titles of the headings that stand so far, without spaces and punctuation.
    pub(super) seen: &'a HashSet<String>,
    /// The heading the line comes right behind, while that heading has
    /// nothing under it yet.
    pub(super) behind: Option<Behind<'a>>,
}

/// A heading as the scan found it on one line.
#[derive(Debug, Clone)]
pub(super) struct Found {
    pub(super) heading: Heading,
    /// Byte of the line where the heading starts when it is glued to the end
    /// of the paragraph before it; the text before it is prose.
    pub(super) glued_at: Option<usize>,
    /// It counts once the chapter turns out to have text: a heading found by
    /// its chapter number rather than by its form, one whose number goes
    /// back, or a special heading that reads as a sentence.
    pub(super) by_number: bool,
    /// The number the next heading must carry for this one to count: the
    /// first chapter of a volume whose header is missing.
    pub(super) needs_next: Option<u64>,
    /// The number is exactly the one after the last heading, not one that a
    /// missing chapter skipped over or one that went back.
    pub(super) exact: bool,
    /// A second heading glued right behind the first on the same line, and
    /// where it starts in the line: `第126章众妙之门，第127章玄黄`.
    pub(super) second: Option<(usize, ChapterHeading)>,
    /// It comes right behind the heading with this number, which has no text
    /// of its own yet; the heading after the text tells whose text that is.
    pub(super) doubtful: Option<u64>,
    /// Its form alone makes it stand, so that it is a chapter without text.
    pub(super) trusted: bool,
}

/// Whether a heading starts with the title of one read before and says more,
/// as sites' notices do: `第一千二百零六章域外落幕，到第一千二百零七章大敌遍地`
/// starts with the title of chapter 1206. A heading repeated as it was is a
/// chapter listed twice.
fn goes_on_from_a_heading(heading: &Heading, seen: &HashSet<String>) -> bool {
    let loose = loose_title(heading);
    seen.iter()
        .any(|title| loose.starts_with(title.as_str()) && loose != *title)
}

/// Whether a line opens with a chapter or volume heading, whichever number
/// and whatever follows it: `第三章的正文。`, `第一章到`, `第三卷写完了`.
pub(super) fn looks_like_heading(line: &str) -> bool {
    parse_heading(line).is_some()
        || (line.chars().count() <= SEQUENCE_MAX_CHARS
            && line
                .strip_prefix('第')
                .and_then(|body| split_numerals(body))
                .is_some_and(|(_, rest)| {
                    rest.chars().next().is_some_and(|unit| {
                        CHAPTER_UNITS.contains(unit) || VOLUME_UNITS.contains(unit)
                    })
                }))
}

/// A second heading glued right behind the first on the same line,
/// `第126章众妙之门，第127章玄黄`: where it starts in the line, the first
/// heading as it ends there, and the second.
fn second_heading(
    line: &str,
    offset: usize,
    first: &ChapterHeading,
) -> Option<(usize, ChapterHeading, ChapterHeading)> {
    let number = first.number?;
    let body = line.strip_prefix('第')?;
    let (numerals, rest) = split_numerals(body)?;
    let unit_len = rest.chars().next()?.len_utf8();
    let mut at = '第'.len_utf8() + numerals.len() + unit_len;
    while let Some(found) = line.get(at..).and_then(|rest| rest.find('第')) {
        let start = at + found;
        let candidate = &line[start..];
        if candidate.chars().count() <= SEQUENCE_MAX_CHARS
            && let Some(second) = parse_by_number(candidate)
            && second
                .number
                .is_some_and(|next| number < next && next <= number + SEQUENCE_GAP)
        {
            // The first heading ends where the second begins.
            let end = line[..start].trim_end_matches(|ch: char| {
                is_invisible(ch) || SEPARATORS.contains(ch) || ch == '，'
            });
            // `第1206章域外落幕，到第1207章大敌遍地` says where a stretch of
            // chapters ends; the first title does not count to the second.
            if end.ends_with('到') {
                return None;
            }
            let heading = parse_by_number(end)?;
            return Some((offset + start, heading, second));
        }
        at = start + '第'.len_utf8();
    }
    None
}

/// The first chapter heading on a line that starts with one, with a second
/// heading glued behind it when there is one.
fn line_heading(
    line: &str,
    offset: usize,
    heading: ChapterHeading,
) -> (Heading, Option<(usize, ChapterHeading)>) {
    match second_heading(line, offset, &heading) {
        Some((at, first, second)) => (Heading::Chapter(first), Some((at, second))),
        None => (Heading::Chapter(heading), None),
    }
}

pub(super) fn look<'a>(
    expected: Option<u64>,
    spare: Option<u64>,
    pending: bool,
    waiting: bool,
    seen: &'a HashSet<String>,
    behind: Option<Behind<'a>>,
) -> Look<'a> {
    Look {
        expected,
        spare,
        pending,
        waiting,
        seen,
        behind,
    }
}

pub(super) fn detect(raw: &str, look: Look<'_>) -> Option<Found> {
    let Look {
        expected,
        spare,
        pending,
        waiting,
        seen,
        behind,
    } = look;
    // A heading right behind another one may be a site's line naming a
    // chapter further on; it waits for the heading after the text under it.
    // One with the next number right behind a heading whose number went back
    // is the heading after a line that repeated a chapter's title, and one
    // that repeats the number before it comes after a note: `第12章明天发`,
    // then `第12章 风起`.
    let skips = |heading: &Heading| {
        let Behind {
            heading: before,
            back,
            ..
        } = behind?;
        let (Heading::Chapter(chapter), Heading::Chapter(previous)) = (heading, before) else {
            return None;
        };
        let (number, before_number) = (chapter.number?, previous.number?);
        // The same heading written again with another number is one chapter.
        let again =
            number < before_number && title_part(&chapter.title) == title_part(&previous.title);
        (number > before_number + 1 || again || (number == before_number + 1 && !back))
            .then_some(before_number)
    };
    let carries = |number: Option<u64>, title: &str| {
        number.is_some_and(|number| follows(number, expected, spare, title))
    };
    let on = |number: u64, title: &str| follows(number, expected, spare, title);
    let line = raw.trim_matches(is_invisible);
    if line.is_empty() {
        return None;
    }
    let offset = line.as_ptr() as usize - raw.as_ptr() as usize;
    let form = (line.chars().count() <= 80)
        .then(|| parse_heading(line))
        .flatten();
    if let Some(heading) = form {
        // A compact line whose number does not carry on may be a note glued in
        // front of the real heading: `第三章完第八十六章生死险境`.
        if let Heading::Chapter(chapter) = &heading
            && expected.is_some()
            && !carries(chapter.number, &chapter.title)
            && title_glued(line)
            && let Some((start, found)) = find_by_number(line, '第'.len_utf8(), on)
        {
            let (heading, second) = line_heading(&line[start..], offset + start, found);
            return Some(Found {
                heading,
                second,
                doubtful: None,
                trusted: false,
                glued_at: Some(offset + start),
                by_number: true,
                needs_next: None,
                exact: false,
            });
        }
        let (heading, second) = match &heading {
            Heading::Chapter(chapter) if chapter.number.is_some() => {
                line_heading(line, offset, chapter.clone())
            }
            _ => (heading, None),
        };
        // A chapter whose number goes back and whose title was already read is
        // the previous chapter's title printed at a chapter's end, as sites do;
        // it is a chapter only if it has text. `简介：这是一个很长的故事。`
        // is the label of the text under it, or a note.
        let trusted = !is_sentence_note(line)
            && !(matches!(&heading, Heading::Chapter(chapter) if !carries(chapter.number, &chapter.title))
                && seen.contains(&loose_title(&heading)));
        let doubtful = (second.is_none()).then(|| skips(&heading)).flatten();
        let by_number = !trusted || doubtful.is_some();
        return Some(Found {
            by_number,
            exact: number_of(&heading).is_some_and(|number| expected == Some(number)),
            heading,
            second,
            doubtful,
            trusted,
            glued_at: None,
            needs_next: None,
        });
    }
    // A heading that starts the line but breaks the form rules, as `第7章武经，道经。` does.
    if line.chars().count() <= SEQUENCE_MAX_CHARS
        && line.starts_with('第')
        && let Some(heading) = parse_by_number(line)
        && let Some(number) = heading.number
    {
        let (heading, second) = line_heading(line, offset, heading);
        let doubtful = (second.is_none()).then(|| skips(&heading)).flatten();
        let found = Found {
            heading,
            second,
            doubtful,
            trusted: false,
            glued_at: None,
            by_number: true,
            needs_next: None,
            exact: expected == Some(number),
        };
        let title = match &found.heading {
            Heading::Chapter(chapter) => chapter.title.as_str(),
            _ => "",
        };
        match expected {
            Some(_) if carries_on(number, expected, title) => return Some(found),
            // The book came back to the numbers a mistyped heading left.
            Some(_) if carries_on(number, spare, title) => {
                return Some(Found {
                    exact: false,
                    ..found
                });
            }
            // The first chapters of a volume that lost its header start over, as
            // does the first chapter of a text whose headings all break the form
            // rules. Nothing else may wait then.
            Some(after) if !pending && number <= RESTART_NUMBER && number < after => {
                return Some(Found {
                    needs_next: Some(number),
                    exact: false,
                    ..found
                });
            }
            None if !pending => {
                return Some(Found {
                    needs_next: Some(number),
                    exact: false,
                    ..found
                });
            }
            // A chapter a few numbers back, in a book that lists them out of
            // order: `第二百三十五章法力大进。` after chapter 237. It counts
            // only with text of its own, so a site's line that repeats the
            // title of a chapter before the next heading stays text.
            Some(after)
                if !waiting
                    && number < after
                    && after - number <= SEQUENCE_GAP
                    && !goes_on_from_a_heading(&found.heading, seen) =>
            {
                return Some(Found {
                    exact: false,
                    ..found
                });
            }
            _ => {}
        }
    }
    // A heading glued to the end of the paragraph before it:
    // `罗彬绞尽脑汁的思第614章再悟`. A line that starts with `第` was read
    // above; a later one may still carry a heading. One a few numbers back
    // counts as it does on a line of its own: only with text of its own.
    let from = if line.starts_with('第') {
        '第'.len_utf8()
    } else {
        0
    };
    let found = find_by_number(line, from, on).or_else(|| {
        (!waiting)
            .then(|| {
                find_by_number(line, from, |number, _| {
                    steps_back(number, expected) || steps_back(number, spare)
                })
            })
            .flatten()
            .filter(|(_, heading)| {
                !goes_on_from_a_heading(&Heading::Chapter(heading.clone()), seen)
            })
    });
    let (start, heading) = found?;
    let candidate = Heading::Chapter(heading.clone());
    // Right behind a heading that has nothing under it yet, the line is a
    // title the site printed once more, with a stray sign in front of it: the
    // chapter's own or the one before (`?第五章十大境界(本章免费)`,
    // `?阳神第一百一十八章龙象法印！`), or one further on. A heading glued to
    // a paragraph ends the paragraph, so it never comes right behind one.
    let printed_again = |behind: Behind<'_>| {
        matches!(
            (number_of(&candidate), number_of(behind.heading)),
            (Some(number), Some(before)) if number <= before || number > before + 1
        )
    };
    if behind
        .filter(|behind| behind.empty)
        .is_some_and(printed_again)
    {
        return None;
    }
    // The line may open with a chapter heading of its own: `第126章众妙之门，第127章玄黄`
    // holds two, while `第1206章域外落幕，到第1207章大敌遍地` is a notice of
    // where a stretch of chapters ends, and `第三卷的风波第10章标题` has prose
    // in front of the heading.
    if start > 0
        && looks_like_heading(line)
        && let Some(first) =
            parse_by_number(line[..start].trim_end_matches(|ch: char| {
                is_invisible(ch) || SEPARATORS.contains(ch) || ch == '，'
            }))
    {
        let (first, second) = line_heading(line, offset, first);
        let number = number_of(&first);
        return second.map(|second| Found {
            exact: expected == number,
            heading: first,
            second: Some(second),
            doubtful: None,
            trusted: false,
            glued_at: None,
            by_number: false,
            needs_next: None,
        });
    }
    let (heading, second) = line_heading(&line[start..], offset + start, heading);
    Some(Found {
        exact: number_of(&heading) == expected,
        heading,
        second,
        doubtful: None,
        trusted: false,
        glued_at: Some(offset + start),
        by_number: true,
        needs_next: None,
    })
}

/// Whether the title follows the chapter number with nothing between them.
fn title_glued(line: &str) -> bool {
    let body = line.strip_prefix('第').unwrap_or(line);
    let Some((_, rest)) = split_numerals(body) else {
        return false;
    };
    let Some(unit) = rest.chars().next() else {
        return false;
    };
    rest[unit.len_utf8()..]
        .chars()
        .next()
        .is_some_and(|next| !next.is_whitespace() && !SEPARATORS.contains(next))
}
