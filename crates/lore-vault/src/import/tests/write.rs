//! Tests of writing an imported book to disk.

use super::*;

#[test]
fn import_writes_the_book_and_leaves_no_staging_folder() {
    let root = temp_vault("import-written");
    let src = temp_vault("source-written");
    let file = src.join("书.txt");
    fs::write(
        &file,
        "第一卷 起\n第1章 开始\n正文一。\n第2章 转折\n\n正文二。\n第1章 开始\n重名。\n",
    )
    .unwrap();
    let result = import_book_from_txt(&writer(&root), &file, "长夜").unwrap();
    assert_eq!(result.report.volumes, 1);
    assert_eq!(result.report.chapters, 3);
    // The staging folder left with the rename: only the book is in the vault.
    let mut entries: Vec<String> = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    entries.sort();
    assert_eq!(entries, ["长夜"]);
    let book = root.join("长夜");
    let meta: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(book.join(".lore/book.json")).unwrap()).unwrap();
    assert_eq!(meta["title"], "长夜");
    assert_eq!(
        fs::read_to_string(book.join("正文/第一卷 起/第1章 开始.md")).unwrap(),
        "# 第1章 开始\n正文一。\n"
    );
    assert_eq!(
        fs::read_to_string(book.join("正文/第一卷 起/第2章 转折.md")).unwrap(),
        "# 第2章 转折\n正文二。\n"
    );
    // A repeated title gets the next free name instead of overwriting.
    assert_eq!(
        fs::read_to_string(book.join("正文/第一卷 起/第1章 开始 (2).md")).unwrap(),
        "# 第1章 开始\n重名。\n"
    );
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

#[test]
#[cfg(unix)]
fn import_into_a_vault_it_cannot_write_to_leaves_nothing_behind() {
    use std::os::unix::fs::PermissionsExt as _;

    let root = temp_vault("import-readonly");
    let src = temp_vault("source-readonly");
    let file = src.join("书.txt");
    fs::write(&file, "第1章 开始\n正文一。\n").unwrap();
    let entries: Vec<String> = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    let mode = fs::metadata(&root).unwrap().permissions().mode();
    let mut read_only = fs::metadata(&root).unwrap().permissions();
    read_only.set_mode(mode & !0o222);
    fs::set_permissions(&root, read_only).unwrap();
    let err = import_book_from_txt(&writer(&root), &file, "长夜").unwrap_err();
    assert!(matches!(err, VaultError::Io(_)), "{err:?}");
    assert_eq!(
        fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>(),
        entries,
        "nothing may be left in the vault"
    );
    let mut writable = fs::metadata(&root).unwrap().permissions();
    writable.set_mode(mode);
    fs::set_permissions(&root, writable).unwrap();
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&src).unwrap();
}
