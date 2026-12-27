use std::fs;
use std::path::PathBuf;
use std::sync::Barrier;
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use lore_core::{read_text_file, write_text_atomic};
use lore_vault::{SaveMode, VaultMutation::*, VaultWriter};

fn writer(root: &std::path::Path) -> VaultWriter {
    let data = root.join(".data");
    let id = lore_vault::register_vault(&data, root).unwrap().vault_id;
    VaultWriter::new(&data, root, &id, &[])
}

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
        writer(&root)
            .apply(CreateBook { name: "书".into() })
            .unwrap();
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
    let storage = writer(root);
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
            let source_token = storage
                .source_token(&lore_vault::SourceSelection::read(root, rel).unwrap(), &[])
                .unwrap();
            let meeting = Barrier::new(2);
            let submit = |writer, value: &str| {
                let text = match writer {
                    Title => format!("# {value}\n原稿"),
                    Unchanged => original.to_owned(),
                    Atomic | Save => value.repeat(20_000),
                };
                meeting.wait();
                let result = match writer {
                    Atomic => write_text_atomic(&path, &text, &before)
                        .map(|_| ())
                        .map_err(|e| e.code()),
                    Title => storage
                        .apply(Retitle {
                            rel_path: rel.into(),
                            title: value.into(),
                            expected: before.clone(),
                            source_token: source_token.clone(),
                        })
                        .map(|_| ())
                        .map_err(|e| e.code()),
                    Save | Unchanged => storage
                        .save_content(rel, &text, SaveMode::Checked(before.clone()))
                        .map(|_| ())
                        .map_err(|e| e.code()),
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
    let storage = writer(root);
    for delete in [false, true] {
        let rel = "原稿.md";
        fs::write(root.join(rel), "旧").unwrap();
        let version = read_text_file(&root.join(rel)).unwrap().version();
        let expected = storage
            .source_token(&lore_vault::SourceSelection::read(root, rel).unwrap(), &[])
            .unwrap();
        let meeting = Barrier::new(2);
        let (saved, changed) = thread::scope(|scope| {
            let save = scope.spawn(|| {
                meeting.wait();
                storage.save_content(rel, "新", SaveMode::Checked(version))
            });
            meeting.wait();
            let changed = if delete {
                storage.apply(Delete {
                    rel_path: rel.into(),
                    expected,
                })
            } else {
                storage.apply(Rename {
                    rel_path: rel.into(),
                    new_name: "新名".into(),
                    expected,
                })
            };
            (save.join().unwrap(), changed)
        });
        // A confirmation is tied to exactly the reviewed bytes. Either the
        // checked save wins or the structural operation wins, never both.
        if let Err(err) = changed {
            assert_eq!(err.code(), "conflict");
            saved.unwrap();
            assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), "新");
            if !delete {
                assert!(!root.join("新名.md").exists());
            }
        } else {
            assert_eq!(saved.unwrap_err().code(), "conflict");
            assert!(!root.join(rel).exists());
            if !delete {
                assert_eq!(fs::read_to_string(root.join("新名.md")).unwrap(), "旧");
            }
        }
    }
}
