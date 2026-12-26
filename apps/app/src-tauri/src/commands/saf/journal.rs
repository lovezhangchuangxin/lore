//! Never touch a provider stream until both sides of the write are in private storage.
pub(super) mod center;
pub(super) mod portable;
pub(super) mod rename;

use super::CommandError;
use lore_core::{SaveResult, md_stem, text::sha256_hex};
use lore_vault::{
    FileKind, RecoveryInfo, RecoveryLog, VaultRegistration, register_tree_uri, validate_rel,
};
pub(super) mod record;
use record::Record;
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
        sync_dir(dir)
    };
    let result = publish();
    if let Err(e) = fs::remove_file(tmp)
        && e.kind() != std::io::ErrorKind::NotFound
    {
        log::warn!("无法清理本次恢复暂存文件: {e}");
    }
    result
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
        if r.kind != self.kind.as_str() {
            return Err(io("文档类型已变化，已保留原件"));
        }
        Ok(Some(r))
    }
    pub(super) fn read(&self) -> Result<Option<RecoveryInfo>, CommandError> {
        let draft = self.load("draft.lore")?;
        let pending = self.load("pending.lore")?;
        let current = match (draft, pending) {
            (Some(d), Some(p)) if p.is_prior(&d) => Some(p),
            (Some(d), _) => Some(d),
            (None, p) => p,
        };
        let Some(current) = current else {
            return Ok(None);
        };
        let log = current.log()?;
        Ok(Some(RecoveryInfo {
            from_other_device: log.device_id != self.registration.device_id,
            log,
            stale: false,
        }))
    }
    pub(super) fn ensure_no_draft(&self) -> Result<(), CommandError> {
        for name in ["draft.lore", "pending.lore"] {
            if self.load(name)?.is_some() {
                return Err(io("此路径有未处理的恢复记录，请先核对"));
            }
        }
        Ok(())
    }
    pub(super) fn write_draft(&self, content: &str, preserve: bool) -> Result<(), CommandError> {
        self.check_dir(true)?;
        let previous = self.load("draft.lore")?;
        if preserve && let Some(d) = &previous {
            self.archive(d)?;
        }
        Record::create(
            self,
            "draft.lore",
            content,
            None,
            None,
            previous.as_ref().map(|p| p.digest.as_str()),
        )?;
        Ok(())
    }
    fn archive(&self, r: &Record) -> Result<(), CommandError> {
        let path = self.dir.join(format!("interrupted-{}.lore", r.digest));
        r.verify()?;
        if !exists(&path)? {
            r.migrate(&self.rel, &path)?;
        }
        let saved = Record::open(&path)?;
        if saved.digest != r.digest {
            return Err(io("归档冲突，已保留未完成记录"));
        }
        saved.verify()
    }
    fn archive_pending(&self) -> Result<Option<Record>, CommandError> {
        let pending = self.load("pending.lore")?;
        if let Some(p) = &pending {
            self.archive(p)?;
        }
        Ok(pending)
    }
    fn remove(&self, record: &Record) -> Result<(), CommandError> {
        record.verify()?;
        fs::remove_file(&record.path).map_err(io)?;
        sync_dir(&self.dir)
    }
    pub(super) fn clear(&self) -> Result<bool, CommandError> {
        let draft = self.load("draft.lore")?;
        if let Some(d) = &draft {
            d.verify()?;
        }
        let pending = self.archive_pending()?;
        if let Some(p) = &pending {
            self.remove(p)?;
        }
        if let Some(d) = &draft {
            self.remove(d)?;
        }
        Ok(pending.is_some() || draft.is_some())
    }
    // Capture the original inode before waiting for other saves, scans or any
    // provider call. New edits are allowed to replace the active draft meanwhile.
    pub(super) fn prepare_save(&self) -> Result<PreparedSave<'_>, CommandError> {
        let mut prior = self.load("draft.lore")?;
        if let Some(draft) = &mut prior {
            draft.freeze()?;
        }
        Ok(PreparedSave {
            journal: self,
            prior,
        })
    }
}

pub(super) struct PreparedSave<'a> {
    journal: &'a Journal,
    prior: Option<Record>,
}

impl PreparedSave<'_> {
    pub(super) fn commit(
        self,
        content: &str,
        overwrite: bool,
        expected_hash: Option<&str>,
        read: impl Fn() -> Result<Vec<u8>, CommandError>,
        replace: impl FnOnce(&str, &str) -> Result<(), CommandError>,
    ) -> Result<SaveResult, CommandError> {
        if content.len() > record::SEGMENT {
            return Err(io("超过 16 MiB，已停止保存"));
        }
        let Self { journal, prior } = self;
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
        let previous = journal.archive_pending()?;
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
        replace(&hash, text).map_err(|e| {
            if e.code == "conflict" {
                e
            } else {
                uncertain(&e.message)
            }
        })?;
        if read().map_err(|e| uncertain(&e.message))? != text.as_bytes() {
            return Err(uncertain("回读字节不同。"));
        }
        journal.remove(&pending).map_err(|e| {
            CommandError::new(
                "write-uncertain",
                format!("正文回读一致，检查点清理未确认。{}", e.message),
            )
        })?;
        Ok(SaveResult {
            mtime_ms: 0,
            hash: saved,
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
