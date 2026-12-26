//! Read private recovery records independently of the vault, session and config registry.
use super::{CommandError, Record, io, portable, validate};
use lore_core::text::{decode_text, sha256_hex};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    entries: Vec<Entry>,
    operations: Vec<super::rename::Pending>,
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
    pub(super) id: String,
    tree: String,
    rel_path: String,
    saved_at_ms: Option<i64>,
    device_name: Option<String>,
    byte_count: usize,
    source: &'static str,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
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
}

pub(super) fn hash_key(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

// A kill between create_new and rename can leave the only copy of an edit.
// Do not parse or promote a staging file, even if it happens to be valid JSON.
fn temporary(name: &str) -> bool {
    name.strip_prefix(".saf-")
        .and_then(|n| n.strip_suffix(".tmp"))
        .and_then(|n| n.split_once('-'))
        .is_some_and(|(pid, stamp)| pid.parse::<u32>().is_ok() && stamp.parse::<u128>().is_ok())
}
fn source(name: &str) -> Option<&'static str> {
    match name {
        _ if temporary(name) => Some("damaged"),
        "draft.json" => Some("draft"),
        "pending.json" => Some("pending"),
        _ if name
            .strip_prefix("damaged-")
            .and_then(|s| s.strip_suffix(".json"))
            .is_some_and(hash_key) =>
        {
            Some("damaged")
        }
        _ => {
            let suffix = name.strip_prefix("interrupted-")?.strip_suffix(".json")?;
            // Earlier spike builds named the archive with a nanosecond timestamp.
            (hash_key(suffix) || suffix.parse::<u128>().is_ok()).then_some("archive")
        }
    }
}

pub(super) fn regular_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

pub(super) fn read_raw(file: &Path) -> Result<Vec<u8>, CommandError> {
    if !fs::symlink_metadata(file).map_err(io)?.is_file() {
        return Err(io("恢复记录不是普通文件"));
    }
    fs::read(file).map_err(io)
}

pub(super) fn decode(
    bytes: &[u8],
    tree: &str,
    doc: &str,
    name: &str,
) -> Result<Record, CommandError> {
    if source(name) == Some("damaged") {
        return Err(io("保留异常原件"));
    }
    let record: Record = serde_json::from_slice(bytes).map_err(io)?;
    let log = &record.log;
    validate(&log.rel_path)?;
    if !record.valid_for(name)
        || !matches!(log.kind.as_str(), "chapter" | "document")
        || !record.tree.starts_with("content://")
        || !record.tree.contains("/tree/")
        || sha256_hex(record.tree.as_bytes()) != tree
        || sha256_hex(log.rel_path.as_bytes()) != doc
        || name
            .strip_prefix("interrupted-")
            .and_then(|s| s.strip_suffix(".json"))
            .is_some_and(|s| hash_key(s) && s != sha256_hex(bytes))
    {
        return Err(io("恢复记录与来源不符"));
    }
    Ok(record)
}

// Walk exactly the two hashed levels. One damaged item cannot hide its siblings.
fn collect(dir: &Path, keys: &[&str], result: &mut Inventory) -> Result<(), CommandError> {
    if !regular_dir(dir) {
        return Err(io("无法读取恢复目录"));
    }
    for item in fs::read_dir(dir).map_err(io)? {
        let Ok(item) = item else {
            result.unreadable += 1;
            continue;
        };
        let name = item.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if let &[tree, doc] = keys {
            let Some(source) = source(name) else { continue };
            let Ok(raw) = read_raw(&item.path()) else {
                result.unreadable += 1;
                continue;
            };
            let digest = sha256_hex(&raw);
            let byte_count = raw.len();
            result.total_bytes += byte_count as u64;
            let id = format!("{tree}/{doc}/{name}/{digest}");
            match decode(&raw, tree, doc, name) {
                Ok(record) => {
                    if source == "archive" {
                        result.archive_bytes += byte_count as u64;
                    }
                    result.entries.push(Entry {
                        integrity: None,
                        id,
                        byte_count,
                        tree: record.tree,
                        rel_path: record.log.rel_path,
                        saved_at_ms: Some(record.log.saved_at_ms),
                        device_name: Some(record.log.device_name),
                        source,
                    });
                }
                // Never trust a path, title, date or preview from an invalid record.
                Err(_) => result.entries.push(Entry {
                    integrity: None,
                    id,
                    byte_count,
                    tree: format!("书库标识 {} · 文档标识 {}", &tree[..12], &doc[..12]),
                    rel_path: format!("{name} · {}", &digest[..12]),
                    saved_at_ms: None,
                    device_name: None,
                    source: "damaged",
                }),
            }
        } else if hash_key(name) {
            let mut child = keys.to_vec();
            child.push(name);
            if collect(&item.path(), &child, result).is_err() {
                result.unreadable += 1;
            }
        }
    }
    Ok(())
}

pub(super) fn import_entry(id: String, byte_count: usize, archive: portable::Archive) -> Entry {
    let log = archive.record.log;
    Entry {
        id,
        byte_count,
        source: "imported",
        tree: archive.record.tree,
        rel_path: log.rel_path,
        device_name: Some(log.device_name),
        saved_at_ms: Some(log.saved_at_ms),
        integrity: Some(if archive.checked {
            "checksum"
        } else {
            "legacy"
        }),
    }
}
fn imported(raw: &[u8], digest: &str) -> Result<portable::Archive, CommandError> {
    let archive = portable::parse(raw)?;
    if archive.digest != digest {
        return Err(io("导入副本与本机摘要不符"));
    }
    Ok(archive)
}
fn collect_extra(data: &Path, folder: &str, result: &mut Inventory) -> Result<(), CommandError> {
    let dir = data.join(folder);
    if !dir.try_exists().map_err(io)? {
        return Ok(());
    }
    if !regular_dir(&dir) {
        return Err(io("本机目录不可读"));
    }
    for file in fs::read_dir(dir).map_err(io)? {
        let Ok(file) = file else {
            result.unreadable += 1;
            continue;
        };
        let name = file.file_name();
        if let Some(name) = name.to_str().filter(|s| temporary(s)) {
            let Ok(raw) = read_raw(&file.path()) else {
                result.unreadable += 1;
                continue;
            };
            result.total_bytes += raw.len() as u64;
            result.entries.push(Entry {
                id: format!("{folder}/{name}/{}", sha256_hex(&raw)),
                byte_count: raw.len(),
                tree: if folder == "saf-imports" {
                    "导入暂存"
                } else {
                    "操作计划暂存"
                }
                .into(),
                rel_path: format!("尚未确认写完 · {name}"),
                saved_at_ms: None,
                device_name: None,
                source: "damaged",
                integrity: None,
            });
            continue;
        }
        if folder != "saf-imports" {
            continue;
        }
        let Some(digest) = name
            .to_str()
            .and_then(|s| s.strip_suffix(".json"))
            .filter(|s| hash_key(s))
        else {
            continue;
        };
        let Ok(raw) = portable::saved(data, digest) else {
            result.unreadable += 1;
            continue;
        };
        let id = format!("import/{digest}/{}", sha256_hex(&raw));
        let byte_count = raw.len();
        result.total_bytes += byte_count as u64;
        let entry = match imported(&raw, digest) {
            Ok(archive) => {
                result.imported_bytes += byte_count as u64;
                import_entry(id, byte_count, archive)
            }
            Err(_) => Entry {
                id,
                byte_count,
                tree: "独立导入副本".into(),
                rel_path: format!("副本校验失败 · {}", &digest[..12]),
                source: "damaged",
                device_name: None,
                saved_at_ms: None,
                integrity: None,
            },
        };
        result.entries.push(entry);
    }
    Ok(())
}

pub fn list(data: &Path) -> Result<Inventory, CommandError> {
    let root = data.join("saf");
    let mut result = Inventory::default();
    // An unreadable journal tree must not hide the separate import or plan directories.
    if root.try_exists().unwrap_or(true) && collect(&root, &[], &mut result).is_err() {
        result.unreadable += 1;
    }
    for folder in ["saf-imports", "saf-rename"] {
        if collect_extra(data, folder, &mut result).is_err() {
            result.unreadable += 1;
        }
    }
    match super::rename::pending(data) {
        Ok(plans) => result.operations = plans,
        Err(_) => result.unreadable += 1,
    }
    result.damaged_bytes = result
        .entries
        .iter()
        .filter(|e| e.source == "damaged")
        .map(|e| e.byte_count as u64)
        .sum();
    result
        .entries
        .sort_by_key(|entry| std::cmp::Reverse(entry.saved_at_ms));
    Ok(result)
}

struct Selection {
    path: PathBuf,
    raw: Vec<u8>,
    record: Result<Record, CommandError>,
}

fn selected(data: &Path, id: &str) -> Result<Selection, CommandError> {
    let changed = || CommandError::new("stale", "记录已变化，请刷新列表后重新选择。");
    let parts: Vec<_> = id.split('/').collect();
    if let [folder @ ("saf-imports" | "saf-rename"), name, digest] = parts.as_slice() {
        let dir = data.join(folder);
        if !temporary(name) || !regular_dir(&dir) {
            return Err(changed());
        }
        let path = dir.join(name);
        let raw = read_raw(&path).map_err(|_| changed())?;
        if sha256_hex(&raw) != *digest {
            return Err(changed());
        }
        return Ok(Selection {
            path,
            raw,
            record: Err(io("未确认写完的暂存记录")),
        });
    }
    if let ["import", key, digest] = parts.as_slice() {
        let raw = portable::saved(data, key).map_err(|_| changed())?;
        if sha256_hex(&raw) != *digest {
            return Err(changed());
        }
        return Ok(Selection {
            record: imported(&raw, key).map(|a| a.record),
            path: portable::root(data).join(format!("{key}.json")),
            raw,
        });
    }
    let [tree, doc, name, digest] = parts.as_slice() else {
        return Err(changed());
    };
    if !hash_key(tree) || !hash_key(doc) || source(name).is_none() || !hash_key(digest) {
        return Err(changed());
    }
    let mut dir: PathBuf = data.into();
    for part in ["saf", tree, doc] {
        dir.push(part);
        if !regular_dir(&dir) {
            return Err(changed());
        }
    }
    let path = dir.join(name);
    let raw = read_raw(&path).map_err(|_| changed())?;
    if sha256_hex(&raw) != *digest {
        return Err(changed());
    }
    Ok(Selection {
        record: decode(&raw, tree, doc, name),
        raw,
        path,
    })
}

fn bytes(record: &Record, version: Version) -> Option<&[u8]> {
    match version {
        Version::Raw => None,
        Version::Draft => Some(record.log.content.as_bytes()),
        Version::Before => record.before.as_deref(),
        Version::Prior => record.prior_draft.as_ref().map(|p| p.content.as_bytes()),
    }
}

pub fn read(data: &Path, id: &str) -> Result<Vec<CopyInfo>, CommandError> {
    let record = selected(data, id)?.record?;
    Ok(copies(&record))
}
pub fn copies(record: &Record) -> Vec<CopyInfo> {
    [Version::Draft, Version::Before, Version::Prior]
        .into_iter()
        .filter_map(|version| {
            let raw = bytes(record, version)?;
            let decoded = decode_text(raw, 0);
            Some(CopyInfo {
                version,
                content: decoded.text,
                byte_count: raw.len(),
                encoding: decoded.encoding,
                bom: decoded.bom,
                newline: decoded.newline.label().into(),
                lossy: decoded.lossy,
            })
        })
        .collect()
}

pub fn export(data: &Path, id: &str, version: Version) -> Result<(String, Vec<u8>), CommandError> {
    let selection = selected(data, id)?;
    if matches!(version, Version::Raw) && selection.record.is_err() {
        return Ok((
            format!("恢复-异常记录-{}", &sha256_hex(&selection.raw)[..12]),
            selection.raw,
        ));
    }
    let record = selection.record?;
    export_version(&record, version, id.starts_with("import/"))
}
pub fn export_version(
    record: &Record,
    version: Version,
    external: bool,
) -> Result<(String, Vec<u8>), CommandError> {
    let raw = bytes(record, version).ok_or_else(|| io("记录中没有这个版本"))?;
    let label = match version {
        Version::Raw => unreachable!(),
        Version::Draft => "草稿",
        Version::Before => "原稿",
        Version::Prior => "早期草稿",
    };
    if external {
        return Ok((
            format!("恢复-导入-{label}-{}", &sha256_hex(raw)[..8]),
            raw.to_vec(),
        ));
    }
    let file = record
        .log
        .rel_path
        .rsplit('/')
        .next()
        .expect("validated path");
    let stem: String = lore_core::md_stem(file)
        .ok_or_else(|| io("无法确定文档名称"))?
        .chars()
        .take(36)
        .map(|c| if "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    Ok((
        format!("恢复-{stem}-{label}-{}", &sha256_hex(raw)[..8]),
        raw.to_vec(),
    ))
}

fn archive(data: &Path, id: &str) -> Result<Selection, CommandError> {
    let item = selected(data, id)?;
    if !id.starts_with("import/")
        && item
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(source)
            != Some("archive")
        || item.record.is_err()
    {
        return Err(io("只允许移除已备份的完整中断归档"));
    }
    Ok(item)
}

pub fn backup(data: &Path, id: &str) -> Result<Vec<u8>, CommandError> {
    let raw = archive(data, id)?.raw;
    if id.starts_with("import/") {
        Ok(raw)
    } else {
        portable::wrap(&raw)
    }
}

// Called under the same lock as save / archive_pending, after explicit confirmation.
pub fn remove_archive(
    data: &Path,
    id: &str,
    reread: impl FnOnce() -> Result<Vec<u8>, CommandError>,
) -> Result<(), CommandError> {
    let copy = reread()?;
    let item = archive(data, id)?;
    let expected = if id.starts_with("import/") {
        item.raw
    } else {
        portable::wrap(&item.raw)?
    };
    if expected != copy {
        return Err(io("完整备份已变化，未移除本机归档"));
    }
    fs::remove_file(item.path).map_err(io)
}

#[cfg(test)]
mod tests {
    use super::super::tests::fixture;
    use super::*;

    #[test]
    fn inventory_for_many_archives_returns_metadata_only_and_does_not_prune() {
        let (data, journal) = fixture();
        let body = "不应出现在列表里的正文".repeat(100);
        journal
            .persist("pending.json", &body, Some(vec![1; 512]), None)
            .unwrap();
        let raw = fs::read(journal.dir.join("pending.json")).unwrap();
        for i in 0..320 {
            fs::write(journal.dir.join(format!("interrupted-{i}.json")), &raw).unwrap();
        }
        let inventory = list(&data).unwrap();
        assert_eq!(inventory.entries.len(), 321);
        assert_eq!(inventory.archive_bytes, 320 * raw.len() as u64);
        assert!(
            !serde_json::to_string(&inventory)
                .unwrap()
                .contains("列表里的正文")
        );
        assert_eq!(fs::read_dir(journal.dir).unwrap().count(), 321);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn large_archive_cannot_be_removed_when_the_complete_envelope_exceeds_the_limit() {
        let (data, journal) = fixture();
        let before = vec![255; portable::LIMIT / 4];
        let prior = journal.write("上一稿").unwrap();
        journal
            .persist("pending.json", "新版本", Some(before.clone()), Some(prior))
            .unwrap();
        journal.clear().unwrap();
        let items = list(&data).unwrap();
        assert!(items.archive_bytes > portable::LIMIT as u64);
        let id = &items.entries[0].id;
        assert!(backup(&data, id).is_err());
        assert!(remove_archive(&data, id, || Ok(vec![])).is_err());
        assert_eq!(export(&data, id, Version::Before).unwrap().1, before);
        assert_eq!(
            export(&data, id, Version::Prior).unwrap().1,
            "上一稿".as_bytes()
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn interrupted_publication_exposes_only_raw_bytes_and_never_replaces_a_record() {
        let (data, journal) = fixture();
        journal.write("保留").unwrap();
        let path = journal.dir.join("draft.json");
        let original = fs::read(&path).unwrap();
        assert!(super::super::publish_copy(&path, b"different").is_err());
        for dir in [
            journal.dir.clone(),
            portable::root(&data),
            data.join("saf-rename"),
        ] {
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(".saf-13-124.tmp"), &original).unwrap();
            fs::write(dir.join(".other.tmp"), "not a journal").unwrap();
        }
        let records = list(&data).unwrap();
        assert_eq!(records.total_bytes, original.len() as u64 * 4);
        assert_eq!(records.damaged_bytes, original.len() as u64 * 3);
        for item in records.entries.iter().filter(|e| e.source == "damaged") {
            assert!(read(&data, &item.id).is_err());
            assert_eq!(export(&data, &item.id, Version::Raw).unwrap().1, original);
            assert!(backup(&data, &item.id).is_err());
        }
        assert_eq!(fs::read(path).unwrap(), original);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn offline_archive_exports_exact_bytes_without_registry_or_source() {
        let (data, journal) = fixture();
        let original = b"\xff\xfeA\x00\r\x00\n\x00".to_vec();
        let prior = journal.write("初稿").unwrap();
        journal
            .persist(
                "pending.json",
                "新稿🌧️",
                Some(original.clone()),
                Some(prior),
            )
            .unwrap();
        journal.clear().unwrap();
        fs::remove_file(data.join("config.json")).unwrap();
        let inventory = list(&data).unwrap();
        assert_eq!(inventory.entries.len(), 1);
        let item = &inventory.entries[0];
        assert_eq!(item.source, "archive");
        let copies = read(&data, &item.id).unwrap();
        assert_eq!(copies.len(), 3);
        assert_eq!(copies[1].content, "A\n");
        assert!(copies[1].bom);
        assert_eq!(copies[1].newline, "CRLF");
        for (version, expected) in [
            (Version::Before, original.as_slice()),
            (Version::Draft, "新稿🌧️".as_bytes()),
            (Version::Prior, "初稿".as_bytes()),
        ] {
            let (name, bytes) = export(&data, &item.id, version).unwrap();
            assert!(name.starts_with("恢复-一-"));
            assert_eq!(bytes, expected);
        }
        assert!(!data.join("config.json").exists());
        assert_eq!(list(&data).unwrap().entries[0].id, item.id);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn stale_selection_and_unknown_versions_never_export_replacement() {
        let (data, journal) = fixture();
        assert!(list(&data).unwrap().entries.is_empty());
        journal.write("甲").unwrap();
        let id = &list(&data).unwrap().entries[0].id;
        assert!(export(&data, id, Version::Before).is_err());
        journal.write("乙").unwrap();
        assert_eq!(export(&data, id, Version::Draft).unwrap_err().code, "stale");
        assert!(read(&data, "../draft.json").is_err());
        assert!(read(&data, &id.replace("draft.json", "../config.json")).is_err());
        let updated = list(&data).unwrap();
        assert_eq!(
            read(&data, &updated.entries[0].id).unwrap()[0].content,
            "乙"
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn protects_unreadable_bytes_when_editing_resumes_and_refuses_backup_collisions() {
        let (data, journal) = fixture();
        journal.write("草稿").unwrap();
        let path = journal.dir.join("draft.json");
        let damaged = b"\xff\xfe\x00\r\n";
        fs::write(&path, damaged).unwrap();
        assert!(journal.clear().is_err());
        assert_eq!(list(&data).unwrap().entries[0].source, "damaged");
        let backup = journal
            .dir
            .join(format!("damaged-{}.json", sha256_hex(damaged)));
        fs::write(&backup, "existing").unwrap();
        assert!(journal.write("新稿").is_err());
        assert_eq!(fs::read(&path).unwrap(), damaged);
        assert_eq!(fs::read(&backup).unwrap(), b"existing");
        fs::remove_file(&backup).unwrap();
        journal.write("新稿").unwrap();
        let inventory = list(&data).unwrap();
        assert_eq!(inventory.entries.len(), 2);
        assert_eq!(inventory.unreadable, 0);
        assert_eq!(journal.read().unwrap().unwrap().log.content, "新稿");
        journal.clear().unwrap();
        assert_eq!(fs::read(backup).unwrap(), damaged);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn damaged_archives_are_counted_and_legacy_archives_remain_readable() {
        let (data, journal) = fixture();
        journal
            .persist("interrupted-123.json", "新稿", Some(vec![]), None)
            .unwrap();
        fs::write(journal.dir.join("pending.json"), "broken").unwrap();
        fs::write(journal.dir.join(".lore-1.tmp"), "ignored").unwrap();
        let bad_hash = journal
            .dir
            .join(format!("interrupted-{}.json", "a".repeat(64)));
        fs::copy(journal.dir.join("interrupted-123.json"), bad_hash).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            journal.dir.join("interrupted-123.json"),
            journal.dir.join("draft.json"),
        )
        .unwrap();
        let inventory = list(&data).unwrap();
        assert_eq!(inventory.unreadable, usize::from(cfg!(unix)));
        assert_eq!(inventory.entries.len(), 3);
        assert_eq!(
            read(&data, &inventory.entries[0].id).unwrap()[1].byte_count,
            0
        );
        assert_eq!(
            fs::read(journal.dir.join("pending.json")).unwrap(),
            b"broken"
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn raw_export_is_exact_and_cannot_read_unrelated_private_files() {
        let (data, j) = fixture();
        j.write("test").unwrap();
        let raw = b"\0\xff\r\n";
        let file = j.dir.join("draft.json");
        fs::write(&file, raw).unwrap();
        let list = list(&data).unwrap();
        let id = &list.entries[0].id;
        assert_eq!(list.total_bytes, 4);
        assert_eq!(list.archive_bytes, 0);
        assert_eq!(export(&data, id, Version::Raw).unwrap().1, raw);
        assert!(read(&data, id).is_err());
        assert!(
            export(
                &data,
                &id.replace("draft.json", "config.json"),
                Version::Raw
            )
            .is_err()
        );
        assert!(remove_archive(&data, id, || Ok(raw.to_vec())).is_err());
        fs::write(&file, "changed").unwrap();
        assert_eq!(export(&data, id, Version::Raw).unwrap_err().code, "stale");
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn removal_requires_a_fresh_complete_copy_and_matching_archive_only() {
        let (data, j) = fixture();
        let draft = j.write("old").unwrap();
        j.persist("pending.json", "new", Some(vec![0, 255]), Some(draft))
            .unwrap();
        for item in list(&data).unwrap().entries {
            assert!(backup(&data, &item.id).is_err());
            assert!(
                remove_archive(&data, &item.id, || Ok(selected(&data, &item.id)?.raw)).is_err()
            );
        }
        let original = fs::read(j.dir.join("pending.json")).unwrap();
        j.archive_pending().unwrap();
        j.archive_pending().unwrap();
        let inventory = list(&data).unwrap();
        assert_eq!(inventory.entries.len(), 3);
        assert_eq!(inventory.archive_bytes, original.len() as u64);
        let id = &inventory
            .entries
            .iter()
            .find(|e| e.source == "archive")
            .unwrap()
            .id;
        let path = selected(&data, id).unwrap().path;
        let complete = backup(&data, id).unwrap();
        assert_eq!(
            portable::parse(&complete).unwrap().digest,
            sha256_hex(&original)
        );
        assert!(remove_archive(&data, id, || Err(io("revoked"))).is_err());
        assert!(remove_archive(&data, id, || Ok(b"new".to_vec())).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let error = remove_archive(&data, id, || {
            fs::write(&path, b"concurrent").unwrap();
            Ok(original.clone())
        })
        .unwrap_err();
        assert_eq!(error.code, "stale");
        assert!(j.clear().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"concurrent");
        fs::write(&path, &original).unwrap();
        remove_archive(&data, id, || Ok(complete)).unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read(j.dir.join("pending.json")).unwrap(), original);
        assert_eq!(list(&data).unwrap().entries.len(), 2);
        fs::remove_dir_all(data).unwrap();
    }
}
