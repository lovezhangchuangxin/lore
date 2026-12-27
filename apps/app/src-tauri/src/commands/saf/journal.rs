//! Never touch a provider stream until both sides of the write are in private storage.
pub(super) mod center;
pub(super) mod checkpoint;
pub(super) mod portable;
mod publication;
use publication::publish_private;
pub(super) mod rename;

use super::CommandError;
use lore_core::{SaveResult, md_stem, text::sha256_hex};
use lore_vault::{
    FileKind, RecoveryLog, SaveReceipt, VaultRegistration, registered_tree_uri, validate_rel,
};
pub(super) mod record;
use record::Record;
use std::{
    fs,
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

// Wall-clock time is display metadata. Even equal edits in the same millisecond
// need distinct receipts, including after a slot was cleared and recreated.
fn nonce() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    sha256_hex(
        format!(
            "{}-{}-{}",
            std::process::id(),
            now().as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        )
        .as_bytes(),
    )
}

fn sync_dir(dir: &Path) -> Result<(), CommandError> {
    #[cfg(unix)]
    fs::File::open(dir)
        .and_then(|file| file.sync_all())
        .map_err(io)?;
    Ok(())
}
fn exists(path: &Path) -> Result<bool, CommandError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io(e)),
    }
}
// Never follow a replaced parent into another document or the config directory.
fn directory(dir: &Path, create: bool) -> Result<(), CommandError> {
    if !exists(dir)? {
        if !create {
            return Ok(());
        }
        match fs::create_dir(dir) {
            Ok(()) => sync_dir(dir.parent().ok_or_else(|| io("无效目录"))?)?,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(io(e)),
        }
    }
    if !center::regular_dir(dir) {
        return Err(io("恢复目录不可用"));
    }
    Ok(())
}

pub(super) struct Journal {
    dir: PathBuf,
    tree: String,
    rel: String,
    kind: FileKind,
    registration: VaultRegistration,
    identity: String,
    baseline: String,
}

impl Journal {
    pub(super) fn bind(
        data: &Path,
        uri: &str,
        rel: &str,
        kind: FileKind,
        vault_id: &str,
        identity: &str,
        baseline: &SaveResult,
    ) -> Result<Self, CommandError> {
        validate(rel)?;
        let registration = registered_tree_uri(data, uri)?;
        if registration.vault_id != vault_id
            || !center::hash_key(identity)
            || !center::hash_key(&baseline.hash)
            || baseline.mtime_ms != 0
            || baseline.file_key.is_some()
        {
            return Err(CommandError::new(
                "conflict",
                "书库、文件身份或原文版本无效，请重新打开。",
            ));
        }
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
            identity: identity.into(),
            baseline: baseline.hash.clone(),
        })
    }

    fn check_dir(&self, create: bool) -> Result<(), CommandError> {
        for dir in self
            .dir
            .ancestors()
            .take(3)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            directory(dir, create)?;
        }
        for legacy in ["draft.json", "pending.json"] {
            if exists(&self.dir.join(legacy))? {
                return Err(io(
                    "此路径有不支持的旧恢复记录，已停止修改。请到本机恢复中心另存原件。",
                ));
            }
        }
        Ok(())
    }
    fn load(&self, name: &str) -> Result<Option<Record>, CommandError> {
        self.check_dir(false)?;
        let path = self.dir.join(name);
        if !exists(&path)? {
            return Ok(None);
        }
        let r = Record::open(&path)?;
        r.check_location(
            &sha256_hex(self.tree.as_bytes()),
            &sha256_hex(self.rel.as_bytes()),
            name,
        )?;
        Ok(Some(r))
    }
    fn remove(&self, record: &Record) -> Result<(), CommandError> {
        record.verify()?;
        fs::remove_file(&record.path).map_err(io)?;
        sync_dir(&self.dir)
    }
    // Capture the original inode before waiting for other saves, scans or any
    // provider call. New edits are allowed to replace the active draft meanwhile.
    pub(super) fn prepare_save(&self) -> Result<PreparedSave<'_>, CommandError> {
        let mut prior = self.load("draft.lore")?.filter(|draft| self.matches(draft));
        if let Some(draft) = &mut prior {
            draft.freeze()?;
        }
        Ok(PreparedSave {
            journal: self,
            prior,
            pending: self.load("pending.lore")?.map(|r| r.digest),
        })
    }
}

pub(super) struct PreparedSave<'a> {
    journal: &'a Journal,
    prior: Option<Record>,
    pending: Option<String>,
}

impl PreparedSave<'_> {
    pub(super) fn commit(
        self,
        content: &str,
        overwrite: bool,
        expected_hash: Option<&str>,
        read: impl Fn() -> Result<Vec<u8>, CommandError>,
        replace: impl FnOnce(&str, &str) -> Result<(), CommandError>,
    ) -> Result<SaveReceipt, CommandError> {
        if content.len() > record::SEGMENT {
            return Err(io("超过 16 MiB，已停止保存"));
        }
        let Self {
            journal,
            prior,
            pending: queued,
        } = self;
        let before = read()?;
        let hash = sha256_hex(&before);
        if !overwrite && expected_hash != Some(&hash) || overwrite && expected_hash.is_some() {
            return Err(CommandError::new("conflict", "保存前原文已变化"));
        }
        let normalized;
        let text = if content.contains('\r') {
            normalized = content.replace("\r\n", "\n").replace('\r', "\n");
            &normalized
        } else {
            content
        };
        let saved = sha256_hex(text.as_bytes());
        journal.check_dir(true)?;
        let previous = journal.load("pending.lore")?;
        if let Some(record) = &previous {
            if queued.as_ref() != Some(&record.digest) {
                return Err(checkpoint::conflict());
            }
            // Preserve all segments, even on explicit repair of a short write.
            record.archive()?;
        }
        let pending = Record::create(
            journal,
            "pending.lore",
            text,
            Some(&before),
            prior.as_ref().filter(|d| d.content_hash() != saved),
            previous.as_ref().map(|r| r.digest.as_str()),
        )?;
        drop(before);
        let uncertain = |message: &str| {
            CommandError::new(
                "write-uncertain",
                format!("文件可能只写入了一部分。已保留原文和草稿，请核对后再覆盖。{message}"),
            )
        };
        match replace(&hash, text) {
            Ok(()) => {}
            Err(error) if error.code == "write-not-started" => {
                // The provider confirmed no output stream was opened. Remove
                // only this attempt's pending record so an ordinary retry is
                // not blocked by an apparent unresolved write; prior drafts
                // and earlier pending archives remain intact.
                return Err(match journal.remove(&pending) {
                    Ok(()) => error,
                    Err(cleanup) => CommandError::new(
                        "write-not-started",
                        format!(
                            "{} 本次未写入提供方；本机检查点暂未清理，请核对：{}",
                            error.message, cleanup.message
                        ),
                    ),
                });
            }
            Err(error) if error.code == "conflict" => return Err(error),
            Err(error) => return Err(uncertain(&error.message)),
        }
        if read().map_err(|e| uncertain(&e.message))? != text.as_bytes() {
            return Err(uncertain("回读字节不同。"));
        }
        // Verified read-back is the commit point. Cleanup is separately
        // reportable and must never prompt a second provider write.
        let warning = journal.remove(&pending).err().map(|e| {
            format!(
                "正文已回读确认，本机检查点清理未确认。请到恢复中心核对。{}",
                e.message
            )
        });
        Ok(SaveReceipt {
            version: SaveResult {
                file_key: None,
                mtime_ms: 0,
                hash: saved,
            },
            warning,
        })
    }
}
#[cfg(test)]
mod tests;
#[cfg(saf_spike)]
impl Journal {
    pub(super) fn kind(&self) -> FileKind {
        self.kind
    }
}
