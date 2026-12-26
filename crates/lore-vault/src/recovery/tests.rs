use super::*;
use crate::{
    SaveMode, create_book, delete_entry, register_vault, save_content, test_support::temp_vault,
};
use lore_core::read_text_file;

fn cases(test: impl Fn(&Path, &Path, &str, &str, &Path)) {
    let root = temp_vault("drafts");
    let data = temp_vault("app");
    let id = register_vault(&data, &root).unwrap().vault_id;
    create_book(&root, "书").unwrap();
    for (rel, dir) in [
        ("书/正文/卷/稿.MD", root.join("书/.lore/recovery/卷/.稿.MD")),
        (
            "目录/稿.md",
            data.join("recovery").join(&id).join("目录/.稿.md"),
        ),
    ] {
        let file = root.join(rel);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "原稿").unwrap();
        test(&data, &root, &id, rel, &dir);
    }
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

fn record_path(dir: &Path, token: &str) -> PathBuf {
    dir.join(format!("{}.json", token.split_once(':').unwrap().0))
}

#[test]
fn unreadable_and_deferred_drafts_survive_publication_save_and_reopen() {
    cases(|data, root, id, rel, dir| {
        let read = || read_recovery(data, root, id, rel).unwrap();
        let file = root.join(rel);
        let baseline = read_text_file(&file).unwrap().version();
        assert!(read().records.is_empty());
        let earlier = write_recovery(data, root, id, rel, "稍后处理").unwrap();
        let path = record_path(dir, &earlier);
        let original = fs::read(&path).unwrap();
        let corrupt = dir.join(format!("{}.json", new_key()));
        let future = old_slot(dir);
        let raw = br#"{"version":999,"content":"unique"}"#;
        fs::write(&corrupt, [0xff, 0x00, 0x0a]).unwrap();
        fs::write(&future, raw).unwrap();
        assert_eq!(read().warnings.len(), 2);
        let mine = write_recovery(data, root, id, rel, "新稿").unwrap();
        assert_eq!(read().records.len(), 2);
        assert!(
            read()
                .records
                .iter()
                .any(|r| r.token == mine && r.info.log.content == "新稿")
        );
        save_content(root, rel, "新稿", SaveMode::Checked(baseline)).unwrap();
        assert!(clear_recovery(data, root, id, rel, &mine).unwrap());
        assert!(!clear_recovery(data, root, id, rel, &mine).unwrap());
        let reopened = read();
        assert_eq!(reopened.warnings.len(), 2);
        assert_eq!(reopened.records.len(), 1);
        assert_eq!(reopened.records[0].token, earlier);
        assert_eq!(fs::read(&future).unwrap(), raw);
        assert_eq!(fs::read(&corrupt).unwrap(), [0xff, 0x00, 0x0a]);
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_to_string(file).unwrap(), "新稿");
        if rel.starts_with("书/") {
            assert!(delete_entry(root, "书").is_err());
        }
    });
}

#[test]
fn replaced_records_are_never_removed_by_stale_receipts() {
    cases(|data, root, id, rel, dir| {
        let mine = write_recovery(data, root, id, rel, "本地").unwrap();
        let path = record_path(dir, &mine);
        let mut value: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        value["deviceId"] = "other".into();
        value["savedAtMs"] = 1.into();
        value["content"] = "独立写入".into();
        let raw = serde_json::to_vec(&value).unwrap();
        fs::write(&path, &raw).unwrap();
        assert_eq!(
            clear_recovery(data, root, id, rel, &mine)
                .unwrap_err()
                .code(),
            "conflict"
        );
        let record = read_recovery(data, root, id, rel)
            .unwrap()
            .records
            .remove(0);
        assert!(record.info.from_other_device && record.info.stale);
        assert_ne!(record.token, mine);
        let next = write_recovery(data, root, id, rel, "本地继续").unwrap();
        assert!(clear_recovery(data, root, id, rel, &next).unwrap());
        assert_eq!(fs::read(&path).unwrap(), raw);
        // Even a metadata-only or whitespace change invalidates a read receipt.
        let mut changed = raw.clone();
        changed.push(b' ');
        for bytes in [
            changed,
            vec![0xff],
            b"{bad".to_vec(),
            br#"{"version":999}"#.to_vec(),
        ] {
            fs::write(&path, &bytes).unwrap();
            assert!(clear_recovery(data, root, id, rel, &record.token).is_err());
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    });
}

#[test]
fn replacement_after_first_check_survives_under_its_original_name() {
    cases(|data, root, id, rel, dir| {
        let mine = write_recovery(data, root, id, rel, "已保存").unwrap();
        let path = record_path(dir, &mine);
        let replacement = write_recovery(data, root, id, rel, "外部新稿").unwrap();
        let external = record_path(dir, &replacement);
        let original = fs::read(&external).unwrap();
        let target = resolve_target(data, root, id, rel).unwrap();
        let error = clear_record(&target, id, &mine, || {
            fs::rename(&external, &path).unwrap();
        })
        .unwrap_err();
        assert_eq!(error.code(), "conflict");
        assert_eq!(fs::read(&path).unwrap(), original);
        let reopened = read_recovery(data, root, id, rel).unwrap();
        assert_eq!(reopened.records.len(), 1);
        assert_eq!(reopened.records[0].info.log.content, "外部新稿");
        assert_ne!(reopened.records[0].token, mine);
    });
}

#[test]
fn receipts_require_the_original_vault_path_and_record_even_for_identical_content() {
    cases(|data, root, id, rel, dir| {
        let first = write_recovery(data, root, id, rel, "相同").unwrap();
        let second = write_recovery(data, root, id, rel, "相同").unwrap();
        assert_ne!(first, second);
        let other = rel.replace('稿', "副本");
        let target = resolve_target(data, root, id, &other).unwrap();
        fs::create_dir_all(&target.directory).unwrap();
        fs::copy(
            record_path(dir, &first),
            record_path(&target.directory, &first),
        )
        .unwrap();
        assert!(clear_recovery(data, root, id, &other, &first).is_err());
        assert!(clear_recovery(data, root, id, rel, "../bad:bad").is_err());
        if rel.starts_with("书/") {
            assert!(clear_recovery(data, root, "other", rel, &first).is_err());
            fs::remove_file(root.join("书/.lore/book.json")).unwrap();
        } else {
            assert!(
                read_recovery(data, root, "other", rel)
                    .unwrap()
                    .records
                    .is_empty()
            );
        }
        assert!(clear_recovery(data, root, id, rel, &first).unwrap());
        assert_eq!(
            read_recovery(data, root, id, rel).unwrap().records[0].token,
            second
        );
        assert!(clear_recovery(data, root, id, rel, &second).unwrap());
        assert!(!dir.exists());
    });
}

#[test]
fn rejects_unsafe_paths_and_vault_ids() {
    let data = temp_vault("data");
    let vault = temp_vault("root");
    let vault_id = String::from("v");
    fs::write(vault.join("安全.md"), "内容").unwrap();
    for bad in [
        "../逃逸.md",
        "/etc/passwd.md",
        "设定\\人物.md",
        "正文/../逃逸.md",
        ".lore/隐藏.md",
        "设定/.",
        "",
    ] {
        assert!(
            write_recovery(&data, &vault, &vault_id, bad, "坏").is_err(),
            "should reject {bad:?}"
        );
    }
    assert!(write_recovery(&data, &vault, &vault_id, "笔记.txt", "坏").is_err());
    assert!(write_recovery(&data, &vault, "../坏", "安全.md", "坏").is_err());
    assert!(write_recovery(&data, &vault, &vault_id, "安全.md", "好").is_ok());

    #[cfg(unix)]
    {
        let outside = temp_vault("safety-outside");
        let linked_dir = vault.join("链接");
        std::os::unix::fs::symlink(&outside, &linked_dir).unwrap();
        let err = write_recovery(&data, &vault, &vault_id, "链接/x.md", "坏").unwrap_err();
        assert!(matches!(err, VaultError::InvalidPath(_)));

        // A symlinked recovery directory inside a book is rejected too.
        create_book(&vault, "书").unwrap();
        fs::write(vault.join("书/正文/第1章.md"), "正文").unwrap();
        let fake_recovery = outside.join("recovery");
        fs::create_dir_all(&fake_recovery).unwrap();
        std::os::unix::fs::symlink(&fake_recovery, vault.join("书/.lore/recovery")).unwrap();
        let err = write_recovery(&data, &vault, &vault_id, "书/正文/第1章.md", "坏").unwrap_err();
        assert!(matches!(err, VaultError::InvalidPath(_)));
        fs::remove_dir_all(outside).unwrap();
    }
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(vault).unwrap();
}
