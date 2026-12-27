use super::*;

#[test]
fn same_text_in_a_replaced_entry_and_unplanned_data_cannot_authorize_rollback() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let token = f.token();
    let plan = fs::read(f.slot().join("plan.json")).unwrap();
    let old = f.root.join(DOCUMENT.source);
    let target = f.root.join(DOCUMENT.destination);
    let data = f.data.join("recovery").join(&f.id);
    let draft = data.join(".乙.md");
    let draft_file = fs::read_dir(&draft)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let before = fs::read(&draft_file).unwrap();
    let refused = || {
        assert!(f.pending().token.is_none());
        assert!(f.resolve(&token).is_err());
        assert_eq!(fs::read(f.slot().join("plan.json")).unwrap(), plan);
        assert!(draft_file.is_file());
    };

    // Independently created new name, even if contents agree.
    fs::write(&target, CONTENT).unwrap();
    refused();
    assert_eq!(fs::read(&target).unwrap(), CONTENT.as_bytes());
    fs::remove_file(&target).unwrap();
    #[cfg(unix)]
    {
        let moved = f.root.join("old-copy");
        fs::rename(&old, &moved).unwrap();
        fs::copy(&moved, &old).unwrap();
        let time = fs::metadata(&moved).unwrap().modified().unwrap();
        fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(time)
            .unwrap();
        refused();
        fs::remove_file(&old).unwrap();
        fs::rename(&moved, &old).unwrap();
        fs::hard_link(&old, &target).unwrap();
        refused();
        assert_eq!(fs::read(&target).unwrap(), CONTENT.as_bytes());
        fs::remove_file(&target).unwrap();
        std::os::unix::fs::symlink(&old, &target).unwrap();
        refused();
        assert!(fs::symlink_metadata(&target).unwrap().is_symlink());
        fs::remove_file(&target).unwrap();
    }
    // New hidden, empty and legacy slots are evidence too.
    for path in [
        data.join(".甲.md"),
        draft.join("新目录"),
        draft.join(".tmp"),
    ] {
        fs::create_dir(&path).unwrap();
        refused();
        assert!(path.is_dir());
        fs::remove_dir(path).unwrap();
    }
    for path in [
        data.join("甲.md.json"),
        data.join("乙.md.json"),
        draft.join("新记录.json"),
    ] {
        fs::write(&path, "新版数据").unwrap();
        refused();
        assert_eq!(fs::read(&path).unwrap(), "新版数据".as_bytes());
        fs::remove_file(path).unwrap();
    }
    assert_eq!(fs::read(&draft_file).unwrap(), before);
    f.settle(false);
}

#[test]
fn each_evidence_slot_matters_even_if_empty_and_after_all_moves() {
    let f = Fixture::new(Case {
        docs: &["旧书/正文/章节.md"],
        steps: 1,
        ..BOOK
    });
    f.run("after-marker-0", false, false);
    let token = f.token();
    let data = f.data.join("recovery").join(&f.id);
    for path in [
        data.join("旧书"),
        data.join("新书"),
        f.root.join("新书/.附件"),
    ] {
        fs::create_dir_all(&path).unwrap();
        assert!(f.pending().token.is_none());
        assert!(f.resolve(&token).is_err());
        fs::remove_dir(&path).unwrap();
    }
    f.settle(true);
}

#[test]
fn replacement_marker_changed_draft_or_foreign_metadata_preserve_both_names() {
    for fault in ["marker", "draft", "chapter", "book draft"] {
        let f = Fixture::new(BOOK);
        f.run("before-marker-0", false, false);
        let token = f.token();
        let file_in = |dir: PathBuf| fs::read_dir(dir).unwrap().next().unwrap().unwrap().path();
        let target = match fault {
            "marker" => f.root.join("新书/.lore/book.json"),
            "draft" => file_in(
                f.data
                    .join("recovery")
                    .join(&f.id)
                    .join("新书/设定/.草图.md"),
            ),
            "chapter" => f.root.join("新书/正文/章节.md"),
            _ => file_in(f.root.join("新书/.lore/recovery/.章节.md")),
        };
        fs::write(&target, "外部修改").unwrap();
        assert!(f.pending().token.is_none());
        assert!(f.resolve(&token).is_err());
        assert_eq!(fs::read(&target).unwrap(), "外部修改".as_bytes());
        assert!(f.slot().join("plan.json").is_file());
        assert!(f.root.join("新书").is_dir());
        assert!(!f.root.join("旧书").exists());
    }
}

#[test]
fn a_token_cannot_complete_a_second_rename_at_the_same_location() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let token = f.token();
    f.settle(false);
    f.run("after-move-1", false, false);
    assert_ne!(token, f.token());
    assert!(f.resolve(&token).is_err());
    assert!(f.slot().join("plan.json").is_file());
    f.settle(false);
}

#[test]
fn an_unexpected_or_broken_plan_never_grants_scope_or_cleanup() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let token = f.token();
    let path = f.slot().join("plan.json");
    let original = fs::read(&path).unwrap();
    let expected = f.writer().review("无关.md", &[]).unwrap();
    let mut changes = vec![b"{".to_vec(), vec![b'x'; 128 * 1024]];
    let mut tampered: serde_json::Value = serde_json::from_slice(&original).unwrap();
    tampered["version"] = 14.into();
    changes.push(serde_json::to_vec(&tampered).unwrap());
    let text = String::from_utf8(original.clone()).unwrap();
    changes.push(text.replace("甲.md", "伪.md").into_bytes());
    for bytes in changes {
        fs::write(&path, &bytes).unwrap();
        let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
        assert!(pending.from.is_none() && pending.to.is_none() && pending.token.is_none());
        assert!(f.resolve(&token).is_err());
        assert!(
            f.writer()
                .apply(VaultMutation::Delete {
                    rel_path: "无关.md".into(),
                    expected: expected.clone()
                })
                .is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    fs::write(&path, original).unwrap();
    let duplicate = f.slot().join("preparing.json");
    fs::copy(&path, &duplicate).unwrap();
    assert!(f.resolve(&token).is_err());
    assert!(duplicate.is_file() && path.is_file());
    fs::remove_file(duplicate).unwrap();
    f.settle(false);
}
