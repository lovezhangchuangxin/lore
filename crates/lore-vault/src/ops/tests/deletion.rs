//! Interrupt the real deletion path in a dedicated test process. The parent
//! observes a fresh scan and never receives the child's in-memory receipt.
use std::fs;
use std::path::Path;
use std::process::Command;

use crate::test_support::temp_vault;
use crate::{VaultMutation, VaultWriter, WriteOutcome, register_vault, scan_vault};

const CHILD: &str = "LORE_TEST_DELETE_ROOT";
const FAULT: &str = "LORE_TEST_DELETE_FAULT";
const SOURCE: &str = "资料";
const BODY: &str = "稿.md";

pub(in crate::ops) fn boundary(trash: &Path, point: &str) {
    let Some(base) = std::env::var_os(CHILD) else {
        return;
    };
    assert_eq!(
        trash.parent(),
        Some(
            Path::new(&base)
                .join("vault")
                .canonicalize()
                .unwrap()
                .as_path()
        )
    );
    let fault = std::env::var(FAULT).unwrap();
    match (fault.as_str(), point) {
        ("stop-claimed", "claimed") | ("stop-verified", "verified") => std::process::exit(78),
        ("edit-claimed", "claimed") | ("edit-verified", "verified") => {
            let path = trash.join(BODY);
            let stamp = fs::metadata(&path).unwrap().modified().unwrap();
            fs::write(&path, "新稿").unwrap();
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(stamp)
                .unwrap();
        }
        ("touch-verified", "verified") => {
            fs::File::options()
                .write(true)
                .open(trash.join(BODY))
                .unwrap()
                .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(120))
                .unwrap();
        }
        ("append-verified", "verified") => fs::write(trash.join("新增.md"), "新稿").unwrap(),
        _ => (),
    }
}

fn child(base: &Path) {
    assert_eq!(base.parent(), Some(std::env::temp_dir().as_path()));
    assert!(
        base.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("lore-vault-test-deletion-")
    );
    let data = base.join("data");
    let root = base.join("vault");
    let id = register_vault(&data, &root).unwrap().vault_id;
    let writer = VaultWriter::new(&data, &root, &id, &[]);
    let expected = writer.review(SOURCE, &[]).unwrap();
    let result = WriteOutcome::from(writer.apply(VaultMutation::Delete {
        rel_path: SOURCE.into(),
        expected,
    }));
    let message = match (std::env::var(FAULT).unwrap().as_str(), result) {
        ("edit-claimed", WriteOutcome::Unconfirmed { message }) => message,
        (
            "edit-verified" | "append-verified" | "touch-verified",
            WriteOutcome::Committed { value },
        ) => value.warning.unwrap(),
        unexpected => panic!("{unexpected:?}"),
    };
    assert!(message.contains(".lore-trash-"), "{message}");
}

#[test]
fn review_after_exit_or_external_changes() {
    if let Some(base) = std::env::var_os(CHILD) {
        return child(Path::new(&base));
    }
    for fault in [
        "stop-claimed",
        "stop-verified",
        "edit-claimed",
        "edit-verified",
        "append-verified",
        "touch-verified",
    ] {
        let base = temp_vault("deletion");
        let root = base.join("vault");
        let data = base.join("data");
        fs::create_dir_all(root.join(SOURCE)).unwrap();
        fs::write(root.join(SOURCE).join(BODY), "旧稿").unwrap();
        let id = register_vault(&data, &root).unwrap().vault_id;
        let expected = VaultWriter::new(&data, &root, &id, &[])
            .review(SOURCE, &[])
            .unwrap();
        let result = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "ops::tests::deletion::review_after_exit_or_external_changes",
                "--nocapture",
            ])
            .env(CHILD, &base)
            .env(FAULT, fault)
            .output()
            .unwrap();
        let stopped = fault.starts_with("stop");
        assert_eq!(
            result.status.code(),
            Some(if stopped { 78 } else { 0 }),
            "{fault} {} {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        assert!(!root.join(SOURCE).exists());
        let scan = scan_vault(&root).unwrap();
        assert_eq!(scan.notices.len(), 1);
        let notice = &scan.notices[0];
        assert_eq!(notice.code, "delete-remnant");
        let path = root
            .join(&notice.rel_path)
            .join(if fault == "append-verified" {
                "新增.md"
            } else {
                BODY
            });
        let preserved = if stopped || fault == "touch-verified" {
            "旧稿"
        } else {
            "新稿"
        };
        assert_eq!(fs::read_to_string(&path).unwrap(), preserved);
        // A retry with the old confirmation cannot consume a new occupant.
        assert_eq!(register_vault(&data, &root).unwrap().vault_id, id);
        let writer = VaultWriter::new(&data, &root, &id, &[]);
        writer
            .apply(VaultMutation::CreateDirectory {
                parent_rel_path: None,
                name: SOURCE.into(),
            })
            .unwrap();
        fs::write(root.join(SOURCE).join(BODY), "替换").unwrap();
        let retry = writer.apply(VaultMutation::Delete {
            rel_path: SOURCE.into(),
            expected,
        });
        assert_eq!(retry.unwrap_err().code(), "conflict");
        assert_eq!(
            fs::read_to_string(root.join(SOURCE).join(BODY)).unwrap(),
            "替换"
        );
        assert_eq!(
            scan_vault(&root).unwrap().notices[0].rel_path,
            notice.rel_path
        );
        assert_eq!(fs::read_to_string(path).unwrap(), preserved);
        fs::remove_dir_all(base).unwrap();
    }
}
