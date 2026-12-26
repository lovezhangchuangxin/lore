use std::fs;
use std::path::PathBuf;
use std::sync::Barrier;
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use lore_core::{read_text_file, write_text_atomic};
use lore_vault::{
    SaveMode, create_book, delete_entry, rename_chapter_title, rename_entry, save_content,
};

struct Vault(PathBuf);
impl Vault {
    fn new(tag: &str) -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("lore-race-{tag}-{}-{stamp}", std::process::id()));
        fs::create_dir(&root).unwrap();
        create_book(&root, "书").unwrap();
        Self(root)
    }
}
impl Drop for Vault {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn only_one_submission_can_consume_the_same_baseline() {
    let vault = Vault::new("writers");
    let root = &vault.0;
    #[derive(Clone, Copy)]
    enum Writer {
        Atomic,
        Save,
        Title,
        Unchanged,
    }
    use Writer::*;
    let chapter = "书/正文/稿.md";
    let document = "普通.md";
    for (rel, left, right) in [
        (document, Atomic, Atomic),
        (document, Save, Save),
        (document, Unchanged, Unchanged),
        (chapter, Atomic, Atomic),
        (chapter, Save, Save),
        (chapter, Save, Title),
        (chapter, Title, Title),
        (chapter, Atomic, Title),
    ] {
        let path = root.join(rel);
        for _ in 0..5 {
            let original = "# 旧题\n原稿";
            fs::write(&path, original).unwrap();
            let before = read_text_file(&path).unwrap().version();
            let meeting = Barrier::new(2);
            let submit = |writer, value: &str| {
                let text = match writer {
                    Title => format!("# {value}\n原稿"),
                    Unchanged => original.to_owned(),
                    Atomic | Save => value.repeat(20_000),
                };
                meeting.wait();
                let result = match writer {
                    Atomic => write_text_atomic(&path, &text, Some(&before))
                        .map(|_| ())
                        .map_err(|e| e.code()),
                    Title => rename_chapter_title(root, rel, value, &before)
                        .map(|_| ())
                        .map_err(|e| e.code()),
                    Save | Unchanged => {
                        save_content(root, rel, &text, SaveMode::Checked(before.clone()))
                            .map(|_| ())
                            .map_err(|e| e.code())
                    }
                };
                result.map(|()| text)
            };
            let mut results = thread::scope(|scope| {
                let a = scope.spawn(|| submit(left, "甲"));
                let b = scope.spawn(|| submit(right, "乙"));
                [a.join().unwrap(), b.join().unwrap()]
            });
            results.sort_by_key(Result::is_err);
            let [winner, loser] = results;
            let expected = winner.unwrap();
            assert_eq!(loser.unwrap_err(), "conflict");
            assert_eq!(fs::read_to_string(&path).unwrap(), expected);
            assert_eq!(
                fs::read_dir(path.parent().unwrap())
                    .unwrap()
                    .flatten()
                    .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
                    .count(),
                0
            );
        }
    }
}

#[test]
fn a_save_cannot_resurrect_a_moved_or_deleted_document() {
    let vault = Vault::new("paths");
    let root = &vault.0;
    let id = lore_vault::register_vault(&root.join(".data"), root)
        .unwrap()
        .vault_id;
    for delete in [false, true] {
        let rel = "原稿.md";
        fs::write(root.join(rel), "旧").unwrap();
        let version = read_text_file(&root.join(rel)).unwrap().version();
        let meeting = Barrier::new(2);
        let saved = thread::scope(|scope| {
            let save = scope.spawn(|| {
                meeting.wait();
                save_content(root, rel, "新", SaveMode::Checked(version))
            });
            meeting.wait();
            if delete {
                delete_entry(root, rel).unwrap();
            } else {
                rename_entry(&root.join(".data"), root, &id, rel, "新名").unwrap();
            }
            save.join().unwrap()
        });
        assert!(!root.join(rel).exists());
        if let Err(err) = &saved {
            assert_eq!(err.code(), "conflict");
        }
        if !delete {
            assert_eq!(
                fs::read_to_string(root.join("新名.md")).unwrap(),
                if saved.is_ok() { "新" } else { "旧" }
            );
        }
    }
}
