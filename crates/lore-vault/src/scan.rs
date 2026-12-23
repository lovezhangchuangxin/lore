use std::fs;
use std::path::Path;

use lore_core::{md_stem, natural_cmp, read_text_file, title_from_content};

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

fn book_name(book_dir: &Path, fallback: &str) -> String {
    let Ok(raw) = fs::read_to_string(book_dir.join(LORE_DIR).join("book.json")) else {
        return fallback.to_string();
    };
    let Ok(meta) = serde_json::from_str::<BookMeta>(&raw) else {
        return fallback.to_string();
    };
    let title = meta.title.trim();
    if title.is_empty() {
        fallback.to_string()
    } else {
        title.to_string()
    }
}

fn document_summary(vault_root: &Path, rel_path: String, file_name: String) -> DocumentSummary {
    let stem = md_stem(&file_name).unwrap_or_else(|| file_name.clone());
    let title = match read_text_file(&vault_root.join(&rel_path)) {
        Ok(file) => title_from_content(&file.text, &stem),
        Err(_) => stem,
    };
    DocumentSummary {
        title,
        rel_path,
        file_name,
    }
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
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_visible_entry(&name) {
            continue;
        }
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
            let (children, docs) = scan_directories(vault_root, &path, &rel, notices);
            directories.push((
                name.clone(),
                DirectorySummary {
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
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_visible_entry(&name) {
            continue;
        }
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
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_visible_entry(&name) {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                let mut chapters: Vec<(String, ChapterSummary)> = Vec::new();
                let volume_rel = format!("{book_rel}/{CONTENT_DIR}/{name}");
                if let Ok(children) = fs::read_dir(&path) {
                    for child in children.flatten() {
                        let Ok(child_type) = child.file_type() else {
                            continue;
                        };
                        if child_type.is_symlink() {
                            continue;
                        }
                        let child_name = child.file_name().to_string_lossy().into_owned();
                        if !is_visible_entry(&child_name) {
                            continue;
                        }
                        let child_path = child.path();
                        if child_type.is_file() {
                            let Some(stem) = md_stem(&child_name) else {
                                continue;
                            };
                            let rel = format!("{volume_rel}/{child_name}");
                            let title = match read_text_file(&child_path) {
                                Ok(file) => title_from_content(&file.text, &stem),
                                Err(_) => stem,
                            };
                            chapters.push((
                                child_name.clone(),
                                ChapterSummary {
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
                let title = match read_text_file(&path) {
                    Ok(file) => title_from_content(&file.text, &stem),
                    Err(_) => stem,
                };
                unvolumed.push((
                    name.clone(),
                    ChapterSummary {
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
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_visible_entry(&name) || name == CONTENT_DIR {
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
                let (children, docs) = scan_directories(vault_root, &path, &rel, notices);
                ordinary_dirs.push((
                    name.clone(),
                    DirectorySummary {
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
        name: book_name(book_dir, dir_name),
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
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_visible_entry(&name) {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            if has_book_marker(&path) {
                books.push((name.clone(), scan_book(&root, &path, &name, &mut notices)));
            } else {
                // The recursive scanner reports nested books while still
                // treating them as ordinary directories.
                let (children, docs) = scan_directories(&root, &path, &name, &mut notices);
                directories.push((
                    name.clone(),
                    DirectorySummary {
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
