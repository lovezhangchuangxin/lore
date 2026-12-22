use std::fs;
use std::path::Path;

use lore_core::{md_stem, natural_cmp, read_text_file, title_from_content};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("vault path is not a directory: {0}")]
    NotADirectory(String),
}

impl VaultError {
    pub fn code(&self) -> &'static str {
        match self {
            VaultError::Io(_) => "io",
            VaultError::NotADirectory(_) => "not-a-directory",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VaultTree {
    pub books: Vec<BookSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BookSummary {
    pub name: String,
    /// Vault-relative path of the book directory (used as its stable id for now).
    pub rel_path: String,
    /// Chapters directly under `正文/`.
    pub chapters: Vec<ChapterSummary>,
    /// Volume folders under `正文/`, in display order.
    pub volumes: Vec<VolumeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VolumeSummary {
    pub name: String,
    pub chapters: Vec<ChapterSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ChapterSummary {
    pub title: String,
    /// Vault-relative path, always `/` separated.
    pub rel_path: String,
    /// File name as stored on disk, in case the UI needs to show it.
    pub file_name: String,
}

fn has_book_marker(book_dir: &Path) -> bool {
    let lore_dir = book_dir.join(".lore");
    let lore_is_dir = fs::symlink_metadata(&lore_dir)
        .map(|meta| meta.file_type().is_dir())
        .unwrap_or(false);
    if !lore_is_dir {
        return false;
    }
    fs::symlink_metadata(lore_dir.join("book.json"))
        .map(|meta| meta.file_type().is_file())
        .unwrap_or(false)
}

struct NamedSummary {
    sort_name: String,
    summary: ChapterSummary,
}

fn chapter_summary(
    vault_root: &Path,
    rel_path: String,
    file_name: String,
    stem: &str,
) -> NamedSummary {
    let disk_path = vault_root.join(&rel_path);
    let title = match read_text_file(&disk_path) {
        Ok(file) => title_from_content(&file.text, stem),
        Err(_) => stem.to_string(),
    };
    NamedSummary {
        sort_name: file_name.clone(),
        summary: ChapterSummary {
            title,
            rel_path,
            file_name,
        },
    }
}

fn scan_book(vault_root: &Path, book_name: &str) -> BookSummary {
    let book_rel = book_name.to_string();
    let content_dir = vault_root.join(book_name).join("正文");
    let mut unvolumed: Vec<NamedSummary> = Vec::new();
    let mut volumes: Vec<(String, Vec<NamedSummary>)> = Vec::new();

    if let Ok(entries) = fs::read_dir(&content_dir) {
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                let mut chapters: Vec<NamedSummary> = Vec::new();
                if let Ok(children) = fs::read_dir(&path) {
                    for child in children.flatten() {
                        let Ok(child_type) = child.file_type() else {
                            continue;
                        };
                        if child_type.is_symlink() || !child_type.is_file() {
                            continue;
                        }
                        let child_name = child.file_name().to_string_lossy().into_owned();
                        if child_name.starts_with('.') {
                            continue;
                        }
                        let Some(stem) = md_stem(&child_name) else {
                            continue;
                        };
                        let rel = format!("{book_rel}/正文/{name}/{child_name}");
                        chapters.push(chapter_summary(vault_root, rel, child_name, &stem));
                    }
                }
                chapters.sort_by(|a, b| natural_cmp(&a.sort_name, &b.sort_name));
                volumes.push((name, chapters));
            } else if file_type.is_file() {
                let Some(stem) = md_stem(&name) else {
                    continue;
                };
                let rel = format!("{book_rel}/正文/{name}");
                unvolumed.push(chapter_summary(vault_root, rel, name, &stem));
            }
        }
    }

    unvolumed.sort_by(|a, b| natural_cmp(&a.sort_name, &b.sort_name));
    volumes.sort_by(|a, b| natural_cmp(&a.0, &b.0));

    BookSummary {
        name: book_name.to_string(),
        rel_path: book_rel,
        chapters: unvolumed.into_iter().map(|c| c.summary).collect(),
        volumes: volumes
            .into_iter()
            .map(|(name, chapters)| VolumeSummary {
                name,
                chapters: chapters.into_iter().map(|c| c.summary).collect(),
            })
            .collect(),
    }
}

/// Scan a vault root and return its books and chapters.
///
/// A top-level directory is a book when it contains `.lore/book.json`
/// (ADR-0007). Ordinary notes, index, and nested books are not handled yet.
pub fn scan_vault(vault_root: &Path) -> Result<VaultTree, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::NotADirectory(vault_root.display().to_string()));
    }
    let mut book_names: Vec<String> = Vec::new();
    for entry in fs::read_dir(vault_root)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() || !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if has_book_marker(&entry.path()) {
            book_names.push(name);
        }
    }
    book_names.sort_by(|a, b| natural_cmp(a, b));
    let books = book_names
        .iter()
        .map(|name| scan_book(vault_root, name))
        .collect();
    Ok(VaultTree { books })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_vault(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "lore-vault-test-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_books_chapters_and_volumes() {
        let root = temp_vault("scan");
        let book = root.join("长夜");
        let content = book.join("正文");
        fs::create_dir_all(book.join(".lore")).unwrap();
        fs::write(book.join(".lore/book.json"), "{}").unwrap();
        fs::create_dir_all(content.join("第一卷 起势")).unwrap();
        fs::create_dir_all(content.join("第二卷 风云")).unwrap();
        fs::write(content.join("第10章 十.md"), "# 第十章\n\n正文").unwrap();
        fs::write(content.join("第2章 二.md"), "# 第二章\n\n正文").unwrap();
        fs::write(content.join("第二卷 风云/第1章 再起.md"), "无标题").unwrap();
        fs::write(content.join("第一卷 起势/第1章 初入.md"), "# 初入\n\n正文").unwrap();
        fs::write(content.join("第一卷 起势/第2章 李家.md"), "# 李家\n\n正文").unwrap();
        fs::create_dir_all(content.join("第一卷 起势").join("更深的目录")).unwrap();
        fs::write(
            content
                .join("第一卷 起势")
                .join("更深的目录")
                .join("第3章 忽略.md"),
            "x",
        )
        .unwrap();
        fs::write(content.join("notes.txt"), "ignore").unwrap();
        // A nested book must not be picked up as a top-level book.
        fs::create_dir_all(root.join("普通目录/嵌套书/.lore")).unwrap();
        fs::write(root.join("普通目录/嵌套书/.lore/book.json"), "{}").unwrap();

        let tree = scan_vault(&root).unwrap();
        assert_eq!(tree.books.len(), 1);
        let book = &tree.books[0];
        assert_eq!(book.name, "长夜");
        assert_eq!(
            book.chapters
                .iter()
                .map(|c| c.title.as_str())
                .collect::<Vec<_>>(),
            vec!["第二章", "第十章"]
        );
        assert_eq!(book.volumes.len(), 2);
        assert_eq!(book.volumes[0].name, "第一卷 起势");
        assert_eq!(
            book.volumes[0]
                .chapters
                .iter()
                .map(|c| c.title.as_str())
                .collect::<Vec<_>>(),
            vec!["初入", "李家"]
        );
        assert_eq!(
            book.volumes[0].chapters[0].rel_path,
            "长夜/正文/第一卷 起势/第1章 初入.md"
        );
        assert_eq!(book.volumes[1].chapters[0].title, "第1章 再起");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_missing_vault() {
        let missing = std::env::temp_dir().join("lore-vault-does-not-exist-xyz");
        assert!(matches!(
            scan_vault(&missing),
            Err(VaultError::NotADirectory(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn skips_symlinked_volumes_and_chapters() {
        let root = temp_vault("symlink-vault");
        let outside = temp_vault("symlink-outside");
        let book = root.join("示例书");
        let content = book.join("正文");
        fs::create_dir_all(book.join(".lore")).unwrap();
        fs::write(book.join(".lore/book.json"), "{}").unwrap();
        fs::create_dir_all(&content).unwrap();
        fs::write(content.join("第1章 正常.md"), "# 正常\n\n正文").unwrap();
        let outside_file = outside.join("外部.md");
        fs::write(&outside_file, "# 外部\n\n正文").unwrap();
        std::os::unix::fs::symlink(&outside_file, content.join("第2章 链接.md")).unwrap();
        std::os::unix::fs::symlink(&outside, content.join("外卷")).unwrap();

        let tree = scan_vault(&root).unwrap();
        assert_eq!(tree.books.len(), 1);
        assert_eq!(tree.books[0].chapters.len(), 1);
        assert_eq!(tree.books[0].chapters[0].title, "正常");
        assert!(tree.books[0].volumes.is_empty());

        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
