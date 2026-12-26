//! Provider listings contain display names, not filesystem paths or document IDs.
use super::CommandError;
use lore_core::{chapter_location, md_stem, natural_cmp, title_from_content};
use lore_vault::{
    BookSummary, CONTENT_DIR, ChapterSummary, DirectorySummary, DocumentSummary, FileKind,
    ScanNotice, VaultTree, VolumeSummary, validate_rel,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
pub(super) struct Listing {
    name: String,
    children: Option<Vec<Listing>>,
    marker: Option<String>,
    first: Option<String>,
}

pub(super) fn kind(rel: &str, marked: bool) -> FileKind {
    if marked
        && rel
            .split_once('/')
            .is_some_and(|(_, tail)| chapter_location(Path::new(tail)).is_some())
    {
        FileKind::Chapter
    } else {
        FileKind::Document
    }
}

fn directory(
    name: String,
    rel_path: String,
    mut entries: Vec<Listing>,
    notices: &mut Vec<ScanNotice>,
) -> Result<DirectorySummary, CommandError> {
    entries.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    let mut directories = Vec::new();
    let mut documents = Vec::new();
    for entry in entries {
        let file = entry.name;
        if file.contains('/') || validate_rel(&file).is_err() {
            return Err(CommandError::new("invalid-path", "无法安全定位目录项"));
        }
        let path = if rel_path.is_empty() {
            file.clone()
        } else {
            format!("{rel_path}/{file}")
        };
        if let Some(children) = entry.children {
            if entry.marker.is_some() && !rel_path.is_empty() {
                notices.push(ScanNotice {
                    code: "nested-book".into(),
                    rel_path: path.clone(),
                    message: format!("“{file}”位于普通目录中，按普通目录处理。"),
                });
            }
            directories.push(directory(file, path, children, notices)?);
        } else if let Some(stem) = md_stem(&file) {
            documents.push(DocumentSummary {
                title: title_from_content(entry.first.as_deref().unwrap_or_default(), &stem),
                rel_path: path,
                file_name: file,
            });
        }
    }
    Ok(DirectorySummary {
        name,
        rel_path,
        directories,
        documents,
    })
}

fn chapters(files: Vec<DocumentSummary>) -> Vec<ChapterSummary> {
    files
        .into_iter()
        .map(|doc| ChapterSummary {
            title: doc.title,
            rel_path: doc.rel_path,
            file_name: doc.file_name,
        })
        .collect()
}

fn deep(dir: DirectorySummary, book: &mut BookSummary, notices: &mut Vec<ScanNotice>) {
    for doc in dir.documents {
        notices.push(ScanNotice {
            code: "deep-document".into(),
            rel_path: doc.rel_path.clone(),
            message: format!("“{}”位于章节结构之外，按普通文档列出。", doc.file_name),
        });
        book.documents.push(doc);
    }
    for child in dir.directories {
        deep(child, book, notices);
    }
}

pub(super) fn scan(list: Vec<Listing>) -> Result<VaultTree, CommandError> {
    let markers: std::collections::HashMap<_, _> = list
        .iter()
        .filter_map(|e| Some((e.name.clone(), e.marker.clone()?)))
        .collect();
    let mut notices = vec![];
    let root = directory(String::new(), String::new(), list, &mut notices)?;
    let mut directories = vec![];
    let mut books = vec![];
    for dir in root.directories {
        let Some(marker) = markers.get(&dir.name) else {
            directories.push(dir);
            continue;
        };
        let name = serde_json::from_str::<serde_json::Value>(marker)
            .ok()
            .and_then(|v| Some(v["title"].as_str()?.trim().to_owned()))
            .filter(|s| !s.is_empty())
            .unwrap_or(dir.name);
        let mut book = BookSummary {
            name,
            rel_path: dir.rel_path,
            chapters: vec![],
            volumes: vec![],
            directories: vec![],
            documents: dir.documents,
        };
        for child in dir.directories {
            if child.name != CONTENT_DIR {
                book.directories.push(child);
                continue;
            }
            book.chapters = chapters(child.documents);
            for volume in child.directories {
                book.volumes.push(VolumeSummary {
                    name: volume.name,
                    rel_path: volume.rel_path,
                    chapters: chapters(volume.documents),
                });
                for dir in volume.directories {
                    deep(dir, &mut book, &mut notices);
                }
            }
        }
        books.push(book);
    }
    Ok(VaultTree {
        books,
        directories,
        documents: root.documents,
        notices,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_marked_top_level_books_have_chapters() {
        let listing = json!([
            {"name":"资料", "children":[{"name":"说明.MD"}]},
            {"name":"书", "marker":"{}", "children":[{"name":"正文", "children":[
              {"name":"第10章.md"},{"name":"第2章.md","first":"# 雨夜"},
              {"name":"卷", "children":[{"name":"章.md"},{"name":"深", "children":[{"name":"例.md"}]}]}
            ]}]}
        ]);
        let tree = scan(serde_json::from_value(listing).unwrap()).unwrap();
        assert_eq!(tree.directories[0].documents[0].title, "说明");
        let book = &tree.books[0];
        assert_eq!(book.name, "书");
        assert_eq!(book.chapters[0].title, "雨夜");
        assert_eq!(
            kind(&book.volumes[0].chapters[0].rel_path, true),
            FileKind::Chapter
        );
        assert_eq!(kind(&book.documents[0].rel_path, true), FileKind::Document);
        assert_eq!(kind(&book.chapters[0].rel_path, false), FileKind::Document);
        assert_eq!(tree.notices[0].code, "deep-document");
    }
}
