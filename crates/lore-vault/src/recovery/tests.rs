use super::*;
use crate::ops::create_book;
use crate::test_support::{draft, writer};
use crate::{SaveMode, register_vault, test_support::temp_vault};
use lore_core::read_text_file;

fn cases(test: impl Fn(&Path, &Path, &str, &str, &Path)) {
    let root = temp_vault("drafts");
    let data = temp_vault("app");
    let id = register_vault(&data, &root).unwrap().vault_id;
    create_book(&writer(&root).lock().unwrap(), "书").unwrap();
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
fn discard_removes_only_confirmed_stale_drafts_and_releases_the_deleted_name() {
    cases(|data, root, id, rel, dir| {
        let writer = crate::VaultWriter::new(data, root, id, &[]);
        let file = root.join(rel);
        let baseline = read_text_file(&file).unwrap().version();
        draft(data, root, id, rel, "旧稿").unwrap();
        let matching = list_drafts(data, root, id).unwrap().entries.pop().unwrap();
        assert_eq!(matching.state, DraftState::Matching);
        let error = writer
            .apply(crate::VaultMutation::DiscardDraft {
                id: matching.id.clone(),
                draft_rel_path: rel.into(),
            })
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
        assert_eq!(list_drafts(data, root, id).unwrap().entries.len(), 1);

        let next = writer
            .save_content(rel, "新版", SaveMode::Checked(baseline))
            .unwrap();
        fs::remove_file(&file).unwrap();
        let stale = list_drafts(data, root, id).unwrap().entries.pop().unwrap();
        assert_eq!(stale.state, DraftState::Orphan);
        assert_eq!(
            writer
                .save_content(rel, "重建", SaveMode::Overwrite(next.clone()))
                .unwrap_err()
                .code(),
            "conflict"
        );
        let receipt = writer
            .apply(crate::VaultMutation::DiscardDraft {
                id: stale.id,
                draft_rel_path: rel.into(),
            })
            .unwrap();
        assert_eq!(receipt.rel_path, rel);
        assert!(matches!(receipt.effect, crate::MutationEffect::Discarded));
        assert!(!dir.exists());
        writer
            .save_content(rel, "重建", SaveMode::Overwrite(next))
            .unwrap();
        assert_eq!(read_text_file(&file).unwrap().text, "重建");
        assert!(list_drafts(data, root, id).unwrap().entries.is_empty());
    });
    cases(|data, root, id, rel, dir| {
        let unknown = dir.join(format!("{}.json", new_key()));
        fs::create_dir_all(dir).unwrap();
        fs::write(&unknown, br#"{"version":999,"content":"keep"}"#).unwrap();
        let entry = list_drafts(data, root, id).unwrap().entries.pop().unwrap();
        assert_eq!(entry.state, DraftState::Unknown);
        let error = crate::VaultWriter::new(data, root, id, &[])
            .apply(crate::VaultMutation::DiscardDraft {
                id: entry.id,
                draft_rel_path: rel.into(),
            })
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
        assert_eq!(
            fs::read(&unknown).unwrap(),
            br#"{"version":999,"content":"keep"}"#
        );
    });
}

#[test]
fn unreadable_and_deferred_drafts_survive_publication_save_and_reopen() {
    cases(|data, root, id, rel, dir| {
        let read = || read_recovery(data, root, id, rel).unwrap();
        let file = root.join(rel);
        let baseline = read_text_file(&file).unwrap().version();
        assert!(read().records.is_empty());
        let earlier = draft(data, root, id, rel, "稍后处理").unwrap();
        let path = record_path(dir, &earlier);
        let original = fs::read(&path).unwrap();
        let corrupt = dir.join(format!("{}.json", new_key()));
        let future = old_slot(dir);
        let raw = br#"{"version":999,"content":"unique"}"#;
        fs::write(&corrupt, [0xff, 0x00, 0x0a]).unwrap();
        fs::write(&future, raw).unwrap();
        assert_eq!(read().warnings.len(), 2);
        let mine = draft(data, root, id, rel, "新稿").unwrap();
        assert_eq!(read().records.len(), 2);
        assert!(
            read()
                .records
                .iter()
                .any(|r| r.token == mine && r.info.log.content == "新稿")
        );
        crate::VaultWriter::new(data, root, id, &[])
            .save_content(rel, "新稿", SaveMode::Checked(baseline))
            .unwrap();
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
            let writer = crate::VaultWriter::new(data, root, id, &[]);
            let expected = writer.review("书", &[]).unwrap();
            assert!(
                writer
                    .apply(crate::VaultMutation::Delete {
                        rel_path: "书".into(),
                        expected
                    })
                    .is_err()
            );
        }
    });
}

#[test]
fn replaced_records_are_never_removed_by_stale_receipts() {
    cases(|data, root, id, rel, dir| {
        let mine = draft(data, root, id, rel, "本地").unwrap();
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
        let next = draft(data, root, id, rel, "本地继续").unwrap();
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
        let mine = draft(data, root, id, rel, "已保存").unwrap();
        let path = record_path(dir, &mine);
        let replacement = draft(data, root, id, rel, "外部新稿").unwrap();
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
        let first = draft(data, root, id, rel, "相同").unwrap();
        let second = draft(data, root, id, rel, "相同").unwrap();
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
            let marker = root.join("书/.lore/book.json");
            let original = fs::read(&marker).unwrap();
            fs::remove_file(&marker).unwrap();
            let records = read_recovery(data, root, id, rel).unwrap();
            assert_eq!(records.records.len(), 2);
            assert!(records.records.iter().all(|entry| !entry.verified));
            assert!(!records.warnings.is_empty());
            assert!(clear_recovery(data, root, id, rel, &first).is_err());
            fs::write(marker, original).unwrap();
        } else {
            assert!(read_recovery(data, root, "other", rel).is_err());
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
    let vault_id = register_vault(&data, &vault).unwrap().vault_id;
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
            draft(&data, &vault, &vault_id, bad, "坏").is_err(),
            "should reject {bad:?}"
        );
    }
    assert!(draft(&data, &vault, &vault_id, "笔记.txt", "坏").is_err());
    assert!(draft(&data, &vault, "../坏", "安全.md", "坏").is_err());
    assert!(draft(&data, &vault, &vault_id, "安全.md", "好").is_ok());

    #[cfg(unix)]
    {
        let outside = temp_vault("safety-outside");
        let linked_dir = vault.join("链接");
        std::os::unix::fs::symlink(&outside, &linked_dir).unwrap();
        let err = draft(&data, &vault, &vault_id, "链接/x.md", "坏").unwrap_err();
        assert!(matches!(err, VaultError::InvalidPath(_)));

        // A symlinked recovery directory inside a book is rejected too.
        create_book(&writer(&vault).lock().unwrap(), "书").unwrap();
        fs::write(vault.join("书/正文/第1章.md"), "正文").unwrap();
        let fake_recovery = outside.join("recovery");
        fs::create_dir_all(&fake_recovery).unwrap();
        std::os::unix::fs::symlink(&fake_recovery, vault.join("书/.lore/recovery")).unwrap();
        let err = draft(&data, &vault, &vault_id, "书/正文/第1章.md", "坏").unwrap_err();
        assert!(matches!(err, VaultError::InvalidPath(_)));
        fs::remove_dir_all(outside).unwrap();
    }
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(vault).unwrap();
}
