//! Tests of scanning a vault.

use super::*;
use crate::test_support::temp_vault;
use std::fs;

#[test]
fn scans_root_and_book_documents_and_reports_deep_documents() {
    let root = temp_vault("scan-docs");
    fs::write(root.join("随笔.md"), "# 随笔\n\n正文").unwrap();
    fs::create_dir_all(root.join("知识库/设定")).unwrap();
    fs::write(root.join("知识库/设定/人物.md"), "# 人物").unwrap();
    fs::create_dir_all(root.join("书/.lore")).unwrap();
    fs::write(root.join("书/.lore/book.json"), "{}").unwrap();
    fs::create_dir_all(root.join("书/正文/第一卷/深层")).unwrap();
    fs::write(root.join("书/正文/第一卷/第1章.md"), "# 第一章").unwrap();
    fs::write(root.join("书/正文/第一卷/深层/越界.md"), "# 越界").unwrap();
    fs::create_dir_all(root.join("书/大纲")).unwrap();
    fs::write(root.join("书/大纲/卷纲.md"), "# 卷纲").unwrap();
    fs::create_dir_all(root.join("知识库/嵌套/.lore")).unwrap();
    fs::write(root.join("知识库/嵌套/.lore/book.json"), "{}").unwrap();

    let tree = scan_vault(&root).unwrap();
    assert_eq!(tree.documents[0].title, "随笔");
    let knowledge = tree
        .directories
        .iter()
        .find(|dir| dir.name == "知识库")
        .unwrap();
    assert!(knowledge.directories.iter().any(|dir| dir.name == "设定"));
    let book = &tree.books[0];
    assert_eq!(book.directories[0].name, "大纲");
    assert!(book.documents.iter().any(|doc| doc.title == "越界"));
    assert!(
        tree.notices
            .iter()
            .any(|notice| notice.code == "deep-document")
    );
    assert!(
        tree.notices
            .iter()
            .any(|notice| notice.code == "nested-book")
    );
    fs::remove_dir_all(&root).unwrap();
}
