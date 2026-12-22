use std::cmp::Ordering;
use std::path::{Component, Path};

/// Where a chapter lives under `正文/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChapterLocation {
    /// Volume folder name, if the chapter is inside a volume.
    pub volume: Option<String>,
    /// File name without extension, as it appears on disk.
    pub file_stem: String,
}

/// Classify a book-relative path as a chapter path.
///
/// Only `正文/*.md` and `正文/<卷>/*.md` are chapters (ADR-0007). Paths with
/// deeper nesting, other extensions, or traversal components return `None`.
pub fn chapter_location(rel_path: &Path) -> Option<ChapterLocation> {
    let mut names: Vec<String> = Vec::new();
    for component in rel_path.components() {
        match component {
            Component::Normal(os) => names.push(os.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    if names.len() < 2 || names.len() > 3 || names[0] != "正文" {
        return None;
    }
    let (volume, file) = if names.len() == 3 {
        (Some(names[1].clone()), &names[2])
    } else {
        (None, &names[1])
    };
    if file.starts_with('.') {
        return None;
    }
    let stem = md_stem(file)?;
    Some(ChapterLocation {
        volume,
        file_stem: stem,
    })
}

/// Return the file stem if `file_name` has a `.md` extension (case-insensitive).
pub fn md_stem(file_name: &str) -> Option<String> {
    let lower = file_name.to_ascii_lowercase();
    if !lower.ends_with(".md") || lower == ".md" {
        return None;
    }
    Some(file_name[..file_name.len() - 3].to_string())
}

fn trim_leading_zeros(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    while start + 1 < bytes.len() && bytes[start] == b'0' {
        start += 1;
    }
    &bytes[start..]
}

/// Compare two names so that `第2章` sorts before `第10章`.
///
/// Digit runs are compared numerically; equal numbers with different leading
/// zeros put the shorter run first; everything else compares bytewise (UTF-8
/// byte order matches code point order). Original strings break remaining ties.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let left = a.as_bytes();
    let right = b.as_bytes();
    let mut i = 0;
    let mut j = 0;

    while i < left.len() && j < right.len() {
        let lc = left[i];
        let rc = right[j];
        if lc.is_ascii_digit() && rc.is_ascii_digit() {
            let si = i;
            let sj = j;
            while i < left.len() && left[i].is_ascii_digit() {
                i += 1;
            }
            while j < right.len() && right[j].is_ascii_digit() {
                j += 1;
            }
            let ln = trim_leading_zeros(&left[si..i]);
            let rn = trim_leading_zeros(&right[sj..j]);
            let numeric = ln.len().cmp(&rn.len()).then_with(|| ln.cmp(rn));
            if numeric != Ordering::Equal {
                return numeric;
            }
            let digits = (i - si).cmp(&(j - sj));
            if digits != Ordering::Equal {
                return digits;
            }
        } else {
            if lc != rc {
                return lc.cmp(&rc);
            }
            i += 1;
            j += 1;
        }
    }

    (left.len() - i)
        .cmp(&(right.len() - j))
        .then_with(|| a.cmp(b))
}

/// First line `# 标题` wins; otherwise the file stem is the title.
pub fn title_from_content(content: &str, file_stem: &str) -> String {
    if let Some(first_line) = content.lines().next()
        && let Some(rest) = first_line.strip_prefix("# ")
    {
        let title = rest.trim();
        if !title.is_empty() {
            return title.to_string();
        }
    }
    file_stem.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_two_chapter_shapes() {
        assert_eq!(
            chapter_location(Path::new("正文/第1章 初入.md")),
            Some(ChapterLocation {
                volume: None,
                file_stem: "第1章 初入".into()
            })
        );
        assert_eq!(
            chapter_location(Path::new("正文/第一卷 起势/第3章 xxx.MD")),
            Some(ChapterLocation {
                volume: Some("第一卷 起势".into()),
                file_stem: "第3章 xxx".into()
            })
        );
        assert!(chapter_location(Path::new("正文/第一卷/深入/第4章.md")).is_none());
        assert!(chapter_location(Path::new("设定/人物.md")).is_none());
        assert!(chapter_location(Path::new("正文/笔记.txt")).is_none());
        assert!(chapter_location(Path::new("正文/../第1章.md")).is_none());
        assert!(chapter_location(Path::new("正文/.隐藏.md")).is_none());
    }

    #[test]
    fn natural_order() {
        let mut names = vec!["第10章", "第2章", "第1章", "第01章", "序章", "第3章"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            vec!["序章", "第1章", "第01章", "第2章", "第3章", "第10章"]
        );
    }

    #[test]
    fn title_rules() {
        assert_eq!(title_from_content("# 初入\n\n正文", "第1章 初入"), "初入");
        assert_eq!(title_from_content("没有标题\n", "第2章"), "第2章");
        assert_eq!(title_from_content("#   \n", "第3章"), "第3章");
        assert_eq!(title_from_content("## 小节\n", "第4章"), "第4章");
        assert_eq!(title_from_content("  # 缩进标题\n", "第5章"), "第5章");
    }
}
