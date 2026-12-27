use super::*;

#[test]
fn imports_gb18030_document_without_changing_markdown() {
    let root = temp_vault("import-doc");
    let src = temp_vault("source-doc");
    let file = src.join("笔记.md");
    let (bytes, _, _) = encoding_rs::GB18030.encode("# 标题\n\n**不做转义**");
    fs::write(&file, &bytes[..]).unwrap();
    let result = import_document(&writer(&root), &file, None, None).unwrap();
    assert_eq!(result.rel_path, "笔记.md");
    assert_eq!(
        fs::read_to_string(root.join("笔记.md")).unwrap(),
        "# 标题\n\n**不做转义**"
    );
    assert_ne!(result.report.source_encoding, "UTF-8");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
fn failed_import_leaves_no_partial_book_and_document_imports_are_unique() {
    let root = temp_vault("import-atomic");
    let src = temp_vault("source-atomic");
    let file = src.join("故事.txt");
    fs::write(&file, "第1章 开始\n正文").unwrap();
    create_book(&writer(&root).lock().unwrap(), "故事").unwrap();
    assert!(matches!(
        import_book_from_txt(&writer(&root), &file, "故事"),
        Err(VaultError::AlreadyExists(_))
    ));
    let hidden: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".lore-"))
        .collect();
    assert!(hidden.is_empty());

    let doc = src.join("笔记.md");
    fs::write(&doc, "内容").unwrap();
    let first = import_document(&writer(&root), &doc, None, None).unwrap();
    let second = import_document(&writer(&root), &doc, None, None).unwrap();
    assert_eq!(first.rel_path, "笔记.md");
    assert_eq!(second.rel_path, "笔记 (2).md");
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
