use crate::{SearchGroup, SearchHit, SearchPage, SearchRequest, SearchSource};
use rusqlite::{Connection, OptionalExtension, Result};
use std::borrow::Cow;

fn prefix(text: &str, until: Option<usize>) -> &str {
    let Some(mut available) = until else {
        return text;
    };
    for (index, c) in text.char_indices() {
        if available < c.len_utf16() {
            return &text[..index];
        }
        available -= c.len_utf16();
    }
    text
}

fn context(
    text: &str,
    at: usize,
    len: usize,
    expanded: bool,
    offset: usize,
    paragraph: usize,
) -> SearchHit {
    let size = if expanded { 350 } else { 28 };
    let before = &text[..at];
    let after = &text[at + len..];
    let left = before
        .char_indices()
        .rev()
        .nth(size)
        .map_or(0, |(i, c)| i + c.len_utf8());
    let right = after
        .char_indices()
        .nth(size)
        .map_or(after.len(), |(i, _)| i);
    SearchHit {
        offset,
        paragraph,
        before: before[left..].to_string(),
        matched: text[at..at + len].to_string(),
        after: after[..right].to_string(),
    }
}

fn collect(out: &mut SearchPage, file: &SearchSource, text: &str, needle: &str, q: &SearchRequest) {
    // Apply the boundary *before* both the count and snippet computation.
    let original = prefix(text, file.until);
    let haystack = if !q.match_case && needle.bytes().any(|b| b.is_ascii_alphabetic()) {
        Cow::Owned(original.to_ascii_lowercase())
    } else {
        Cow::Borrowed(original)
    };
    let mut positions = haystack.match_indices(needle).map(|(at, _)| at);
    let Some(first) = positions.next() else {
        return;
    };
    let index = out.file_count;
    out.file_count += 1;
    let show = index >= q.skip_files && out.groups.len() < q.file_limit.min(40);
    // Keep the amount of result text crossing IPC bounded, even for a single
    // very common character. Reverse the same non-overlapping occurrences.
    let limit = q.hit_limit.min(if q.expanded {
        12
    } else if q.file_limit > 1 {
        4
    } else {
        50
    });
    let mut selected = Vec::new();
    let count = if show && !q.reverse {
        let mut count = 0;
        for at in std::iter::once(first).chain(positions) {
            if count >= q.skip_hits && selected.len() < limit {
                selected.push(at);
            }
            count += 1;
        }
        count
    } else {
        let count = 1 + positions.count();
        if show {
            let end = count.saturating_sub(q.skip_hits);
            let start = end.saturating_sub(limit);
            selected.extend(
                haystack
                    .match_indices(needle)
                    .skip(start)
                    .take(end - start)
                    .map(|(at, _)| at),
            );
        }
        count
    };
    out.total += count;
    if !show {
        return;
    }
    let mut last = 0;
    let mut offset = 0;
    let mut paragraph = 1;
    let mut hits = Vec::with_capacity(selected.len());
    for at in selected {
        let span = &original[last..at];
        offset += span.encode_utf16().count();
        paragraph += span.matches('\n').count();
        hits.push(context(
            original,
            at,
            needle.len(),
            q.expanded,
            offset,
            paragraph,
        ));
        last = at;
    }
    if q.reverse {
        hits.reverse();
    }
    out.groups.push(SearchGroup {
        path: file.path.clone(),
        version: file.version.clone(),
        count,
        hits,
    });
}

pub fn run(db: &Connection, q: &SearchRequest) -> Result<SearchPage> {
    let mut page = SearchPage::default();
    if q.query.is_empty() {
        return Ok(page);
    }
    let needle = if q.match_case {
        q.query.clone()
    } else {
        q.query.to_ascii_lowercase()
    };
    let mut select = db.prepare_cached("SELECT body FROM contents WHERE path=? AND version=?")?;
    // File order and filtering come from the same vault tree as navigation.
    for file in &q.files {
        if let Some(overlay) = &file.overlay {
            collect(&mut page, file, overlay, &needle, q);
        } else if select
            .query_row([&file.path, &file.version], |row| {
                collect(&mut page, file, row.get_ref(0)?.as_str()?, &needle, q);
                Ok(())
            })
            .optional()?
            .is_none()
        {
            page.missing.push(file.path.clone());
        }
    }
    Ok(page)
}
