//! Transfer slots only hold disposable copies. They are never journals or imports.
use super::{
    CommandError, Record, center, directory, exists, io, now,
    record::{LIMIT, RAW_LIMIT, copy_file},
};
use lore_core::text::sha256_hex;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

static RESERVED: Mutex<usize> = Mutex::new(0);
pub struct Slot {
    pub path: PathBuf,
    pub token: String,
    limit: usize,
    file: fs::File,
}
impl Slot {
    pub fn cleanup(data: &Path) -> Result<(), CommandError> {
        let root = data.join("saf-transfer");
        directory(&root, true)?;
        for item in fs::read_dir(root).map_err(io)? {
            let item = item.map_err(io)?;
            if item.file_type().map_err(io)?.is_file()
                && item.file_name().to_str().is_some_and(center::hash_key)
            {
                fs::remove_file(item.path()).map_err(io)?;
            }
        }
        Ok(())
    }
    pub fn new(data: &Path, limit: usize) -> Result<Self, CommandError> {
        let dir = data.join("saf-transfer");
        directory(&dir, true)?;
        let mut reserved = RESERVED.lock().unwrap();
        if limit > RAW_LIMIT || *reserved + limit > RAW_LIMIT + 2 * LIMIT {
            return Err(io("传输暂存已达上限，请等待当前操作完成"));
        }
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let token = sha256_hex(
            format!(
                "{}-{}-{}",
                std::process::id(),
                now().as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            )
            .as_bytes(),
        );
        let path = dir.join(&token);
        let file = fs::File::create_new(&path).map_err(io)?;
        *reserved += limit;
        Ok(Self {
            path,
            token,
            limit,
            file,
        })
    }
    fn matches(&self) -> bool {
        let Ok(meta) = fs::symlink_metadata(&self.path) else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            self.file
                .metadata()
                .is_ok_and(|m| m.ino() == meta.ino() && m.dev() == meta.dev() && m.nlink() == 1)
        }
        #[cfg(not(unix))]
        {
            true
        }
    }
    pub fn fingerprint(&self) -> Result<(usize, String), CommandError> {
        copy_file(&self.path, std::io::sink(), self.limit)
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        *RESERVED.lock().unwrap() -= self.limit;
        if self.matches()
            && let Err(e) = fs::remove_file(&self.path)
        {
            log::warn!("传输缓存清理失败: {e}")
        }
    }
}
#[derive(Default)]
pub struct Preview(Option<(String, Arc<Slot>)>);
impl Preview {
    pub fn pick(&mut self, slot: Slot) -> Result<center::Entry, CommandError> {
        let record = Record::open(&slot.path)?;
        record.verify()?;
        let id = format!("preview/{}/{}", slot.token, record.digest);
        let size = fs::metadata(&slot.path).map_err(io)?.len();
        self.0 = Some((id.clone(), Arc::new(slot)));
        Ok(center::entry(&record, id, size, "imported", "checksum"))
    }
    pub fn get(&self, id: &str) -> Result<(Record, Arc<Slot>), CommandError> {
        let stale = || CommandError::new("stale", "预览已变化，请重新选择完整备份。");
        let (_, slot) = self
            .0
            .as_ref()
            .filter(|(key, _)| key == id)
            .ok_or_else(stale)?;
        let r = Record::open(&slot.path)?;
        if !id.ends_with(&r.digest) {
            return Err(stale());
        }
        Ok((r, slot.clone()))
    }
    pub fn release(&mut self, id: &str) {
        if self.0.as_ref().is_some_and(|(key, _)| key == id) {
            self.0 = None;
        }
    }
    pub fn store(
        &self,
        data: &Path,
        id: &str,
        space: impl FnOnce(usize) -> Result<(), CommandError>,
    ) -> Result<bool, CommandError> {
        let (r, _slot) = self.get(id)?;
        r.verify()?;
        let dir = data.join("saf-imports");
        directory(&dir, true)?;
        let path = dir.join(format!("{}.lore", r.digest));
        if exists(&path)? {
            let previous = Record::open(&path)?;
            if previous.digest != r.digest {
                return Err(io("导入副本冲突，已保留原件"));
            }
            previous.verify()?;
            return Ok(false);
        }
        space(fs::metadata(&r.path).map_err(io)?.len() as usize + 4096)?;
        r.migrate(&r.rel_path, &path)?;
        Ok(true)
    }
}

impl Slot {
    pub fn writer(&self) -> Result<fs::File, CommandError> {
        if !self.matches() || self.file.metadata().map_err(io)?.len() != 0 {
            return Err(io("传输暂存已变化"));
        }
        self.file.try_clone().map_err(io)
    }
    pub fn read(&self, length: usize, hash: &str) -> Result<Vec<u8>, CommandError> {
        let mut raw = Vec::with_capacity(length.min(self.limit));
        let (size, digest) = copy_file(&self.path, &mut raw, self.limit)?;
        if size != length || digest != hash {
            return Err(io("原文传输不完整"));
        }
        Ok(raw)
    }
}

#[cfg(test)]
mod tests;
