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

#[test]
fn review_respects_open_paths_on_both_sides_before_undoing_a_visible_move() {
    let f = Fixture::new(BOOK);
    f.run("before-marker-0", false, false);
    let token = f.token();
    for path in ["旧书/设定/草图.md", "新书/正文/章节.md"] {
        let error = reconcile_rename(&f.data, &f.root, &f.id, &token, &[path.into()]).unwrap_err();
        assert_eq!(error.code(), "already-exists");
        assert!(f.root.join("新书/正文/章节.md").is_file());
        assert_eq!(f.token(), token);
    }
    let result =
        reconcile_rename(&f.data, &f.root, &f.id, &token, &["旧书库/资料.md".into()]).unwrap();
    assert_eq!(result.rel_path, "旧书");
    f.assert_terminal(false);
}

#[test]
fn a_plan_from_another_vault_cannot_block_only_the_recorded_names_or_move_anything() {
    let first = Fixture::new(DOCUMENT);
    let second = Fixture::new(DOCUMENT);
    let expected = second.writer().review("无关.md", &[]).unwrap();
    first.run("after-move-1", false, false);
    let token = first.token();
    fs::create_dir_all(second.slot()).unwrap();
    let copy = second.slot().join("plan.json");
    let original = fs::read(first.slot().join("plan.json")).unwrap();
    fs::write(&copy, &original).unwrap();
    let pending = pending_rename(&second.data, &second.root, &second.id)
        .unwrap()
        .unwrap();
    assert!(pending.from.is_none() && pending.to.is_none() && pending.token.is_none());
    assert!(second.resolve(&token).is_err());
    let err = second
        .writer()
        .apply(VaultMutation::Delete {
            expected,
            rel_path: "无关.md".into(),
        })
        .unwrap_err();
    assert_eq!(err.code(), "conflict");
    assert_eq!(fs::read(&copy).unwrap(), original);
    first.settle(false);
    fs::remove_file(&copy).unwrap();
    second.assert_terminal(false);
}

#[test]
fn aliases_and_ancestors_of_either_side_cannot_evade_a_pending_plan() {
    let f = Fixture::new(Case {
        source: "章节/Café.md",
        destination: "章节/Résumé.md",
        docs: &["章节/Café.md"],
        ..DOCUMENT
    });
    let expected = f.writer().review(f.case.source, &[]).unwrap();
    f.run("after-move-1", false, false);
    for path in [
        "章节",
        "章节/CAFE\u{301}.md",
        "章节/re\u{301}sume\u{301}.MD",
    ] {
        let error = f
            .writer()
            .apply(VaultMutation::Delete {
                rel_path: path.into(),
                expected: expected.clone(),
            })
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
        assert!(error.to_string().contains("改名"), "{error}");
        let error =
            reconcile_rename(&f.data, &f.root, &f.id, &f.token(), &[path.into()]).unwrap_err();
        assert_eq!(error.code(), "already-exists");
    }
    f.settle(false);
}

#[test]
fn partial_plan_does_not_authorize_a_first_move_or_cleanup() {
    let f = Fixture::new(DOCUMENT);
    let expected = f.writer().review("无关.md", &[]).unwrap();
    f.run("staging-created-0", false, false);
    let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
    assert!(pending.token.is_none() && pending.from.is_none());
    let partial = f.slot().join("preparing.json");
    assert!(f.resolve("").is_err());
    assert!(
        f.writer()
            .apply(VaultMutation::Delete {
                rel_path: "无关.md".into(),
                expected: expected.clone()
            })
            .is_err()
    );
    assert!(fs::read(&partial).unwrap().is_empty());
    assert_eq!(
        fs::read(f.root.join(DOCUMENT.source)).unwrap(),
        CONTENT.as_bytes()
    );
    let records = read_recovery(&f.data, &f.root, &f.id, DOCUMENT.source).unwrap();
    assert_eq!(records.records[0].info.log.content, DRAFT);
    assert!(!records.records[0].verified);
    assert!(!f.root.join(DOCUMENT.destination).exists());
}

#[test]
fn an_interrupted_draft_is_visible_and_exportable_but_cannot_be_claimed_or_overwritten() {
    use crate::{DraftState, clear_recovery, inspect_draft, list_drafts};

    for case in [DOCUMENT, CHAPTER] {
        let f = Fixture::new(case);
        let version = lore_core::read_text_file(&f.root.join(case.source))
            .unwrap()
            .version();
        f.run("after-move-1", false, false);
        let reviewed = f.token();
        let drafts = list_drafts(&f.data, &f.root, &f.id).unwrap();
        assert_eq!(drafts.entries.len(), 1);
        let entry = &drafts.entries[0];
        assert_eq!(entry.rel_path, case.destination);
        assert_eq!(entry.state, DraftState::Unverified);
        let preview = inspect_draft(&f.data, &f.root, &f.id, &entry.id).unwrap();
        assert_eq!(preview.content.as_deref(), Some(DRAFT));
        let records = read_recovery(&f.data, &f.root, &f.id, case.destination).unwrap();
        assert!(!records.records[0].verified && !records.warnings.is_empty());
        let token = &records.records[0].token;
        assert!(clear_recovery(&f.data, &f.root, &f.id, case.destination, token).is_err());

        for rel in [case.source, case.destination] {
            for mode in [
                SaveMode::Checked(version.clone()),
                SaveMode::Overwrite(version.clone()),
            ] {
                assert_eq!(
                    f.writer()
                        .save_content(rel, "禁止覆盖", mode)
                        .unwrap_err()
                        .code(),
                    "conflict"
                );
            }
            assert!(write_recovery(&f.data, &f.root, &f.id, rel, "禁止抢占", &version).is_err());
        }
        let receipt = f
            .writer()
            .apply(VaultMutation::SaveDraftAs {
                id: entry.id.clone(),
                title: "独立副本".into(),
            })
            .unwrap();
        assert_eq!(receipt.rel_path, "独立副本.md");
        assert_eq!(
            fs::read_to_string(f.root.join(&receipt.rel_path)).unwrap(),
            DRAFT
        );
        assert_eq!(f.token(), reviewed);
        f.settle(false);
        assert!(inspect_draft(&f.data, &f.root, &f.id, &entry.id).is_err());
        assert_eq!(
            fs::read_to_string(f.root.join(&receipt.rel_path)).unwrap(),
            DRAFT
        );
    }
}

#[test]
fn a_registration_outage_does_not_bypass_a_previously_published_plan() {
    let f = Fixture::new(DOCUMENT);
    let version = lore_core::read_text_file(&f.root.join(DOCUMENT.source))
        .unwrap()
        .version();
    f.run("after-move-1", false, false);
    let token = f.token();
    let config = f.data.join(crate::CONFIG_FILE);
    let unavailable = f.dir.join("offline.json");
    fs::rename(&config, &unavailable).unwrap();
    for id in [&f.id[..], "local-unknown"] {
        let error = VaultWriter::new(&f.data, &f.root, id, &[])
            .save_content(DOCUMENT.source, "覆盖", SaveMode::Checked(version.clone()))
            .unwrap_err();
        assert_eq!(error.code(), "conflict");
    }
    assert!(!config.exists());
    fs::rename(unavailable, config).unwrap();
    assert_eq!(f.token(), token);
    f.settle(false);
}

#[test]
fn a_replaced_book_marker_prevents_reconciling_partial_chapter_and_volume_moves() {
    for case in [CHAPTER, VOLUME] {
        let f = Fixture::new(case);
        f.run("after-move-1", false, false);
        let token = f.token();
        let plan = f.slot().join("plan.json");
        let bytes = fs::read(&plan).unwrap();
        let marker = f.root.join("旧书/.lore/book.json");
        let backup = f.dir.join("备份.json");
        fs::rename(&marker, &backup).unwrap();
        for content in [MARKER.replace("旧书", "其他书"), "{broken".into()] {
            fs::write(&marker, &content).unwrap();
            assert!(f.pending().token.is_none());
            assert!(f.resolve(&token).is_err());
            assert_eq!(fs::read(&plan).unwrap(), bytes);
            assert_eq!(fs::read(&marker).unwrap(), content.as_bytes());
            fs::remove_file(&marker).unwrap();
        }
        assert!(f.pending().token.is_none());
        assert!(f.resolve(&token).is_err());
        fs::rename(&backup, &marker).unwrap();
        f.settle(false);
    }
}

#[test]
fn nested_roots_cannot_bypass_an_interrupted_parent_rename() {
    let case = Case {
        source: "资料/甲.md",
        destination: "资料/乙.md",
        docs: &["资料/甲.md"],
        ..DOCUMENT
    };
    let f = Fixture::new(case);
    f.run("after-move-1", false, false);
    let token = f.token();
    let child = f.root.join("资料");
    let file = child.join("甲.md");
    let version = lore_core::read_text_file(&file).unwrap().version();
    let config = f.data.join(crate::CONFIG_FILE);
    let bytes = fs::read(&config).unwrap();
    let plan = f.slot().join("plan.json");
    let intent = fs::read(&plan).unwrap();
    let refuse = || {
        assert!(register_vault(&f.data, &child).is_err());
        for id in ["local-fallback", "vault-previous-child"] {
            let writer = VaultWriter::new(&f.data, &child, id, &[]);
            for mode in [
                SaveMode::Checked(version.clone()),
                SaveMode::Overwrite(version.clone()),
            ] {
                assert!(writer.save_content("甲.md", "绕过", mode).is_err());
            }
            assert!(
                writer
                    .apply(VaultMutation::CreateDocument {
                        parent_rel_path: None,
                        title: "乙".into()
                    })
                    .is_err()
            );
            assert!(write_recovery(&f.data, &child, id, "甲.md", "绕过", &version).is_err());
        }
        assert_eq!(lore_core::read_text_file(&file).unwrap().version(), version);
        assert_eq!(fs::read(&plan).unwrap(), intent);
        assert!(!f.root.join(case.destination).exists());
    };
    refuse();
    assert_eq!(fs::read(&config).unwrap(), bytes);
    // Earlier versions accepted both roots. The original plan must remain
    // recoverable, even while both registrations are still in the registry.
    let mut old: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    old["vaults"].as_array_mut().unwrap().push(
        serde_json::json!({"id":"vault-previous-child","path":child.canonicalize().unwrap()}),
    );
    let old_config = serde_json::to_vec(&old).unwrap();
    fs::write(&config, &old_config).unwrap();
    refuse();
    assert_eq!(f.token(), token);
    assert_eq!(fs::read(&config).unwrap(), old_config);
    // A valid ID with a mismatched root is not evidence of ownership either.
    old["vaults"][0]["path"] = serde_json::json!(f.dir.join("other"));
    fs::write(&config, serde_json::to_vec(&old).unwrap()).unwrap();
    assert!(
        VaultWriter::new(&f.data, &child, "vault-previous-child", &[])
            .save_content("甲.md", "绕过", SaveMode::Checked(version.clone()))
            .is_err()
    );
    assert_eq!(lore_core::read_text_file(&file).unwrap().version(), version);
    fs::write(&config, old_config).unwrap();
    f.resolve(&token).unwrap();
    fs::write(&config, bytes).unwrap();
    f.assert_terminal(false);
}

fn files_under(root: &Path) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
    fn walk(base: &Path, current: &Path, out: &mut std::collections::BTreeMap<PathBuf, Vec<u8>>) {
        let Ok(entries) = fs::read_dir(current) else {
            return;
        };
        for entry in entries {
            let entry = entry.unwrap();
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                walk(base, &path, out);
            } else if meta.is_file() {
                out.insert(
                    path.strip_prefix(base).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[test]
fn abandoning_an_unreconcilable_plan_archives_evidence_and_unblocks_paths() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let destination = f.root.join(DOCUMENT.destination);
    fs::write(&destination, "外部同步盘原件").unwrap();
    let plan_path = f.slot().join("plan.json");
    let plan_bytes = fs::read(&plan_path).unwrap();
    let root_before = files_under(&f.root);
    let drafts_before = files_under(&f.data.join("recovery"));
    let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
    assert!(pending.token.is_none());
    assert_eq!(pending.from.as_deref(), Some(DOCUMENT.source));
    assert_eq!(pending.to.as_deref(), Some(DOCUMENT.destination));
    let offer = pending.abandon.expect("attributed plan must offer abandon");
    assert!(!offer.token.is_empty());
    assert!(offer.message.contains("改名计划"));

    let rejected = abandon_rename(&f.data, &f.root, &f.id, "stale").unwrap_err();
    assert_eq!(rejected.code(), "conflict");
    assert_eq!(fs::read(&plan_path).unwrap(), plan_bytes);
    assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_some());

    let receipt = abandon_rename(&f.data, &f.root, &f.id, &offer.token).unwrap();
    assert_eq!(receipt.warning, None);
    assert_eq!(receipt.record.source, "plan.json");
    assert_eq!(receipt.record.from.as_deref(), Some(DOCUMENT.source));
    assert_eq!(receipt.record.to.as_deref(), Some(DOCUMENT.destination));
    assert_eq!(receipt.record.evidence_bytes, plan_bytes.len() as u64);
    assert_eq!(receipt.record.evidence_sha256, sha256_hex(&plan_bytes));
    assert_eq!(receipt.record.id.len(), 32);
    let evidence = f
        .data
        .join("rename-abandoned")
        .join(&f.id)
        .join(format!("{}.bin", receipt.record.id));
    let receipt_file = evidence.with_extension("json");
    assert_eq!(fs::read(&evidence).unwrap(), plan_bytes);
    let stored: serde_json::Value =
        serde_json::from_slice(&fs::read(&receipt_file).unwrap()).unwrap();
    assert_eq!(stored["id"], receipt.record.id.as_str());
    assert!(!plan_path.exists());
    assert!(!f.slot().exists());
    assert_eq!(files_under(&f.root), root_before);
    assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
    assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_none());

    let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
    assert!(catalog.warnings.is_empty());
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].id, receipt.record.id);
    assert_eq!(catalog.entries[0].evidence_sha256, sha256_hex(&plan_bytes));
    assert!(abandon_rename(&f.data, &f.root, &f.id, &offer.token).is_err());

    // Replaced source/destination names now behave as ordinary files.
    assert_eq!(fs::read(&destination).unwrap(), "外部同步盘原件".as_bytes());
    let completed = f
        .writer()
        .apply(VaultMutation::CreateDocument {
            parent_rel_path: None,
            title: "放弃后新建".into(),
        })
        .unwrap();
    assert_eq!(completed.rel_path, "放弃后新建.md");
    assert_eq!(files_under(&f.root).len(), root_before.len() + 1);
    assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
}

#[test]
fn owned_damaged_preparations_can_be_archived_byte_for_byte() {
    for (name, bytes) in [
        ("preparing.json", Vec::new()),
        (
            "preparing.json",
            b"{\"format\":\"lore.local.rename\",\"version\":1,\"sha256\"".to_vec(),
        ),
        (
            "plan.json",
            b"{\"format\":\"lore.local.rename\",\"version\":99}".to_vec(),
        ),
        (
            "retiring.json",
            b"{\"format\":\"lore.local.rename\",\"version\":1,\"sha256\":\"abc\"}".to_vec(),
        ),
    ] {
        let f = Fixture::new(DOCUMENT);
        let path = f.slot().join(name);
        fs::create_dir_all(f.slot()).unwrap();
        fs::write(&path, &bytes).unwrap();
        let root_before = files_under(&f.root);
        let drafts_before = files_under(&f.data.join("recovery"));
        let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
        assert!(pending.token.is_none() && pending.from.is_none());
        let offer = pending
            .abandon
            .expect("owned damaged artifact must offer abandon");
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "仍被隔离".into(),
                })
                .is_err()
        );
        let receipt = abandon_rename(&f.data, &f.root, &f.id, &offer.token).unwrap();
        assert_eq!(receipt.record.source, name);
        assert_eq!(receipt.record.evidence_bytes, bytes.len() as u64);
        assert_eq!(receipt.record.evidence_sha256, sha256_hex(&bytes));
        assert_eq!(receipt.record.from, None);
        assert_eq!(receipt.record.to, None);
        let evidence = f
            .data
            .join("rename-abandoned")
            .join(&f.id)
            .join(format!("{}.bin", receipt.record.id));
        assert_eq!(fs::read(&evidence).unwrap(), bytes);
        assert!(!path.exists());
        assert!(!f.slot().exists());
        assert_eq!(files_under(&f.root), root_before);
        assert_eq!(files_under(&f.data.join("recovery")), drafts_before);
        assert!(pending_rename(&f.data, &f.root, &f.id).unwrap().is_none());
        let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
        assert!(catalog.warnings.is_empty());
        assert_eq!(catalog.entries.len(), 1);
        assert_eq!(catalog.entries[0].source, name);
        assert_eq!(catalog.entries[0].evidence_sha256, sha256_hex(&bytes));
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "恢复后新建".into(),
                })
                .is_ok()
        );
    }
}

#[test]
fn foreign_unknown_and_ambiguous_slot_content_is_preserved_without_abandon() {
    for kind in [
        "foreign-root",
        "foreign-vault",
        "unknown-name",
        "multiple",
        "directory",
    ] {
        let f = Fixture::new(DOCUMENT);
        let slot = f.slot();
        fs::create_dir_all(&slot).unwrap();
        let mut preserved = Vec::new();
        let foreign_root = f.dir.join("另一书库");
        let plan = match kind {
            "foreign-root" => serde_json::json!({
                "format": "lore.local.rename", "version": 1, "sha256": "x",
                "plan": { "root": foreign_root, "vault_id": f.id }
            }),
            "foreign-vault" => serde_json::json!({
                "format": "lore.local.rename", "version": 1, "sha256": "x",
                "plan": { "root": f.root, "vault_id": "vault-other" }
            }),
            _ => serde_json::json!({"format": "lore.local.rename", "version": 99}),
        };
        let bytes = serde_json::to_vec(&plan).unwrap();
        match kind {
            "unknown-name" => {
                let path = slot.join("unknown.json");
                fs::write(&path, &bytes).unwrap();
                preserved.push((path, bytes));
            }
            "multiple" => {
                let first = slot.join("plan.json");
                let second = slot.join("preparing.json");
                fs::write(&first, &bytes).unwrap();
                fs::write(&second, b"{}").unwrap();
                preserved.push((first, bytes));
                preserved.push((second, b"{}".to_vec()));
            }
            "directory" => {
                let path = slot.join("plan.json");
                fs::create_dir(&path).unwrap();
            }
            _ => {
                let path = slot.join("plan.json");
                fs::write(&path, &bytes).unwrap();
                preserved.push((path, bytes));
            }
        }
        let pending = pending_rename(&f.data, &f.root, &f.id).unwrap().unwrap();
        assert!(pending.token.is_none(), "{kind}");
        assert!(pending.abandon.is_none(), "{kind}");
        let error = abandon_rename(&f.data, &f.root, &f.id, "stale").unwrap_err();
        assert_eq!(error.code(), "conflict", "{kind}");
        for (path, bytes) in preserved {
            assert_eq!(fs::read(&path).unwrap(), bytes, "{kind}");
        }
        let catalog = list_rename_abandons(&f.data, &f.root, &f.id).unwrap();
        assert!(
            catalog.entries.is_empty() && catalog.warnings.is_empty(),
            "{kind}"
        );
        assert!(!f.data.join("rename-abandoned").exists(), "{kind}");
        assert!(
            f.writer()
                .apply(VaultMutation::CreateDocument {
                    parent_rel_path: None,
                    title: "仍被隔离".into(),
                })
                .is_err()
        );
    }
}

#[test]
fn valid_reconcilable_plan_refuses_abandon_and_evidence_tamper_is_warned() {
    let f = Fixture::new(DOCUMENT);
    f.run("after-move-1", false, false);
    let pending = f.pending();
    assert!(pending.abandon.is_none());
    let token = pending.token.unwrap();
    let plan_path = f.slot().join("plan.json");
    let plan = fs::read(&plan_path).unwrap();
    let error = abandon_rename(&f.data, &f.root, &f.id, &token).unwrap_err();
    assert_eq!(error.code(), "conflict");
    assert!(error.to_string().contains("核对"));
    assert_eq!(fs::read(&plan_path).unwrap(), plan);
    assert_eq!(f.token(), token);
    f.settle(false);

    // A damaged owned preparation can be archived, but a changed evidence copy
    // is warned about instead of being listed or removed.
    let g = Fixture::new(DOCUMENT);
    fs::create_dir_all(g.slot()).unwrap();
    let bytes = b"torn preparation";
    fs::write(g.slot().join("preparing.json"), bytes).unwrap();
    let offer = pending_rename(&g.data, &g.root, &g.id)
        .unwrap()
        .unwrap()
        .abandon
        .unwrap();
    let receipt = abandon_rename(&g.data, &g.root, &g.id, &offer.token).unwrap();
    let root = g.data.join("rename-abandoned").join(&g.id);
    let evidence = root.join(format!("{}.bin", receipt.record.id));
    fs::write(&evidence, b"changed").unwrap();
    fs::write(root.join("extra.unknown"), b"keep").unwrap();
    let catalog = list_rename_abandons(&g.data, &g.root, &g.id).unwrap();
    assert!(catalog.entries.is_empty());
    assert!(
        catalog
            .warnings
            .iter()
            .any(|warning| warning.contains("变化"))
    );
    assert!(
        catalog
            .warnings
            .iter()
            .any(|warning| warning.contains("extra.unknown"))
    );
    assert_eq!(fs::read(&evidence).unwrap(), b"changed");
    assert_eq!(fs::read(root.join("extra.unknown")).unwrap(), b"keep");
}
