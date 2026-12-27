use std::fs;
use std::path::Path;

use lore_core::{md_stem, natural_cmp, read_title};

use crate::error::VaultError;
use crate::model::{
    BookMeta, BookSummary, ChapterSummary, DirectorySummary, DocumentSummary, ScanNotice,
    VaultTree, VolumeSummary,
};
use crate::paths::{
    CONTENT_DIR, LORE_DIR, canonical_root, is_real_dir, is_real_file, is_visible_entry,
};

pub fn has_book_marker(book_dir: &Path) -> bool {
    let lore_dir = book_dir.join(LORE_DIR);
    is_real_dir(&lore_dir) && is_real_file(&lore_dir.join("book.json"))
}

/// Only a readable current marker can establish the scope of a chapter's
/// recovery records. Extra metadata is tolerated for read-only attribution.
pub(crate) fn known_book(book_dir: &Path) -> bool {
    book_name(book_dir).is_some()
}

pub(crate) fn book_name(book_dir: &Path) -> Option<String> {
    if !has_book_marker(book_dir) {
        return None;
    }
    let bytes = fs::read(book_dir.join(LORE_DIR).join("book.json")).ok()?;
    if !bytes.trim_ascii_start().starts_with(b"{") {
        return None;
    }
    let meta: BookMeta = serde_json::from_slice(&bytes).ok()?;
    let title = meta.title.trim();
    (meta.version == 1 && !title.is_empty()).then(|| title.to_owned())
}

fn marker_notice(book: &str) -> ScanNotice {
    let rel_path = format!("{book}/{LORE_DIR}/book.json");
    ScanNotice {
        code: "invalid-book-marker".into(),
        message: format!("书籍标记缺失或无法识别，已保留现有文件，请核对：{rel_path}"),
        rel_path,
    }
}

// Keep an unreadable entry visible, but provide no authority to change it.
fn entry_key(path: &Path) -> String {
    fs::symlink_metadata(path)
        .ok()
        .and_then(|m| lore_core::text::file_key(&m))
        .unwrap_or_default()
}

/// The title a chapter or document shows in the tree: the first line of its
/// file when it is `# 标题`, otherwise its stem.
fn title_of(path: &Path, stem: &str) -> String {
    read_title(path, stem).unwrap_or_else(|_| stem.to_string())
}

fn document_summary(vault_root: &Path, rel_path: String, file_name: String) -> DocumentSummary {
    let stem = md_stem(&file_name).unwrap_or_else(|| file_name.clone());
    let path = vault_root.join(&rel_path);
    let entry_key = entry_key(&path);
    let title = title_of(&path, &stem);
    DocumentSummary {
        entry_key,
        title,
        rel_path,
        file_name,
    }
}

/// A process can stop after claiming a delete, while publishing a book,
/// or before replacing a single file. Report the exact remaining location.
/// Never descend into a hidden claim, adopt it or decide it can be removed.
fn visible_name(
    root: &Path,
    entry: &fs::DirEntry,
    kind: fs::FileType,
    notices: &mut Vec<ScanNotice>,
) -> Option<String> {
    let name = entry.file_name();
    let name = name.to_str()?;
    let warning = if name.starts_with(".lore-trash-") {
        Some((
            "delete-remnant",
            "发现删除后留存的文件，请在文件管理器中核对",
        ))
    } else if name.starts_with(".lore-staging-")
        || (name.starts_with(".lore-") && name.ends_with(".tmp"))
    {
        Some(("staging-remnant", "发现写入暂存文件，请对照原件核对"))
    } else if name == LORE_DIR && !kind.is_dir() {
        Some(("invalid-book-data", "书内数据目录异常，请核对"))
    } else {
        None
    };
    if let Some((code, message)) = warning {
        let path = entry.path();
        let rel_path = path
            .strip_prefix(root)
            .ok()?
            .to_str()?
            .replace(std::path::MAIN_SEPARATOR, "/");
        notices.push(ScanNotice {
            code: code.into(),
            message: format!("{message}：{rel_path}"),
            rel_path,
        });
    }
    (!kind.is_symlink() && is_visible_entry(name)).then(|| name.to_owned())
}

fn scan_directories(
    vault_root: &Path,
    dir: &Path,
    rel_dir: &str,
    notices: &mut Vec<ScanNotice>,
) -> (Vec<DirectorySummary>, Vec<DocumentSummary>) {
    let mut directories: Vec<(String, DirectorySummary)> = Vec::new();
    let mut documents: Vec<(String, DocumentSummary)> = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return (Vec::new(), Vec::new());
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let Some(name) = visible_name(vault_root, &entry, file_type, notices) else {
            continue;
        };
        let path = entry.path();
        let rel = format!("{rel_dir}/{name}");
        if file_type.is_dir() {
            if has_book_marker(&path) {
                notices.push(ScanNotice {
                    code: "nested-book".to_string(),
                    rel_path: rel.clone(),
                    message: format!("“{name}”位于普通目录中，按普通目录处理，不识别为书。"),
                });
            }
            let entry_key = entry_key(&path);
            let (children, docs) = scan_directories(vault_root, &path, &rel, notices);
            directories.push((
                name.clone(),
                DirectorySummary {
                    entry_key,
                    name,
                    rel_path: rel,
                    directories: children,
                    documents: docs,
                },
            ));
        } else if file_type.is_file() && md_stem(&name).is_some() {
            documents.push((name.clone(), document_summary(vault_root, rel, name)));
        }
    }
    directories.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    documents.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    (
        directories.into_iter().map(|(_, item)| item).collect(),
        documents.into_iter().map(|(_, item)| item).collect(),
    )
}

/// Collect `.md` files that are not in a legal chapter slot under `正文/`.
fn collect_deep_documents(
    vault_root: &Path,
    dir: &Path,
    rel_dir: &str,
    documents: &mut Vec<(String, DocumentSummary)>,
    notices: &mut Vec<ScanNotice>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let Some(name) = visible_name(vault_root, &entry, file_type, notices) else {
            continue;
        };
        let path = entry.path();
        let rel = format!("{rel_dir}/{name}");
        if file_type.is_dir() {
            collect_deep_documents(vault_root, &path, &rel, documents, notices);
        } else if file_type.is_file() && md_stem(&name).is_some() {
            documents.push((
                name.clone(),
                document_summary(vault_root, rel.clone(), name.clone()),
            ));
            notices.push(ScanNotice {
                code: "deep-document".to_string(),
                rel_path: rel,
                message: format!("“{name}”位于章节结构之外，已按普通文档列出。"),
            });
        }
    }
}

fn scan_book(
    vault_root: &Path,
    book_dir: &Path,
    dir_name: &str,
    notices: &mut Vec<ScanNotice>,
) -> BookSummary {
    let book_key = entry_key(book_dir);
    let book_rel = dir_name.to_string();
    let content_dir = book_dir.join(CONTENT_DIR);
    let mut unvolumed: Vec<(String, ChapterSummary)> = Vec::new();
    let mut volumes: Vec<(String, VolumeSummary)> = Vec::new();
    let mut loose_documents: Vec<(String, DocumentSummary)> = Vec::new();

    if is_real_dir(&content_dir)
        && let Ok(entries) = fs::read_dir(&content_dir)
    {
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let Some(name) = visible_name(vault_root, &entry, file_type, notices) else {
                continue;
            };
            let path = entry.path();
            if file_type.is_dir() {
                let mut chapters: Vec<(String, ChapterSummary)> = Vec::new();
                let volume_key = entry_key(&path);
                let volume_rel = format!("{book_rel}/{CONTENT_DIR}/{name}");
                if let Ok(children) = fs::read_dir(&path) {
                    for child in children.flatten() {
                        let Ok(child_type) = child.file_type() else {
                            continue;
                        };
                        let Some(child_name) =
                            visible_name(vault_root, &child, child_type, notices)
                        else {
                            continue;
                        };
                        let child_path = child.path();
                        if child_type.is_file() {
                            let Some(stem) = md_stem(&child_name) else {
                                continue;
                            };
                            let rel = format!("{volume_rel}/{child_name}");
                            let entry_key = entry_key(&child_path);
                            let title = title_of(&child_path, &stem);
                            chapters.push((
                                child_name.clone(),
                                ChapterSummary {
                                    entry_key,
                                    title,
                                    rel_path: rel,
                                    file_name: child_name,
                                },
                            ));
                        } else if child_type.is_dir() {
                            collect_deep_documents(
                                vault_root,
                                &child_path,
                                &format!("{volume_rel}/{child_name}"),
                                &mut loose_documents,
                                notices,
                            );
                        }
                    }
                }
                chapters.sort_by(|a, b| natural_cmp(&a.0, &b.0));
                volumes.push((
                    name.clone(),
                    VolumeSummary {
                        entry_key: volume_key,
                        name,
                        rel_path: volume_rel,
                        chapters: chapters.into_iter().map(|(_, item)| item).collect(),
                    },
                ));
            } else if file_type.is_file() {
                let Some(stem) = md_stem(&name) else {
                    continue;
                };
                let rel = format!("{book_rel}/{CONTENT_DIR}/{name}");
                let entry_key = entry_key(&path);
                let title = title_of(&path, &stem);
                unvolumed.push((
                    name.clone(),
                    ChapterSummary {
                        entry_key,
                        title,
                        rel_path: rel,
                        file_name: name,
                    },
                ));
            }
        }
    }

    let mut ordinary_dirs: Vec<(String, DirectorySummary)> = Vec::new();
    let mut ordinary_docs: Vec<(String, DocumentSummary)> = Vec::new();
    if let Ok(entries) = fs::read_dir(book_dir) {
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let Some(name) = visible_name(vault_root, &entry, file_type, notices) else {
                continue;
            };
            if name == CONTENT_DIR {
                continue;
            }
            let path = entry.path();
            let rel = format!("{book_rel}/{name}");
            if file_type.is_dir() {
                if has_book_marker(&path) {
                    notices.push(ScanNotice {
                        code: "nested-book".to_string(),
                        rel_path: rel.clone(),
                        message: format!("“{name}”位于书目录的书稿区域，按普通目录处理。"),
                    });
                }
                let entry_key = entry_key(&path);
                let (children, docs) = scan_directories(vault_root, &path, &rel, notices);
                ordinary_dirs.push((
                    name.clone(),
                    DirectorySummary {
                        entry_key,
                        name,
                        rel_path: rel,
                        directories: children,
                        documents: docs,
                    },
                ));
            } else if file_type.is_file() && md_stem(&name).is_some() {
                ordinary_docs.push((name.clone(), document_summary(vault_root, rel, name)));
            }
        }
    }

    unvolumed.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    volumes.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    ordinary_dirs.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    ordinary_docs.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    loose_documents.sort_by(|a, b| natural_cmp(&a.0, &b.0));

    let mut documents: Vec<DocumentSummary> =
        ordinary_docs.into_iter().map(|(_, item)| item).collect();
    documents.extend(loose_documents.into_iter().map(|(_, item)| item));

    BookSummary {
        entry_key: book_key,
        name: book_name(book_dir).unwrap_or_else(|| {
            notices.push(marker_notice(dir_name));
            dir_name.to_owned()
        }),
        rel_path: book_rel,
        chapters: unvolumed.into_iter().map(|(_, item)| item).collect(),
        volumes: volumes.into_iter().map(|(_, item)| item).collect(),
        directories: ordinary_dirs.into_iter().map(|(_, item)| item).collect(),
        documents,
    }
}

/// Scan a vault root: top-level books plus ordinary directories and documents.
pub fn scan_vault(vault_root: &Path) -> Result<VaultTree, VaultError> {
    let root = canonical_root(vault_root)?;
    let mut books: Vec<(String, BookSummary)> = Vec::new();
    let mut directories: Vec<(String, DirectorySummary)> = Vec::new();
    let mut documents: Vec<(String, DocumentSummary)> = Vec::new();
    let mut notices: Vec<ScanNotice> = Vec::new();

    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let Some(name) = visible_name(&root, &entry, file_type, &mut notices) else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            if has_book_marker(&path) {
                books.push((name.clone(), scan_book(&root, &path, &name, &mut notices)));
            } else {
                if is_real_dir(&path.join(LORE_DIR)) {
                    notices.push(marker_notice(&name));
                }
                // The recursive scanner reports nested books while still
                // treating them as ordinary directories.
                let entry_key = entry_key(&path);
                let (children, docs) = scan_directories(&root, &path, &name, &mut notices);
                directories.push((
                    name.clone(),
                    DirectorySummary {
                        entry_key,
                        name: name.clone(),
                        rel_path: name,
                        directories: children,
                        documents: docs,
                    },
                ));
            }
        } else if file_type.is_file() && md_stem(&name).is_some() {
            documents.push((name.clone(), document_summary(&root, name.clone(), name)));
        }
    }

    books.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    directories.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    documents.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    notices.sort_by(|a, b| natural_cmp(&a.rel_path, &b.rel_path));

    Ok(VaultTree {
        books: books.into_iter().map(|(_, item)| item).collect(),
        directories: directories.into_iter().map(|(_, item)| item).collect(),
        documents: documents.into_iter().map(|(_, item)| item).collect(),
        notices,
    })
}

#[cfg(test)]
mod tests;
