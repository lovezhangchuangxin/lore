use super::*;
use crate::ops::create_book;
use crate::test_support::temp_vault;
use crate::test_support::{draft, rename, writer};
use crate::{clear_recovery, read_recovery};

fn legacy_log(path: &Path, rel: &str, kind: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let value = serde_json::json!({
        "version": 1, "relPath": rel, "kind": kind, "content": "旧草稿\n原文",
        "deviceId": "other", "deviceName": "旧电脑", "savedAtMs": 42, "extra": true,
    });
    fs::write(path, value.to_string()).unwrap();
}

#[test]
fn book_volume_and_chapter_renames_keep_both_data_roots_and_all_drafts() {
    let root = temp_vault("rename-book");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    create_book(&writer(&root).lock().unwrap(), "书").unwrap();
    fs::create_dir_all(root.join("书/正文/卷/深层")).unwrap();
    let old = "书/正文/卷/第1章.MD";
    let text = "# 保留标题\r\n正文";
    fs::write(root.join(old), text).unwrap();
    let first = draft(&data, &root, id, old, "旧草稿").unwrap();
    draft(&data, &root, id, old, "新草稿").unwrap();
    let read = |rel| {
        read_recovery(&data, &root, id, rel)
            .unwrap()
            .records
            .remove(0)
            .info
    };
    assert_eq!(read(old).log.rel_path, old);
    for rel in ["书/设定.md", "书/正文/卷/深层/文档.md", "书/正文/散章.md"] {
        fs::write(root.join(rel), "正文").unwrap();
        draft(&data, &root, id, rel, rel).unwrap();
    }
    rename(&data, &root, id, "书", "新书").unwrap();
    assert!(!data.join("recovery").join(id).join("书").exists());
    assert_eq!(read("新书/设定.md").log.content, "书/设定.md");
    assert_eq!(read("新书/正文/散章.md").log.content, "书/正文/散章.md");
    assert_eq!(
        read("新书/正文/卷/第1章.MD").log.rel_path,
        "新书/正文/卷/第1章.MD"
    );
    rename(&data, &root, id, "新书/正文/卷", "新卷").unwrap();
    assert_eq!(
        read("新书/正文/新卷/深层/文档.md").log.content,
        "书/正文/卷/深层/文档.md"
    );
    assert!(!root.join("新书/.lore/recovery/卷").exists());
    assert!(!data.join("recovery").join(id).join("新书/正文/卷").exists());
    let result = rename(&data, &root, id, "新书/正文/新卷/第1章.MD", "新:章.md").unwrap();
    let new = "新书/正文/新卷/新_章.md";
    assert_eq!(result.rel_path, new);
    assert_eq!(fs::read_to_string(root.join(new)).unwrap(), text);
    let directory = root.join("新书/.lore/recovery/新卷/.新_章.md");
    let set = read_recovery(&data, &root, id, new).unwrap();
    assert_eq!(set.records.len(), 2);
    assert!(clear_recovery(&data, &root, id, new, &first).is_err());
    let mut texts = Vec::new();
    for entry in set.records {
        assert_eq!(entry.info.log.rel_path, new);
        texts.push(entry.info.log.content);
        assert!(clear_recovery(&data, &root, id, new, &entry.token).unwrap());
    }
    texts.sort();
    assert_eq!(texts, ["新草稿", "旧草稿"]);
    assert!(!directory.exists());
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn document_subtree_rename_is_scoped_by_component_and_vault() {
    let root = temp_vault("rename-doc");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    let logs = data.join("recovery").join(id);
    fs::create_dir_all(root.join("设定/子目录")).unwrap();
    let old = "设定/子目录/Notes.md";
    fs::write(root.join(old), "正文").unwrap();
    draft(&data, &root, id, old, "旧草稿\n原文").unwrap();
    let other = temp_vault("rename-other");
    let other_id = &crate::register_vault(&data, &other).unwrap().vault_id;
    draft(&data, &other, other_id, old, "另一书库").unwrap();
    draft(&data, &root, id, "设定集/子目录/Notes.md", "旁支").unwrap();
    rename(&data, &root, id, "设定", "资料").unwrap();
    assert!(!logs.join("设定").exists());
    let result = rename(&data, &root, id, "资料/子目录/Notes.md", "notes").unwrap();
    let read = |root: &Path, vault, rel| {
        read_recovery(&data, root, vault, rel)
            .unwrap()
            .records
            .remove(0)
            .info
            .log
    };
    assert_eq!(result.rel_path, "资料/子目录/notes.md");
    assert_eq!(read(&root, id, &result.rel_path).content, "旧草稿\n原文");
    assert_eq!(read(&other, other_id, old).content, "另一书库");
    assert_eq!(read(&root, id, "设定集/子目录/Notes.md").content, "旁支");
    assert!(
        read_recovery(&data, &root, id, old)
            .unwrap()
            .records
            .is_empty()
    );
    let token = read_recovery(&data, &root, id, &result.rel_path)
        .unwrap()
        .records
        .remove(0)
        .token;
    assert!(clear_recovery(&data, &root, id, &result.rel_path, &token).unwrap());
    assert!(!logs.join("资料").exists());
    fs::remove_dir_all(other).unwrap();
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn orphan_target_blocks_rename_even_without_a_source_log() {
    let root = temp_vault("rename-conflict");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    fs::write(root.join("a.md"), "原文").unwrap();
    draft(&data, &root, id, "b.md", "不能覆盖").unwrap();
    for source in [None, Some("不能丢")] {
        if let Some(content) = source {
            draft(&data, &root, id, "a.md", content).unwrap();
        }
        let err = rename(&data, &root, id, "a.md", "b").unwrap_err();
        assert_eq!(err.code(), "already-exists");
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "原文");
        assert!(!root.join("b.md").exists());
        let read = |rel| {
            read_recovery(&data, &root, id, rel)
                .unwrap()
                .records
                .into_iter()
                .next()
                .map(|entry| entry.info.log.content)
        };
        assert_eq!(read("b.md").as_deref(), Some("不能覆盖"));
        assert_eq!(read("a.md").as_deref(), source);
    }
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn mismatched_and_unrecognized_chapter_logs_are_never_reassigned() {
    let root = temp_vault("rename-invalid");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    create_book(&writer(&root).lock().unwrap(), "书").unwrap();
    let rel = "书/正文/章.md";
    fs::write(root.join(rel), "正文").unwrap();
    let log = root.join("书/.lore/recovery/章.md.json");
    for (old, kind) in [
        ("书/正文/别章.md", "chapter"),
        ("../正文/章.md", "chapter"),
        (rel, "document"),
    ] {
        legacy_log(&log, old, kind);
        assert!(
            !read_recovery(&data, &root, id, rel)
                .unwrap()
                .warnings
                .is_empty()
        );
        assert!(rename(&data, &root, id, rel, "新章").is_err());
    }
    for raw in ["{", r#"{"version":99}"#] {
        fs::write(&log, raw).unwrap();
        assert!(rename(&data, &root, id, rel, "新章").is_err());
        assert_eq!(fs::read_to_string(&log).unwrap(), raw);
    }
    assert!(root.join(rel).exists());
    assert!(!root.join("书/正文/新章.md").exists());
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn unsupported_book_metadata_rolls_back_the_book_and_its_ordinary_logs() {
    let root = temp_vault("rename-metadata");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    create_book(&writer(&root).lock().unwrap(), "旧书").unwrap();
    let marker = root.join("旧书/.lore/book.json");
    let raw = r#"{"version":42,"title":"旧书","other":true}"#;
    fs::write(&marker, raw).unwrap();
    draft(&data, &root, id, "旧书/笔记.md", "草稿").unwrap();
    let error = rename(&data, &root, id, "旧书", "新书").unwrap_err();
    assert_eq!(error.code(), "unsupported-format");
    assert_eq!(fs::read_to_string(marker).unwrap(), raw);
    assert!(!root.join("新书").exists());
    assert!(
        data.join("recovery")
            .join(id)
            .join("旧书/.笔记.md")
            .is_dir()
    );
    assert!(!data.join("recovery").join(id).join("新书").exists());
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn conflict_after_preflight_undoes_earlier_moves_and_preserves_both_copies() {
    let root = temp_vault("rename-race");
    fs::write(root.join("a.md"), "正文").unwrap();
    fs::write(root.join("a.md.json"), "草稿").unwrap();
    let draft = PathMove::sibling(root.join("a.md.json"), "b.md.json").unwrap();
    let entry = PathMove::sibling(root.join("a.md"), "b.md").unwrap();
    fs::write(root.join("b.md"), "外部写入").unwrap();
    let err = draft
        .claim_and_remove(|claimed| {
            assert_eq!(fs::read_to_string(claimed).unwrap(), "草稿");
            move_path(&entry.from, &entry.to)?;
            panic!("unexpected commit")
        })
        .unwrap_err();
    assert_eq!(err.code(), "already-exists");
    assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "正文");
    assert_eq!(fs::read_to_string(root.join("b.md")).unwrap(), "外部写入");
    assert_eq!(fs::read_to_string(root.join("a.md.json")).unwrap(), "草稿");
    assert!(!root.join("b.md.json").exists());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn symlinks_in_log_ancestors_and_subtrees_are_never_followed() {
    use std::os::unix::fs::symlink;

    let root = temp_vault("rename-symlinks");
    let data = temp_vault("rename-data");
    let id = &crate::register_vault(&data, &root).unwrap().vault_id;
    fs::create_dir(root.join("目录")).unwrap();
    fs::write(root.join("目录/a.md"), "正文").unwrap();
    let outside = data.join("outside");
    let log = outside.join("a.md.json");
    legacy_log(&log, "目录/a.md", "document");
    let before = fs::read(&log).unwrap();
    let logs = data.join("recovery").join(id).join("目录");
    fs::create_dir_all(logs.parent().unwrap()).unwrap();
    symlink(&outside, &logs).unwrap();
    assert!(rename(&data, &root, id, "目录/a.md", "b").is_err());
    fs::remove_file(&logs).unwrap();
    fs::create_dir(&logs).unwrap();
    symlink(&log, logs.join("a.md.json")).unwrap();
    assert!(rename(&data, &root, id, "目录", "新目录").is_err());
    assert!(root.join("目录/a.md").exists());
    assert_eq!(fs::read(&log).unwrap(), before);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn rollback_refuses_to_clobber_a_recreated_source_and_reports_both_paths() {
    let root = temp_vault("rollback");
    fs::write(root.join("old"), "原件").unwrap();
    fs::write(root.join("a"), "数据").unwrap();
    let first = PathMove::sibling(root.join("a"), "b").unwrap();
    let other = PathMove::sibling(root.join("old"), "new").unwrap();
    // A failed independent claim must not prevent rollback of the first.
    let error = first
        .claim_and_remove(|_| {
            other.claim_and_remove(|_| {
                fs::write(root.join("old"), "外部新建")?;
                Err(std::io::Error::other("写入失败").into())
            })
        })
        .unwrap_err();
    assert_eq!(error.code(), "unconfirmed");
    let error = error.to_string();
    assert!(error.contains("未能撤销") && error.contains("old") && error.contains("new"));
    assert_eq!(fs::read_to_string(root.join("old")).unwrap(), "外部新建");
    assert_eq!(fs::read_to_string(root.join("new")).unwrap(), "原件");
    assert_eq!(fs::read_to_string(root.join("a")).unwrap(), "数据");
    assert!(!root.join("b").exists());
    fs::remove_dir_all(root).unwrap();
}
