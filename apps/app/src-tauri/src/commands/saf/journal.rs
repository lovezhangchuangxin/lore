//! Never touch a provider stream until both sides of the write are in private storage.
pub(super) mod center;
pub(super) mod portable;
pub(super) mod rename;

use super::CommandError;
use lore_core::{SaveResult, md_stem, text::sha256_hex};
use lore_vault::{
    FileKind, RecoveryInfo, RecoveryLog, VaultRegistration, register_tree_uri, validate_rel,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) fn validate(rel: &str) -> Result<(), CommandError> {
    let parts = validate_rel(rel)?;
    if md_stem(parts.last().expect("validated")).is_none() {
        return Err(CommandError::new("invalid-path", "仅支持 Markdown 文档"));
    }
    Ok(())
}

fn io(err: impl std::fmt::Display) -> CommandError {
    CommandError::new("io", format!("本机恢复记录操作失败：{err}"))
}
fn now() -> std::time::Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

// Stream the decimal byte array directly into a private temporary file. A large
// original can otherwise require several simultaneous copies of its JSON encoding.
fn publish_private(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut BufWriter<fs::File>) -> Result<(), CommandError>,
    verify: impl FnOnce(&Path) -> Result<(), CommandError>,
) -> Result<(), CommandError> {
    let dir = path.parent().ok_or_else(|| io("无效的记录位置"))?;
    if !center::regular_dir(dir) {
        return Err(io("恢复目录不可用"));
    }
    let tmp = dir.join(format!(
        ".saf-{}-{}.tmp",
        std::process::id(),
        now().as_nanos()
    ));
    let mut writer = BufWriter::with_capacity(65536, fs::File::create_new(&tmp).map_err(io)?);
    let publish = || {
        write(&mut writer)?;
        writer.flush().map_err(io)?;
        writer.get_ref().sync_all().map_err(io)?;
        drop(writer);
        verify(&tmp)?;
        if replace {
            fs::rename(&tmp, path).map_err(io)?;
        } else {
            #[cfg(any(target_os = "android", target_os = "linux", target_os = "macos"))]
            {
                use rustix::fs::{CWD, RenameFlags, renameat_with};
                renameat_with(CWD, &tmp, CWD, path, RenameFlags::NOREPLACE).map_err(io)?;
            }
            #[cfg(not(any(target_os = "android", target_os = "linux", target_os = "macos")))]
            fs::hard_link(&tmp, path).map_err(io)?;
        }
        #[cfg(unix)]
        fs::File::open(dir)
            .and_then(|file| file.sync_all())
            .map_err(io)?;
        Ok(())
    };
    let result = publish();
    let _ = fs::remove_file(tmp);
    result
}

fn publish_copy(path: &Path, raw: &[u8]) -> Result<(), CommandError> {
    publish_bytes(path, raw, false)
}

fn publish_bytes(path: &Path, raw: &[u8], replace: bool) -> Result<(), CommandError> {
    publish_private(
        path,
        replace,
        |writer| writer.write_all(raw).map_err(io),
        |tmp| {
            if center::read_raw(tmp)? != raw {
                return Err(io("本机副本回读不一致"));
            }
            Ok(())
        },
    )
}

#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    tree: String,
    log: RecoveryLog,
    // Preserve the original bytes, including a BOM or non-UTF-8 encoding.
    before: Option<Vec<u8>>,
    // A different draft may already exist when a save starts. A subsequent draft
    // must win on restart, even if the wall clock moved backwards during the write.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prior_draft: Option<RecoveryLog>,
}

impl Record {
    fn valid_for(&self, name: &str) -> bool {
        self.log.version == 1
            && if name == "draft.json" {
                self.before.is_none() && self.prior_draft.is_none()
            } else {
                self.before.is_some()
                    && self.prior_draft.as_ref().is_none_or(|p| {
                        p.version == 1 && p.kind == self.log.kind && p.rel_path == self.log.rel_path
                    })
            }
    }
}

pub(super) struct Journal {
    dir: PathBuf,
    tree: String,
    rel: String,
    kind: FileKind,
    registration: VaultRegistration,
}

impl Journal {
    pub(super) fn new(
        data: &Path,
        uri: &str,
        rel: &str,
        kind: FileKind,
    ) -> Result<Self, CommandError> {
        validate(rel)?;
        let registration = register_tree_uri(data, uri)?;
        // Keep drafts reachable on regrant even if the config registry is rebuilt.
        let dir = data
            .join("saf")
            .join(sha256_hex(uri.as_bytes()))
            .join(sha256_hex(rel.as_bytes()));
        Ok(Self {
            dir,
            tree: uri.into(),
            rel: rel.into(),
            kind,
            registration,
        })
    }

    fn persist(
        &self,
        name: &str,
        text: &str,
        before: Option<Vec<u8>>,
        prior_draft: Option<RecoveryLog>,
    ) -> Result<RecoveryLog, CommandError> {
        fs::create_dir_all(&self.dir).map_err(io)?;
        let log = RecoveryLog {
            version: 1,
            rel_path: self.rel.clone(),
            kind: self.kind.as_str().into(),
            content: text.into(),
            saved_at_ms: now().as_millis() as i64,
            device_id: self.registration.device_id.clone(),
            device_name: self.registration.device_name.clone(),
        };
        let record = Record {
            tree: self.tree.clone(),
            log,
            before,
            prior_draft,
        };
        publish_private(
            &self.dir.join(name),
            true,
            |writer| serde_json::to_writer(writer, &record).map_err(io),
            |_| Ok(()),
        )?;
        Ok(record.log)
    }

    fn decode(&self, name: &str, raw: &[u8]) -> Result<Record, CommandError> {
        let record: Record = serde_json::from_slice(raw).map_err(io)?;
        if record.tree != self.tree
            || record.log.rel_path != self.rel
            || !record.valid_for(name)
            || record.log.kind != self.kind.as_str()
        {
            return Err(io("版本或路径不匹配，已保留原件"));
        }
        Ok(record)
    }

    fn load(&self, name: &str) -> Result<Option<Record>, CommandError> {
        match fs::read(self.dir.join(name)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            result => self.decode(name, &result.map_err(io)?).map(Some),
        }
    }

    pub(super) fn read(&self) -> Result<Option<RecoveryInfo>, CommandError> {
        let draft = self.load("draft.json")?.map(|r| r.log);
        let pending = self.load("pending.json")?;
        let current = match (draft, pending) {
            (Some(draft), Some(record))
                if record.prior_draft.as_ref().is_some_and(|prior| {
                    prior.saved_at_ms == draft.saved_at_ms && prior.content == draft.content
                }) =>
            {
                Some(record.log)
            }
            (Some(draft), _) => Some(draft),
            (None, pending) => pending.map(|r| r.log),
        };
        Ok(current.map(|log| RecoveryInfo {
            from_other_device: log.device_id != self.registration.device_id,
            log,
            stale: false,
        }))
    }

    pub(super) fn ensure_no_draft(&self) -> Result<(), CommandError> {
        for name in ["draft.json", "pending.json"] {
            if self.dir.join(name).try_exists().map_err(io)? {
                return Err(io("此路径有未处理的恢复记录，请先核对"));
            }
        }
        Ok(())
    }

    pub(super) fn write(&self, content: &str) -> Result<RecoveryLog, CommandError> {
        // RecoveryLog prioritizes the new edit after a failed read. Keep the unreadable
        // bytes too. This rename is entirely within app-private storage, never SAF.
        let path = self.dir.join("draft.json");
        match fs::read(&path) {
            Ok(raw) if self.decode("draft.json", &raw).is_err() => {
                let damaged = self.dir.join(format!("damaged-{}.json", sha256_hex(&raw)));
                if damaged.try_exists().map_err(io)? {
                    if fs::read(&damaged).map_err(io)? != raw {
                        return Err(io("异常草稿备份冲突，已停止替换"));
                    }
                } else {
                    fs::rename(path, damaged).map_err(io)?;
                }
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(e)),
            _ => {}
        }
        self.persist("draft.json", content, None, None)
    }

    // A retry, explicit discard, or reload must not destroy the only copy of the pre-truncate bytes.
    fn archive_pending(&self) -> Result<bool, CommandError> {
        let pending = self.dir.join("pending.json");
        if !pending.try_exists().map_err(io)? {
            return Ok(false);
        }
        // Android can deny hard links even between files inside our own data directory.
        let raw = center::read_raw(&pending)?;
        self.decode("pending.json", &raw)?;
        let path = self
            .dir
            .join(format!("interrupted-{}.json", sha256_hex(&raw)));
        if !path.try_exists().map_err(io)? {
            publish_copy(&path, &raw)?;
        }
        if center::read_raw(&path)? != raw {
            return Err(io("中断归档冲突，已保留未完成记录"));
        }
        Ok(true)
    }

    pub(super) fn clear(&self) -> Result<bool, CommandError> {
        self.load("draft.json")?;
        let archived = self.archive_pending()?;
        if archived {
            fs::remove_file(self.dir.join("pending.json")).map_err(io)?;
        }
        match fs::remove_file(self.dir.join("draft.json")) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(archived),
            result => result.map(|_| true).map_err(io),
        }
    }

    pub(super) fn save(
        &self,
        content: &str,
        expected_mtime: Option<i64>,
        expected_hash: Option<&str>,
        read: impl Fn() -> Result<Vec<u8>, CommandError>,
        replace: impl FnOnce(&str, &str) -> Result<(), CommandError>,
    ) -> Result<SaveResult, CommandError> {
        let prior_draft = self
            .load("draft.json")?
            .map(|r| r.log)
            .filter(|log| log.content != content);
        let before = read()?;
        let hash = sha256_hex(&before);
        if expected_mtime.is_some() && expected_hash != Some(&hash) {
            return Err(CommandError::new("conflict", "保存前原文已变化"));
        }
        let text = content.replace("\r\n", "\n").replace('\r', "\n");
        self.archive_pending()?;
        self.persist("pending.json", &text, Some(before), prior_draft)?;
        let uncertain = || {
            CommandError::new(
                "write-uncertain",
                "文件可能只写入了一部分。已保留原文和草稿，请核对后再覆盖。",
            )
        };
        replace(&hash, &text).map_err(|err| {
            if err.code == "conflict" {
                err
            } else {
                uncertain()
            }
        })?;
        let after = read().map_err(|_| uncertain())?;
        if after != text.as_bytes() {
            return Err(uncertain());
        }
        fs::remove_file(self.dir.join("pending.json")).map_err(io)?;
        Ok(SaveResult {
            mtime_ms: 0,
            hash: sha256_hex(&after),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const TREE: &str = "content://documents/tree/opaque%2Fid";
    const REL: &str = "书/正文/一.md";
    pub(super) fn fixture() -> (PathBuf, Journal) {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let data = std::env::temp_dir().join(format!(
            "lore-saf-{}-{}-{}",
            std::process::id(),
            now().as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&data).unwrap();
        let journal = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
        (data, journal)
    }

    #[test]
    fn validates_paths_and_keeps_uri_keys_opaque() {
        let (data, journal) = fixture();
        for invalid in [
            ".lore/book.json",
            "../a.md",
            "/a.md",
            "a\\b.md",
            "a.txt",
            "a//b.md",
        ] {
            assert!(validate(invalid).is_err());
        }
        journal.ensure_no_draft().unwrap();
        journal.write("草稿").unwrap();
        assert!(journal.ensure_no_draft().is_err());
        let same = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
        assert_eq!(same.registration.vault_id, journal.registration.vault_id);
        assert_eq!(same.read().unwrap().unwrap().log.content, "草稿");
        let other = Journal::new(
            &data,
            "content://documents/tree/opaque/id",
            REL,
            FileKind::Chapter,
        )
        .unwrap();
        assert_ne!(same.registration.vault_id, other.registration.vault_id);
        assert!(other.read().unwrap().is_none());
        fs::write(journal.dir.join("draft.json"), "broken").unwrap();
        assert!(journal.read().is_err());
        assert!(journal.dir.join("draft.json").exists());
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn requires_raw_hash_even_with_same_text_and_mtime() {
        let (data, journal) = fixture();
        let old = sha256_hex(b"a\n");
        for expected in [None, Some(old.as_str())] {
            let err = journal
                .save(
                    "new",
                    Some(0),
                    expected,
                    || Ok(b"a\r\n".to_vec()),
                    |_, _| panic!("must not open output"),
                )
                .unwrap_err();
            assert_eq!(err.code, "conflict");
        }
        assert!(!journal.dir.exists());
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn failed_private_writes_and_failed_verification_do_not_publish_a_prefix() {
        let (data, journal) = fixture();
        journal.write("完整草稿").unwrap();
        let path = journal.dir.join("draft.json");
        let before = fs::read(&path).unwrap();
        let failed = publish_private(
            &path,
            true,
            |out| {
                out.write_all(b"partial").map_err(io)?;
                out.flush().map_err(io)?;
                Err(io("模拟写到一半空间不足"))
            },
            |_| panic!("incomplete write"),
        );
        assert!(failed.is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let copy = journal.dir.join("pending.json");
        assert!(
            publish_private(
                &copy,
                false,
                |out| out.write_all(b"invalid").map_err(io),
                |_| Err(io("回读不符"))
            )
            .is_err()
        );
        assert!(!copy.exists());
        assert_eq!(fs::read_dir(journal.dir).unwrap().count(), 1);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn cannot_write_without_private_checkpoint() {
        let (data, journal) = fixture();
        fs::write(data.join("saf"), "obstruction").unwrap();
        assert!(
            journal
                .save("new", None, None, || Ok(vec![]), |_, _| panic!("no backup"))
                .is_err()
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn short_write_then_restart_and_explicit_repair_preserve_both_versions() {
        let (data, journal) = fixture();
        let before = b"\xff\xfeA\0".to_vec();
        let disk = RefCell::new(before.clone());
        let read = || Ok(disk.borrow().clone());
        let err = journal
            .save(
                "完整\n",
                Some(0),
                Some(&sha256_hex(&before)),
                read,
                |_, _| {
                    assert!(journal.dir.join("pending.json").is_file());
                    disk.borrow_mut().clear();
                    Ok(())
                },
            )
            .unwrap_err();
        assert_eq!(err.code, "write-uncertain");
        let restarted = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
        let draft = restarted.read().unwrap().unwrap().log;
        assert_eq!(draft.content, "完整\n");
        let result = restarted
            .save(&draft.content, None, None, read, |hash, text| {
                assert_eq!(hash, sha256_hex(b""));
                disk.replace(text.as_bytes().to_vec());
                Ok(())
            })
            .unwrap();
        assert_eq!(result.hash, sha256_hex("完整\n".as_bytes()));
        assert!(restarted.read().unwrap().is_none());
        let archived = fs::read_dir(&journal.dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let record: Record = serde_json::from_slice(&fs::read(archived).unwrap()).unwrap();
        assert_eq!(record.before, Some(before));
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn readback_failure_keeps_all_versions_and_edits_during_io_win_without_clock_order() {
        let (data, journal) = fixture();
        journal.write("保存前的草稿").unwrap();
        let path = journal.dir.join("draft.json");
        let mut prior: Record = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        prior.log.saved_at_ms = i64::MAX;
        fs::write(&path, serde_json::to_vec(&prior).unwrap()).unwrap();
        let written = std::cell::Cell::new(false);
        let result = journal.save(
            "本次保存",
            None,
            None,
            || {
                if written.get() {
                    Err(io("read back failed"))
                } else {
                    Ok(b"old".to_vec())
                }
            },
            |_, _| {
                assert_eq!(journal.read()?.unwrap().log.content, "本次保存");
                journal.write("保存中的新编辑")?;
                written.set(true);
                Ok(())
            },
        );
        assert_eq!(result.unwrap_err().code, "write-uncertain");
        let restarted = Journal::new(&data, TREE, REL, FileKind::Chapter).unwrap();
        assert_eq!(
            restarted.read().unwrap().unwrap().log.content,
            "保存中的新编辑"
        );
        let pending = restarted.load("pending.json").unwrap().unwrap();
        assert_eq!(pending.before.unwrap(), b"old");
        assert_eq!(pending.log.content, "本次保存");
        assert_eq!(pending.prior_draft.unwrap().content, "保存前的草稿");
        restarted.clear().unwrap();
        assert_eq!(fs::read_dir(&journal.dir).unwrap().count(), 1);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn provider_failure_preserves_checkpoint_even_without_debounced_draft() {
        let (data, journal) = fixture();
        let result = journal.save(
            "draft",
            None,
            None,
            || Ok(vec![1]),
            |_, _| Err(io("permission lost")),
        );
        assert_eq!(result.unwrap_err().code, "write-uncertain");
        assert_eq!(journal.read().unwrap().unwrap().log.content, "draft");
        assert!(journal.clear().unwrap());
        assert!(journal.read().unwrap().is_none());
        fs::remove_dir_all(data).unwrap();
    }
}
