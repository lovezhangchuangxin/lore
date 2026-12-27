//! Tests of the importer, one file for each kind of input.

mod book;
mod document;
mod renumber;
mod report;
mod sequence;
mod sequence_sites;
mod toc;
mod volumes;
mod write;

use std::fs;

use crate::error::VaultError;
use crate::import::{import_book_from_txt, import_document};
use crate::ops::create_book;
use crate::scan::scan_vault;
use crate::test_support::{temp_vault, writer};

/// Chapter titles as the tree shows them, in display order.
fn titles(chapters: &[crate::model::ChapterSummary]) -> Vec<String> {
    chapters
        .iter()
        .map(|chapter| chapter.title.clone())
        .collect()
}

/// Chapters directly under `正文/`, as `title | body` in tree order.
fn loose(root: &std::path::Path, book: &str) -> Vec<(String, String)> {
    let tree = scan_vault(root).unwrap();
    let book = tree
        .books
        .iter()
        .find(|summary| summary.rel_path == book)
        .unwrap();
    book.chapters
        .iter()
        .map(|chapter| {
            (
                chapter.title.clone(),
                fs::read_to_string(root.join(&chapter.rel_path)).unwrap(),
            )
        })
        .collect()
}

/// Chapters directly under `正文/` as `title | body`, by title, for books
/// whose numbers do not run in order and so do not sort like the book does.
fn by_title(root: &std::path::Path, book: &str) -> Vec<(String, String)> {
    let mut chapters = loose(root, book);
    chapters.sort_by(|a, b| a.0.cmp(&b.0));
    chapters
}

/// The same on the expected side.
fn sorted(mut chapters: Vec<(String, String)>) -> Vec<(String, String)> {
    chapters.sort_by(|a, b| a.0.cmp(&b.0));
    chapters
}
