use super::*;

#[cfg(unix)]
fn without_write_access<T>(path: &std::path::Path, act: impl FnOnce() -> T) -> T {
    use std::os::unix::fs::PermissionsExt as _;
    // The directory can move during the operation. Its descriptor still
    // identifies it when restoring permissions for the fixture's cleanup.
    let directory = fs::File::open(path).unwrap();
    let original = directory.metadata().unwrap().permissions();
    let mut locked = original.clone();
    locked.set_mode(locked.mode() & !0o222);
    directory.set_permissions(locked).unwrap();
    let outcome = act();
    directory.set_permissions(original).unwrap();
    outcome
}

#[test]
#[cfg(unix)]
fn a_failed_recursive_cleanup_after_the_visible_delete_is_committed_with_a_location() {
    use lore_vault::{MutationEffect, WriteOutcome};
    let lib = Library::new();
    let dir = lib.root.join("资料");
    lib.put("资料/只读/稿.md", "待核对");
    let outcome = without_write_access(&dir.join("只读"), || {
        WriteOutcome::from(lib.writer().apply(lib.delete("资料")))
    });
    let WriteOutcome::Committed { value } = outcome else {
        panic!("{outcome:?}")
    };
    assert_eq!(value.rel_path, "资料");
    assert!(matches!(value.effect, MutationEffect::Deleted));
    assert!(!dir.exists());
    let residual = fs::read_dir(&lib.root).unwrap().next().unwrap().unwrap();
    let name = residual.file_name();
    let name = name.to_str().unwrap();
    assert!(name.starts_with(".lore-trash-"));
    assert!(value.warning.unwrap().contains(name));
    assert_eq!(
        fs::read_to_string(residual.path().join("只读/稿.md")).unwrap(),
        "待核对"
    );
}

#[test]
#[cfg(unix)]
fn a_failed_draft_claim_preserves_the_record_and_its_sibling_for_an_exact_retry() {
    use std::path::Path;
    let lib = Library::new();
    let rel = "正文.md";
    let version = lib.put(rel, "作者已保存");
    let token = lib.draft(rel, "上一次", &version);
    let previous = lib.inventory().entries.pop().unwrap();
    lib.draft(rel, "这一次", &version);
    let records = lib.inventory().entries;
    assert_eq!(records.len(), 2);
    let original = records
        .iter()
        .map(|r| fs::read(&r.location).unwrap())
        .collect::<Vec<_>>();
    let clear = || clear_recovery(&lib.data, &lib.root, &lib.id, rel, &token);
    let directory = Path::new(&previous.location).parent().unwrap();
    assert!(without_write_access(directory, clear).is_err());
    for (entry, bytes) in records.iter().zip(original) {
        assert_eq!(fs::read(&entry.location).unwrap(), bytes);
    }
    assert!(clear().unwrap());
    assert!(!clear().unwrap());
    let remaining = lib.inventory().entries;
    assert_eq!(remaining.len(), 1);
    assert_eq!(
        lib.inspect(&remaining[0].id).unwrap().content.as_deref(),
        Some("这一次")
    );
    assert_eq!(
        read_text_file(&lib.root.join(rel)).unwrap().version(),
        version
    );
}

#[test]
fn startup_exposes_hidden_claims_and_staging_siblings_without_descending_into_them() {
    let lib = Library::new();
    lib.book();
    let leftovers = [
        ".lore-staging-01",
        "笔记/.lore-trash-02",
        "书/.lore-staging-03",
        "书/正文/.lore-trash-04",
        "书/正文/卷/.lore-trash-05",
        "书/正文/卷/旧稿/.lore-staging-06",
    ];
    for rel in leftovers {
        lib.put(&format!("{rel}/隐藏.md"), "原件");
    }
    lib.put("书/正文/卷/.lore-777-888-999.tmp", "单文件暂存");
    lib.put("笔记/.普通隐藏项.md", "不展示");
    for _ in 0..2 {
        let scan = lore_vault::scan_vault(&lib.root).unwrap();
        assert_eq!(scan.notices.len(), leftovers.len() + 1);
        assert!(scan.books[0].documents.is_empty());
        assert!(scan.books[0].volumes[0].chapters.is_empty());
        assert!(scan.directories[0].documents.is_empty());
        for rel in leftovers {
            let notice = scan.notices.iter().find(|n| n.rel_path == rel).unwrap();
            assert!(notice.message.contains(rel));
            assert_eq!(
                fs::read_to_string(lib.root.join(rel).join("隐藏.md")).unwrap(),
                "原件"
            );
        }
        assert!(
            scan.notices
                .iter()
                .any(|n| n.message.contains("书/正文/卷/.lore-777-888-999.tmp"))
        );
        assert_eq!(
            fs::read_to_string(lib.root.join("书/正文/卷/.lore-777-888-999.tmp")).unwrap(),
            "单文件暂存"
        );
    }
}
