//! Projection of the chapter subset, mirrored by the editor (ADR-0006).
//! The two parsers share examples, including invalid delimiter runs.
use unicode_general_category::get_general_category;

fn boundary(ch: Option<char>) -> bool {
    ch.is_none_or(|c| {
        // The editor checks one adjacent UTF-16 code unit and JavaScript \s.
        c == '\u{feff}'
            || (c.is_whitespace() && c != '\u{85}')
            || (c.len_utf16() == 1
                && get_general_category(c)
                    .abbreviation()
                    .starts_with(['P', 'S']))
    })
}

fn unescape(text: &str, out: &mut String) {
    let mut rest = text;
    while let Some((head, tail)) = rest.split_once("\\*") {
        out.push_str(head);
        out.push('*');
        rest = tail;
    }
    out.push_str(rest);
}

fn line(text: &str, out: &mut String) {
    let mut start = 0;
    let mut i = 0;
    let bytes = text.as_bytes();
    while let Some(next) = text[i..].find('*') {
        i += next;
        if i > 0 && bytes[i - 1] == b'\\' {
            i += 1;
            continue;
        }
        let size = bytes[i..].iter().take_while(|c| **c == b'*').count();
        let from = i + size;
        if size > 3 || !boundary(text[..i].chars().next_back()) {
            i = from;
            continue;
        }
        let delimiter = &text[i..from];
        let mut close = from;
        while let Some(next) = text[close..].find(delimiter) {
            close += next;
            let end = close + size;
            if close > from
                && !matches!(bytes[close - 1], b'*' | b'\\')
                && bytes.get(end) != Some(&b'*')
                && boundary(text[end..].chars().next())
            {
                unescape(&text[start..i], out);
                out.push_str(&text[from..close]);
                start = end;
                break;
            }
            close = end;
        }
        i = from.max(start);
    }
    unescape(&text[start..], out);
}

pub fn project(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    for (idx, text) in source.split('\n').enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let body = text
            .strip_prefix("### ")
            .or_else(|| text.strip_prefix("## "))
            .or_else(|| {
                if idx == 0 {
                    text.strip_prefix("# ")
                } else {
                    None
                }
            });
        line(body.unwrap_or(text), &mut out);
    }
    out
}
