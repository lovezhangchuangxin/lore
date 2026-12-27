//! Local recovery is independent of provider permissions and the vault registry.
use super::{
    CommandError, Record, exists, io,
    record::{self, LIMIT, RAW_LIMIT, copy_file},
    rename, sync_dir,
};
use lore_core::text::{decode_text, sha256_hex};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub entries: Vec<Entry>,
    operations: Vec<rename::Pending>,
    total_entries: usize,
    unreadable: usize,
    total_bytes: u64,
    archive_bytes: u64,
    imported_bytes: u64,
    damaged_bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    integrity: Option<&'static str>,
    pub id: String,
    tree: String,
    rel_path: String,
    saved_at_ms: Option<i64>,
    device_name: Option<String>,
    byte_count: u64,
    source: &'static str,
    versions: Vec<Version>,
}
#[derive(Serialize, Deserialize, Copy, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Version {
    Draft,
    Before,
    Prior,
    Raw,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyInfo {
    version: Version,
    content: String,
    byte_count: usize,
    encoding: String,
    bom: bool,
    newline: String,
    lossy: bool,
    truncated: bool,
}
pub(super) fn hash_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(super) fn regular_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}
fn temporary(name: &str) -> bool {
    name.strip_prefix(".saf-")
        .and_then(|s| s.strip_suffix(".tmp"))
        .and_then(|s| s.split_once('-'))
        .is_some_and(|(p, t)| p.parse::<u32>().is_ok() && t.parse::<u128>().is_ok())
}
fn journal_source(name: &str) -> Option<&'static str> {
    match name {
        "draft.lore" => Some("draft"),
        "pending.lore" => Some("pending"),
        "draft.json" | "pending.json" => Some("damaged"),
        _ if temporary(name) => Some("damaged"),
        _ if name
            .strip_prefix("interrupted-")
            .and_then(|s| s.strip_suffix(".lore"))
            .is_some_and(hash_key) =>
        {
            Some("archive")
        }
        _ if name.strip_suffix(".json").is_some_and(|n| {
            n.strip_prefix("damaged-").is_some_and(hash_key)
                || n.strip_prefix("interrupted-")
                    .is_some_and(|k| hash_key(k) || k.parse::<u128>().is_ok())
        }) =>
        {
            Some("damaged")
        }
        _ => None,
    }
}
fn stale() -> CommandError {
    CommandError::new("stale", "记录已变化，请刷新列表后重新选择。")
}
struct Selection {
    path: PathBuf,
    source: &'static str,
    record: Option<Record>,
    key: String,
    size: u64,
}
impl Selection {
    // Same allowlist for enumeration and IPC. Never join a field read from a backup.
    fn locate(data: &Path, relative: &str) -> Result<Self, CommandError> {
        let parts: Vec<_> = relative.split('/').collect();
        let (path, source) = match parts.as_slice() {
            ["saf", tree, doc, name] if hash_key(tree) && hash_key(doc) => {
                let root = data.join("saf");
                let dir = root.join(tree).join(doc);
                if !regular_dir(&root) || !regular_dir(&root.join(tree)) || !regular_dir(&dir) {
                    return Err(stale());
                }
                (dir.join(name), journal_source(name).ok_or_else(stale)?)
            }
            [folder @ ("saf-imports" | "saf-rename"), name] if regular_dir(&data.join(folder)) => {
                let source = if temporary(name)
                    || (*folder == "saf-rename"
                        && name
                            .strip_prefix("damaged-plan-")
                            .and_then(|s| s.strip_suffix(".bin"))
                            .is_some_and(hash_key))
                {
                    "damaged"
                } else if *folder == "saf-imports"
                    && name.strip_suffix(".lore").is_some_and(hash_key)
                {
                    "imported"
                } else if *folder == "saf-imports"
                    && name.strip_suffix(".json").is_some_and(hash_key)
                {
                    "damaged"
                } else {
                    return Err(stale());
                };
                (data.join(folder).join(name), source)
            }
            ["plan", name] => (rename::raw_path(data, name)?, "plan"),
            _ => return Err(stale()),
        };
        let meta = fs::symlink_metadata(&path).map_err(io)?;
        if !meta.is_file() {
            return Err(io("记录不是普通文件"));
        }
        let size = meta.len();
        let checked = || {
            let record = Record::open(&path).ok()?;
            match parts.as_slice() {
                ["saf", tree, doc, name] => record.check_location(tree, doc, name).ok()?,
                ["saf-imports", name] if *name == format!("{}.lore", record.digest) => (),
                _ => return None,
            }
            Some(record)
        };
        let record = if matches!(source, "damaged" | "plan") {
            None
        } else {
            checked()
        };
        let (key, source) = if let Some(r) = &record {
            (r.digest.clone(), source)
        } else if source == "plan" {
            (copy_file(&path, std::io::sink(), RAW_LIMIT)?.1, source)
        } else {
            // No trustworthy header. Anchor the selection to the observed private file.
            #[cfg(unix)]
            let identity = {
                use std::os::unix::fs::MetadataExt;
                format!(
                    "{size}:{}:{}:{}:{}",
                    meta.dev(),
                    meta.ino(),
                    meta.ctime(),
                    meta.ctime_nsec()
                )
            };
            #[cfg(not(unix))]
            let identity = format!("{size}:{:?}", meta.modified().map_err(io)?);
            (sha256_hex(identity.as_bytes()), "damaged")
        };
        Ok(Self {
            path,
            source,
            record,
            key,
            size,
        })
    }
    fn select(data: &Path, id: &str) -> Result<Self, CommandError> {
        let (relative, key) = id.rsplit_once('/').ok_or_else(stale)?;
        let item = Self::locate(data, relative).map_err(|_| stale())?;
        if item.key != key {
            return Err(stale());
        }
        Ok(item)
    }
    fn entry(self, relative: &str) -> Entry {
        let id = format!("{relative}/{}", self.key);
        if let Some(r) = self.record {
            return entry(&r, id, self.size, self.source, "structure");
        }
        let parts: Vec<_> = relative.split('/').collect();
        let tree = match parts.as_slice() {
            ["saf", key, ..] => format!("书库标识 {}", &key[..12]),
            ["saf-imports", _] => "独立导入副本".into(),
            _ => "操作计划".into(),
        };
        Entry {
            id,
            source: "damaged",
            tree,
            rel_path: format!(
                "不支持或损坏 · {}",
                self.path.file_name().unwrap().to_string_lossy()
            ),
            saved_at_ms: None,
            device_name: None,
            byte_count: self.size,
            integrity: None,
            versions: vec![],
        }
    }
}
pub(super) fn entry(
    r: &Record,
    id: String,
    byte_count: u64,
    source: &'static str,
    integrity: &'static str,
) -> Entry {
    Entry {
        id,
        byte_count,
        tree: r.tree.clone(),
        rel_path: r.rel_path.clone(),
        saved_at_ms: Some(r.saved()),
        device_name: Some(r.device().into()),
        source,
        versions: r.versions(),
        integrity: Some(integrity),
    }
}
impl Inventory {
    fn collect(
        &mut self,
        data: &Path,
        relative: &str,
        depth: u8,
        query: &str,
    ) -> Result<(), CommandError> {
        let dir = data.join(relative);
        if !exists(&dir)? {
            return Ok(());
        }
        if !regular_dir(&dir) {
            return Err(io("恢复目录不可用"));
        }
        for child in fs::read_dir(dir).map_err(io)? {
            let Some(name) = child.ok().and_then(|c| c.file_name().into_string().ok()) else {
                self.unreadable += 1;
                continue;
            };
            let path = format!("{relative}/{name}");
            if depth > 0 {
                if !hash_key(&name) || self.collect(data, &path, depth - 1, query).is_err() {
                    self.unreadable += 1;
                }
                continue;
            }
            // Known intent replicas are listed together as one operation.
            // Unknown private filenames still count as unreadable, but never
            // become paths that can be supplied to the export commands.
            if relative == "saf-rename" && rename::plan_slot(&name).is_some() {
                continue;
            }
            let item = match Selection::locate(data, &path) {
                Ok(i) => i,
                Err(_) => {
                    self.unreadable += 1;
                    continue;
                }
            };
            self.total_bytes += item.size;
            match item.source {
                "archive" => self.archive_bytes += item.size,
                "imported" => self.imported_bytes += item.size,
                "damaged" => self.damaged_bytes += item.size,
                _ => (),
            }
            let entry = item.entry(&path);
            if query.is_empty()
                || [
                    entry.tree.as_str(),
                    &entry.rel_path,
                    entry.device_name.as_deref().unwrap_or_default(),
                ]
                .iter()
                .any(|s| s.to_lowercase().contains(query))
            {
                self.entries.push(entry)
            }
        }
        Ok(())
    }
}
pub fn list(data: &Path, offset: usize, query: &str) -> Result<Inventory, CommandError> {
    let mut result = Inventory::default();
    let query = query.trim().to_lowercase();
    for (dir, depth) in [("saf", 2), ("saf-imports", 0), ("saf-rename", 0)] {
        if result.collect(data, dir, depth, &query).is_err() {
            result.unreadable += 1;
        }
    }
    match rename::pending(data) {
        Ok(ops) => result.operations = ops,
        Err(_) => result.unreadable += 1,
    }
    result.entries.sort_unstable_by(|a, b| {
        b.saved_at_ms
            .cmp(&a.saved_at_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    result.total_entries = result.entries.len();
    result.entries = result.entries.into_iter().skip(offset).take(30).collect();
    Ok(result)
}
pub fn selected(data: &Path, id: &str) -> Result<Record, CommandError> {
    Selection::select(data, id)?
        .record
        .ok_or_else(|| io("无法解析记录，请另存原件"))
}
// Hash the entire requested segment, retain only its prefix for the WebView.
#[derive(Default)]
struct Prefix(Vec<u8>);
impl Write for Prefix {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0
            .extend_from_slice(&bytes[..bytes.len().min(65536 - self.0.len())]);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
pub fn inspect(r: &Record, version: Version) -> Result<CopyInfo, CommandError> {
    let mut prefix = Prefix::default();
    let byte_count = r.copy(version, &mut prefix)?;
    let truncated = byte_count > prefix.0.len();
    if truncated
        && let Err(e) = std::str::from_utf8(&prefix.0)
        && e.error_len().is_none()
    {
        prefix.0.truncate(e.valid_up_to());
    }
    let decoded = decode_text(&prefix.0, 0);
    Ok(CopyInfo {
        version,
        content: decoded.text,
        byte_count,
        encoding: decoded.encoding,
        bom: decoded.bom,
        newline: decoded.newline.label().into(),
        lossy: decoded.lossy,
        truncated,
    })
}
pub fn export_raw(data: &Path, id: &str, out: impl Write) -> Result<(), CommandError> {
    let selection = Selection::select(data, id)?;
    let (_, hash) = copy_file(&selection.path, out, RAW_LIMIT)?;
    if selection.source == "plan" && hash != selection.key {
        return Err(stale());
    }
    Selection::select(data, id)?;
    Ok(())
}
fn archive(data: &Path, id: &str) -> Result<Record, CommandError> {
    let item = Selection::select(data, id)?;
    if !matches!(item.source, "archive" | "imported") {
        return Err(io("仅可管理完整归档和独立导入副本"));
    }
    let r = item.record.ok_or_else(stale)?;
    r.verify()?;
    Ok(r)
}
pub fn backup(data: &Path, id: &str, slot: &super::portable::Slot) -> Result<(), CommandError> {
    let r = archive(data, id)?;
    let out = slot.writer()?;
    let path = &slot.path;
    copy_file(&r.path, out, LIMIT)?;
    let saved = Record::open(path)?;
    if saved.digest != r.digest {
        return Err(stale());
    }
    saved.verify()
}
pub fn remove_archive(data: &Path, id: &str, copy: &Path) -> Result<(), CommandError> {
    let external = Record::open(copy)?;
    external.verify()?;
    let r = archive(data, id)?;
    if r.digest != external.digest {
        return Err(io("完整备份已变化，未移除本机归档"));
    }
    let mut left = record::regular(&r.path, LIMIT)?;
    let mut right = record::regular(copy, LIMIT)?;
    let mut a = vec![0; 65536];
    let mut b = vec![0; 65536];
    loop {
        let n = left.read(&mut a).map_err(io)?;
        right.read_exact(&mut b[..n]).map_err(io)?;
        if a[..n] != b[..n] {
            return Err(stale());
        }
        if n == 0 {
            break;
        }
    }
    if right.read(&mut [0]).map_err(io)? != 0 {
        return Err(stale());
    }
    archive(data, id)?;
    fs::remove_file(&r.path).map_err(io)?;
    sync_dir(r.path.parent().unwrap())
}
#[cfg(test)]
mod tests;
