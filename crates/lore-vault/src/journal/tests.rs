mod abandon;
mod evidence;
mod scope;

use super::*;

pub(super) fn boundary(stage: &str, moved: usize) -> Result<()> {
    let point = format!("{stage}-{moved}");
    if std::env::var("LORE_TEST_RENAME_INTERRUPT").as_deref() == Ok(&point) {
        std::process::exit(77);
    }
    if std::env::var("LORE_TEST_RENAME_ERROR").as_deref() == Ok(&point) {
        return Err(std::io::Error::other("simulated rename I/O failure").into());
    }
    Ok(())
}

use std::process::Command;

use crate::{SaveMode, VaultMutation, VaultWriter, read_recovery, register_vault, write_recovery};

const CHILD: &str = "LORE_TEST_RENAME_ROOT";
const CONTENT: &str = "正文\r\n保留换行\r\n";
const DRAFT: &str = "稍后处理的草稿";
const MARKER: &str = "{\r\n  \"version\":1, \"title\":\"旧书\",\r\n  \"extra\":{\"title\":\"旧书\",\"n\":12345678901234567890123456789}\r\n}\r\n";

#[derive(Clone, Copy)]
struct Case {
    source: &'static str,
    destination: &'static str,
    docs: &'static [&'static str],
    steps: usize,
    book: bool,
}

const DOCUMENT: Case = Case {
    source: "甲.md",
    destination: "乙.md",
    docs: &["甲.md"],
    steps: 2,
    book: false,
};
const CHAPTER: Case = Case {
    source: "旧书/正文/甲.md",
    destination: "旧书/正文/乙.md",
    docs: &["旧书/正文/甲.md"],
    steps: 2,
    book: false,
};
const BOOK: Case = Case {
    source: "旧书",
    destination: "新书",
    docs: &["旧书/正文/章节.md", "旧书/设定/草图.md"],
    steps: 2,
    book: true,
};
const VOLUME: Case = Case {
    source: "旧书/正文/卷一",
    destination: "旧书/正文/第一卷",
    docs: &["旧书/正文/卷一/章.md", "旧书/正文/卷一/旧档/普通.md"],
    steps: 3,
    book: false,
};

struct Fixture {
    dir: PathBuf,
    data: PathBuf,
    root: PathBuf,
    id: String,
    case: Case,
}

impl Fixture {
    fn new(case: Case) -> Self {
        let dir = crate::test_support::temp_vault("journal");
        let root = dir.join("vault");
        let data = dir.join("data");
        fs::create_dir_all(root.join("旧书/.lore")).unwrap();
        fs::create_dir(root.join("旧书/正文")).unwrap();
        fs::write(root.join("旧书/.lore/book.json"), MARKER).unwrap();
        fs::write(root.join("无关.md"), "旧").unwrap();
        let id = register_vault(&data, &root).unwrap().vault_id;
        for rel in case.docs {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, CONTENT).unwrap();
            let version = lore_core::read_text_file(&path).unwrap().version();
            write_recovery(&data, &root, &id, rel, DRAFT, &version).unwrap();
        }
        Self {
            dir,
            data,
            root,
            id,
            case,
        }
    }

    fn slot(&self) -> PathBuf {
        self.data.join("rename").join(&self.id)
    }

    fn writer(&self) -> VaultWriter {
        VaultWriter::new(&self.data, &self.root, &self.id, &[])
    }

    fn run(&self, point: &str, resume: bool, fault: bool) {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", "journal::tests::restart_matrix", "--nocapture"])
            .env(CHILD, &self.dir)
            .env("LORE_TEST_RENAME_SOURCE", self.case.source)
            .env(
                "LORE_TEST_RENAME_NAME",
                self.case.destination.rsplit('/').next().unwrap(),
            )
            .env("LORE_TEST_RENAME_RESUME", if resume { "yes" } else { "no" });
        let expected = if fault {
            command.env("LORE_TEST_RENAME_ERROR", point);
            0
        } else {
            command.env("LORE_TEST_RENAME_INTERRUPT", point);
            77
        };
        let result = command.output().unwrap();
        assert_eq!(
            result.status.code(),
            Some(expected),
            "{} {point} {} {}",
            self.case.source,
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
    }

    fn pending(&self) -> PendingRename {
        assert_eq!(
            register_vault(&self.data, &self.root).unwrap().vault_id,
            self.id
        );
        let pending = pending_rename(&self.data, &self.root, &self.id)
            .unwrap()
            .unwrap();
        assert_eq!(pending.from.as_deref(), Some(self.case.source));
        assert_eq!(pending.to.as_deref(), Some(self.case.destination));
        pending
    }

    fn token(&self) -> String {
        let status = self.pending();
        status
            .token
            .unwrap_or_else(|| panic!("{}: {}", self.case.source, status.message))
    }

    fn resolve(&self, token: &str) -> Result<RenameResolution> {
        reconcile_rename(&self.data, &self.root, &self.id, token, &[])
    }

    fn assert_terminal(&self, committed: bool) {
        let source = self.case.source;
        let current = if committed {
            self.case.destination
        } else {
            source
        };
        assert!(
            pending_rename(&self.data, &self.root, &self.id)
                .unwrap()
                .is_none()
        );
        let actual = self.root.join(current);
        let names = fs::read_dir(actual.parent().unwrap())
            .unwrap()
            .map(|item| item.unwrap().file_name())
            .collect::<Vec<_>>();
        assert!(names.contains(&actual.file_name().unwrap().to_owned()));
        let absent = if committed {
            source
        } else {
            self.case.destination
        };
        assert!(!names.contains(&Path::new(absent).file_name().unwrap().to_owned()));
        for rel in self.case.docs {
            let rel = rel.replacen(source, current, 1);
            assert_eq!(fs::read(self.root.join(&rel)).unwrap(), CONTENT.as_bytes());
            let drafts = read_recovery(&self.data, &self.root, &self.id, &rel).unwrap();
            assert!(drafts.warnings.is_empty(), "{:?}", drafts.warnings);
            assert_eq!(drafts.records.len(), 1);
            assert_eq!(drafts.records[0].info.log.content, DRAFT);
        }
        if self.case.book {
            let marker = if committed {
                MARKER.replacen("旧书", "新书", 1)
            } else {
                MARKER.into()
            };
            assert_eq!(
                fs::read(actual.join(".lore/book.json")).unwrap(),
                marker.as_bytes()
            );
        }
    }

    fn settle(&self, committed: bool) {
        let token = self.token();
        let result = self.resolve(&token).unwrap();
        assert_eq!(
            result.rel_path,
            if committed {
                self.case.destination
            } else {
                self.case.source
            }
        );
        assert_eq!(result.warning, None);
        assert!(self.resolve(&token).is_err());
        self.assert_terminal(committed);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

/// Exercise the normal public API in a new process. Exit points live only in
/// the crate's unit-test executable. The parent has no in-memory plan to reuse.
fn child(dir: PathBuf) {
    assert_eq!(dir.parent(), Some(std::env::temp_dir().as_path()));
    assert!(
        dir.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("lore-vault-test-journal-")
    );
    let root = dir.join("vault");
    let data = dir.join("data");
    let id = register_vault(&data, &root).unwrap().vault_id;
    let outcome = if std::env::var("LORE_TEST_RENAME_RESUME").unwrap() == "yes" {
        let token = pending_rename(&data, &root, &id)
            .unwrap()
            .unwrap()
            .token
            .unwrap();
        reconcile_rename(&data, &root, &id, &token, &[]).map(|r| r.warning)
    } else {
        let rel_path = std::env::var("LORE_TEST_RENAME_SOURCE").unwrap();
        let new_name = std::env::var("LORE_TEST_RENAME_NAME").unwrap();
        let writer = VaultWriter::new(&data, &root, &id, &[]);
        let expected = writer.review(&rel_path, &[]).unwrap();
        writer
            .apply(VaultMutation::Rename {
                rel_path,
                new_name,
                expected,
            })
            .map(|r| r.warning)
    };
    match std::env::var("LORE_TEST_RENAME_ERROR").as_deref() {
        Ok("retiring-0" | "after-marker-0" | "after-move-2") => assert!(outcome.unwrap().is_some()),
        Ok("before-marker-0" | "before-move-1" | "prepared-0") => {
            assert_eq!(outcome.unwrap_err().code(), "io")
        }
        Ok("published-0" | "before-undo-2" | "after-undo-2") => {
            assert_eq!(outcome.unwrap_err().code(), "unconfirmed")
        }
        _ => panic!("child did not hit interrupt: {outcome:?}"),
    }
}

#[test]
fn restart_matrix() {
    if let Some(dir) = std::env::var_os(CHILD) {
        return child(dir.into());
    }
    let cases = [
        DOCUMENT,
        CHAPTER,
        Case {
            source: "Notes.md",
            destination: "notes.md",
            docs: &["Notes.md"],
            ..DOCUMENT
        },
        Case {
            source: "目录",
            destination: "新目录",
            docs: &["目录/子目录/普通.md"],
            ..DOCUMENT
        },
        VOLUME,
        BOOK,
        Case {
            docs: &["旧书/正文/章节.md"],
            steps: 1,
            ..BOOK
        },
    ];
    for case in cases {
        let mut points = vec![
            ("prepared-0".to_string(), false),
            ("published-0".into(), false),
            ("retiring-0".into(), true),
            ("unlinked-0".into(), true),
            ("retired-0".into(), true),
        ];
        for n in 0..case.steps {
            points.push((format!("before-move-{n}"), false));
            points.push((
                format!("after-move-{}", n + 1),
                n + 1 == case.steps && !case.book,
            ));
        }
        if case.book {
            points.push(("before-marker-0".into(), false));
            points.push(("after-marker-0".into(), true));
        }
        for (point, committed) in points {
            let f = Fixture::new(case);
            let expected = f.writer().review(case.source, &[]).unwrap();
            f.run(&point, false, false);
            if point == "retired-0" || point == "unlinked-0" {
                f.assert_terminal(true);
                continue;
            }
            for rel in [case.source, case.destination] {
                for path in [rel.to_string(), format!("{rel}/子目录/文档.md")] {
                    let err = f
                        .writer()
                        .apply(VaultMutation::Delete {
                            rel_path: path,
                            expected: expected.clone(),
                        })
                        .unwrap_err();
                    assert_eq!(err.code(), "conflict");
                    assert!(err.to_string().contains("改名"), "{err}");
                }
            }
            let other = lore_core::read_text_file(&f.root.join("无关.md")).unwrap();
            f.writer()
                .save_content("无关.md", "无关新稿", SaveMode::Checked(other.version()))
                .unwrap();
            f.settle(committed);
        }
    }
}

#[test]
fn rollback_and_retirement_can_be_interrupted_again() {
    for stage in [
        "before-undo-2",
        "after-undo-2",
        "before-undo-1",
        "after-undo-1",
        "retiring-0",
        "unlinked-0",
        "retired-0",
    ] {
        let f = Fixture::new(BOOK);
        f.run("before-marker-0", false, false);
        let old_token = f.token();
        f.run(stage, true, false);
        if stage == "retired-0" || stage == "unlinked-0" {
            f.assert_terminal(false);
        } else {
            if stage != "before-undo-2" {
                assert!(f.resolve(&old_token).is_err());
            }
            f.settle(false);
        }
    }
}

#[test]
fn io_failures_distinguish_rejection_commit_and_partial_recovery() {
    for stage in [
        "prepared-0",
        "published-0",
        "before-move-1",
        "before-marker-0",
        "after-marker-0",
        "retiring-0",
    ] {
        let f = Fixture::new(BOOK);
        f.run(stage, false, true);
        match stage {
            "before-marker-0" | "before-move-1" => f.assert_terminal(false),
            "prepared-0" | "published-0" => f.settle(false),
            _ => f.settle(true),
        }
    }
    // An error after the last move is a verified new state, not a failed
    // request. Keep its plan so the user can acknowledge the outcome.
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-2", false, true);
    f.settle(true);
    for stage in ["before-undo-2", "after-undo-2", "retiring-0"] {
        let f = Fixture::new(BOOK);
        f.run("before-marker-0", false, false);
        f.run(stage, true, true);
        f.settle(false);
    }
}
