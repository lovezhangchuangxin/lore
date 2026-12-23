use std::fs;
use std::path::Path;

use lore_core::read_text_file;

use crate::error::VaultError;
use crate::model::{ImportBookResult, ImportDocumentResult, ImportReport};
use crate::ops::ordinary_parent_for_import;
use crate::ops::unique_document_target;
use crate::paths::{
    CONTENT_DIR, LORE_DIR, canonical_root, clean_title, exists, sanitize_stem, staging_sibling,
    unique_child, validate_entry_name,
};
use crate::scan::scan_vault;

#[derive(Debug, Clone)]
struct RawChapter {
    title: String,
    volume: Option<String>,
    body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Heading {
    title: String,
    volume: bool,
}

fn is_numeral(ch: char) -> bool {
    ch.is_ascii_digit()
        || ('０'..='９').contains(&ch)
        || "零〇一二两三四五六七八九十百千万".contains(ch)
}

fn valid_heading_tail(tail: &str, whole: &str, allow_compact: bool) -> bool {
    if tail.is_empty() {
        return true;
    }
    let first = tail.chars().next().unwrap_or(' ');
    if first.is_whitespace() || "：:、．.·—-".contains(first) {
        return true;
    }
    if !allow_compact {
        // Special headings such as "番外一" may be followed directly by a
        // numeral, but prose like "番外会在完结后发布" is not a heading.
        let compact: String = tail.chars().take(12).collect();
        return is_numeral(first)
            && tail.chars().count() <= 12
            && !compact.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ',']);
    }
    // Compact titles such as "第一章初入" are common in downloaded TXT files.
    // Keep the heuristic short and reject lines that read like prose.
    whole.chars().count() <= 30
        && !whole.contains(['。', '！', '？', '；', '，', '、', '…', '!', '?', ';', ','])
}

fn parse_heading(raw: &str) -> Option<Heading> {
    let line = raw.trim();
    if line.is_empty() || line.chars().count() > 80 {
        return None;
    }
    let mut chars = line.char_indices().peekable();
    for (prefix, volume) in [
        ("序章", false),
        ("楔子", false),
        ("引子", false),
        ("尾声", false),
        ("后记", false),
        ("番外篇", false),
        ("番外", false),
    ] {
        if let Some(tail) = line.strip_prefix(prefix) {
            if valid_heading_tail(tail, line, false) {
                return Some(Heading {
                    title: line.to_string(),
                    volume,
                });
            }
            return None;
        }
    }
    if line.starts_with('第') {
        chars.next();
        let digit_start = chars.peek().map(|(index, _)| *index)?;
        let mut digit_end = digit_start;
        while let Some((index, ch)) = chars.peek().copied() {
            if is_numeral(ch) {
                digit_end = index + ch.len_utf8();
                chars.next();
            } else {
                break;
            }
        }
        if digit_end == digit_start {
            return None;
        }
        let unit = chars.next()?.1;
        let volume = match unit {
            '卷' => true,
            '章' | '回' | '节' => false,
            _ => return None,
        };
        let tail_start = chars.peek().map(|(index, _)| *index).unwrap_or(line.len());
        let tail = &line[tail_start..];
        if valid_heading_tail(tail, line, true) {
            return Some(Heading {
                title: line.to_string(),
                volume,
            });
        }
    }
    None
}

fn trim_blank_lines(lines: &[String]) -> String {
    let mut start = 0usize;
    let mut end = lines.len();
    while start < end && lines[start].trim().is_empty() {
        start += 1;
    }
    while end > start && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    lines[start..end].join("\n")
}

fn split_txt(text: &str, source_title: &str) -> (Vec<RawChapter>, bool) {
    let mut chapters: Vec<RawChapter> = Vec::new();
    let mut preamble: Vec<String> = Vec::new();
    let mut volume_preface: Vec<String> = Vec::new();
    let mut current: Option<(String, Option<String>, Vec<String>)> = None;
    let mut current_volume: Option<String> = None;
    let mut saw_chapter = false;

    let finish = |current: &mut Option<(String, Option<String>, Vec<String>)>,
                  chapters: &mut Vec<RawChapter>| {
        if let Some((title, volume, lines)) = current.take() {
            chapters.push(RawChapter {
                title,
                volume,
                body: trim_blank_lines(&lines),
            });
        }
    };
    let flush_volume_preface =
        |volume: &Option<String>, lines: &mut Vec<String>, chapters: &mut Vec<RawChapter>| {
            let body = trim_blank_lines(lines);
            lines.clear();
            if let (Some(title), false) = (volume, body.is_empty()) {
                chapters.push(RawChapter {
                    title: title.clone(),
                    volume: volume.clone(),
                    body,
                });
            }
        };

    for line in text.split('\n') {
        if let Some(heading) = parse_heading(line) {
            if heading.volume {
                finish(&mut current, &mut chapters);
                flush_volume_preface(&current_volume, &mut volume_preface, &mut chapters);
                current_volume = Some(heading.title);
            } else {
                flush_volume_preface(&current_volume, &mut volume_preface, &mut chapters);
                finish(&mut current, &mut chapters);
                saw_chapter = true;
                current = Some((heading.title, current_volume.clone(), Vec::new()));
            }
            continue;
        }
        if let Some((_, _, lines)) = current.as_mut() {
            lines.push(line.to_string());
        } else if current_volume.is_some() {
            volume_preface.push(line.to_string());
        } else {
            preamble.push(line.to_string());
        }
    }
    finish(&mut current, &mut chapters);
    flush_volume_preface(&current_volume, &mut volume_preface, &mut chapters);

    if !saw_chapter {
        return (
            vec![RawChapter {
                title: source_title.to_string(),
                volume: None,
                body: trim_blank_lines(
                    &text
                        .split('\n')
                        .map(str::to_string)
                        .collect::<Vec<String>>(),
                ),
            }],
            true,
        );
    }

    let preamble_text = trim_blank_lines(&preamble);
    if !preamble_text.is_empty() {
        chapters.insert(
            0,
            RawChapter {
                title: source_title.to_string(),
                volume: None,
                body: preamble_text,
            },
        );
    }

    // A table of contents often repeats chapter titles without body text.
    // Drop those empty entries when the same title appears later with content.
    let mut index = 0;
    while index < chapters.len() {
        let is_empty_dup = chapters[index].body.trim().is_empty()
            && chapters[index + 1..]
                .iter()
                .any(|later| later.title == chapters[index].title);
        if is_empty_dup {
            chapters.remove(index);
        } else {
            index += 1;
        }
    }
    (chapters, false)
}

fn source_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .filter(|stem| !stem.trim().is_empty())
        .unwrap_or_else(|| "导入内容".to_string())
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn base_report(
    file: &lore_core::TextFile,
    chapters: usize,
    volumes: usize,
    is_book: bool,
    fallback: bool,
) -> ImportReport {
    let mut warnings = Vec::new();
    if file.lossy {
        warnings
            .push("源文件存在无法可靠解码的字节，部分字符已替换为 �。源文件未被修改。".to_string());
    }
    ImportReport {
        source_encoding: file.encoding.clone(),
        source_newline: file.newline,
        source_bom: file.bom,
        lossy: file.lossy,
        chapters,
        volumes,
        is_book,
        used_fallback: fallback,
        warnings,
    }
}

fn write_imported_chapter(dir: &Path, chapter: &RawChapter) -> Result<(), VaultError> {
    let stem = sanitize_stem(&chapter.title, "未命名章节");
    let target = unique_child(dir, &stem, ".md");
    let content = if chapter.body.is_empty() {
        format!("# {}\n", chapter.title)
    } else {
        format!("# {}\n\n{}\n", chapter.title, chapter.body)
    };
    lore_core::write_text_new(&target, &content)?;
    Ok(())
}

/// Import a TXT file as a new book, splitting volumes and chapters.
pub fn import_book_from_txt(
    root: &Path,
    source_path: &Path,
    name: &str,
) -> Result<ImportBookResult, VaultError> {
    let real_root = canonical_root(root)?;
    let name = validate_entry_name(name)?;
    if extension(source_path) != "txt" {
        return Err(VaultError::UnsupportedFormat(
            "导入为书目前只支持 TXT 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let source_title = source_stem(source_path);
    let (chapters, used_fallback) = split_txt(&file.text, &source_title);
    let target = real_root.join(&name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name));
    }

    let staging = staging_sibling(&target)?;
    fs::create_dir(&staging)?;
    let build = (|| -> Result<usize, VaultError> {
        let lore_dir = staging.join(LORE_DIR);
        let content_dir = staging.join(CONTENT_DIR);
        fs::create_dir(&lore_dir)?;
        fs::create_dir(&content_dir)?;
        fs::write(
            lore_dir.join("book.json"),
            format!(
                "{}\n",
                serde_json::to_string_pretty(&crate::model::BookMeta::new(&name))
                    .map_err(|err| VaultError::Io(std::io::Error::other(err)))?
            ),
        )?;
        let mut volumes: Vec<(String, String)> = Vec::new();
        for chapter in &chapters {
            let parent = match &chapter.volume {
                Some(volume_title) => {
                    let existing = volumes.iter().find(|(title, _)| title == volume_title);
                    let folder = match existing {
                        Some((_, folder)) => folder.clone(),
                        None => {
                            let stem = sanitize_stem(volume_title, "未命名卷");
                            let path = unique_child(&content_dir, &stem, "");
                            let folder = path
                                .file_name()
                                .map(|name| name.to_string_lossy().into_owned())
                                .unwrap_or(stem);
                            fs::create_dir(&path)?;
                            volumes.push((volume_title.clone(), folder.clone()));
                            folder
                        }
                    };
                    content_dir.join(folder)
                }
                None => content_dir.clone(),
            };
            write_imported_chapter(&parent, chapter)?;
        }
        Ok(volumes.len())
    })();
    let volume_count = match build {
        Ok(count) => count,
        Err(err) => {
            let _ = crate::paths::remove_path(&staging);
            return Err(err);
        }
    };
    if let Err(err) = fs::rename(&staging, &target) {
        let _ = crate::paths::remove_path(&staging);
        return Err(VaultError::Io(err));
    }
    let report = base_report(&file, chapters.len(), volume_count, true, used_fallback);
    Ok(ImportBookResult {
        tree: scan_vault(&real_root)?,
        rel_path: name,
        report,
    })
}

/// Import one TXT or Markdown file as an ordinary document.
pub fn import_document(
    root: &Path,
    source_path: &Path,
    parent_rel: Option<&str>,
    name: Option<&str>,
) -> Result<ImportDocumentResult, VaultError> {
    let real_root = canonical_root(root)?;
    let ext = extension(source_path);
    if ext != "txt" && ext != "md" {
        return Err(VaultError::UnsupportedFormat(
            "普通文档只支持导入 TXT 或 Markdown 文件".to_string(),
        ));
    }
    let file = read_text_file(source_path)?;
    let (parent, mut parts) = ordinary_parent_for_import(&real_root, parent_rel)?;
    let requested = match name {
        Some(value) if !value.trim().is_empty() => clean_title(value, "文档")?,
        _ => source_stem(source_path),
    };
    let target = if name.is_some() {
        let stem = sanitize_stem(&requested, "未命名文档");
        let target = parent.join(format!("{stem}.md"));
        if exists(&target) {
            return Err(VaultError::AlreadyExists(format!(
                "{}/{stem}.md",
                parts.join("/")
            )));
        }
        target
    } else {
        unique_document_target(&parent, &requested)
    };
    let file_name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "未命名文档.md".to_string());
    lore_core::write_text_new(&target, &file.text)?;
    parts.push(file_name);
    let report = base_report(&file, 1, 0, false, false);
    Ok(ImportDocumentResult {
        tree: scan_vault(&real_root)?,
        rel_path: parts.join("/"),
        report,
    })
}
