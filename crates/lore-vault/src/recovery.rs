use std::fs;
use std::path::{Path, PathBuf};

use lore_core::{TextFile, md_stem, read_text_file, write_text_atomic_checked};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::config::{device_identity, load_or_create_config, timestamp_ms};
use crate::error::VaultError;
use crate::migration::{self, DataPaths, PathMove};
use crate::ops::FileKind;
use crate::paths::{canonical_root, check_no_symlink, validate_rel};

pub const RECOVERY_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RecoveryLog {
    pub version: u32,
    pub rel_path: String,
    /// "chapter" or "document".
    pub kind: String,
    pub content: String,
    #[ts(type = "number")]
    pub saved_at_ms: i64,
    pub device_id: String,
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub log: RecoveryLog,
    pub from_other_device: bool,
    /// Written earlier than the current on-disk file (same or other device).
    pub stale: bool,
}

struct RecoveryTarget {
    log_path: PathBuf,
    disk_path: PathBuf,
    recovery_root: PathBuf,
    kind: FileKind,
}

fn log_paths<'a>(app_data: &'a Path, root: &'a Path, vault_id: &'a str) -> DataPaths<'a> {
    DataPaths {
        app_data,
        root,
        vault_id,
        folder: "recovery",
        suffix: ".json",
    }
}

fn resolve_target(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
) -> Result<RecoveryTarget, VaultError> {
    let root = canonical_root(vault_root)?;
    let parts = validate_rel(rel_path)?;
    if md_stem(parts.last().expect("validated")).is_none() {
        return Err(VaultError::UnsupportedFormat(format!(
            "只有 .md 文件有恢复日志：{rel_path}"
        )));
    }
    let disk_path = check_no_symlink(&root, &parts)?;
    let paths = log_paths(app_data_dir, &root, vault_id);
    let kind = paths.file_kind(&parts);
    let (recovery_root, log_path) = paths.location(&parts, kind, false)?;
    Ok(RecoveryTarget {
        log_path,
        disk_path,
        recovery_root,
        kind,
    })
}

// Keep the IPC shape unchanged. Only v1 stored the redundant vault path.
fn write_log(
    path: &Path,
    mut value: serde_json::Value,
    previous: Option<&TextFile>,
) -> Result<(), VaultError> {
    let object = value.as_object_mut().expect("serialized recovery log");
    object.remove("relPath");
    object.insert("version".into(), RECOVERY_VERSION.into());
    let json = serde_json::to_string_pretty(&value).map_err(std::io::Error::other)?;
    write_text_atomic_checked(
        path,
        &format!("{json}\n"),
        previous.map(|file| file.mtime_ms),
        previous.map(|file| file.hash.as_str()),
    )?;
    Ok(())
}

fn decode_log(
    raw: &str,
    path: &Path,
    rel: &str,
    kind: FileKind,
) -> Result<(RecoveryLog, serde_json::Value), VaultError> {
    let corrupt = |_| {
        VaultError::UnsupportedFormat(format!(
            "恢复日志已损坏，无法解析，原始文件已保留：{}",
            path.display()
        ))
    };
    let mut value: serde_json::Value = serde_json::from_str(raw).map_err(corrupt)?;
    let version = value["version"].as_u64().unwrap_or(0);
    if version > u64::from(RECOVERY_VERSION) {
        return Err(VaultError::UnsupportedFormat(format!(
            "恢复日志由更高版本创建（版本 {version}），原始文件已保留：{}",
            path.display()
        )));
    }
    let matches = match version {
        1 => value["relPath"].as_str().is_some_and(|old| {
            old == rel
                || (kind == FileKind::Chapter
                    && validate_rel(old).is_ok()
                    && old.split_once('/').map(|(_, rest)| rest)
                        == rel.split_once('/').map(|(_, rest)| rest))
        }),
        2 => value.get("relPath").is_none(),
        _ => false,
    };
    if !matches || value["kind"] != kind.as_str() {
        return Err(VaultError::UnsupportedFormat(format!(
            "恢复日志内容与当前文档不匹配或版本无法识别，原始文件已保留：{}",
            path.display()
        )));
    }
    value["relPath"] = rel.into();
    let log = RecoveryLog::deserialize(&value).map_err(corrupt)?;
    Ok((log, value))
}

// Upgrade in place before moving. An interrupted upgrade or a rolled-back
// rename leaves a valid draft at the old location, including unknown fields.
fn prepare_logs(path: &Path, rel: &str, kind: FileKind, directory: bool) -> Result<(), VaultError> {
    let meta = fs::symlink_metadata(path)?;
    if directory && meta.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let ty = entry.file_type()?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| VaultError::InvalidPath(rel.into()))?;
            if ty.is_dir() {
                prepare_logs(&entry.path(), &format!("{rel}/{name}"), kind, true)?;
            } else if !ty.is_file() {
                return Err(VaultError::InvalidPath(entry.path().display().to_string()));
            } else if let Some(file) = name.strip_suffix(".json")
                && md_stem(file).is_some()
            {
                prepare_logs(&entry.path(), &format!("{rel}/{file}"), kind, false)?;
            }
        }
    } else if !directory && meta.is_file() {
        let file = read_text_file(path)?;
        if file.encoding != "UTF-8" || file.lossy || file.bom {
            return Err(VaultError::UnsupportedFormat(format!(
                "恢复日志编码异常，原始文件已保留：{}",
                path.display()
            )));
        }
        let (log, value) = decode_log(&file.text, path, rel, kind)?;
        if log.version == 1 {
            write_log(path, value, Some(&file))?;
        }
    } else {
        return Err(VaultError::InvalidPath(path.display().to_string()));
    }
    Ok(())
}

pub(crate) fn plan_rename(
    app_data_dir: &Path,
    root: &Path,
    vault_id: &str,
    parts: &[String],
    new_name: &str,
    directory: bool,
) -> Result<Vec<PathMove>, VaultError> {
    let paths = log_paths(app_data_dir, root, vault_id);
    let mut moves = Vec::new();
    let planned = paths
        .moves(parts, new_name, directory)
        .map_err(|error| match error {
            VaultError::AlreadyExists(path) => {
                VaultError::AlreadyExists(format!("目标已有恢复日志，请先核对：{path}"))
            }
            other => other,
        })?;
    for (kind, item) in planned {
        prepare_logs(&item.from, &parts.join("/"), kind, directory)?;
        moves.push(item);
    }
    Ok(moves)
}

fn system_time_ms(time: std::time::SystemTime) -> i64 {
    time.duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn disk_mtime_ms(target: &RecoveryTarget) -> Option<i64> {
    let meta = fs::symlink_metadata(&target.disk_path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    meta.modified().ok().map(system_time_ms)
}

pub fn write_recovery(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
    content: &str,
) -> Result<RecoveryLog, VaultError> {
    let _guard = migration::lock();
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    fs::create_dir_all(target.log_path.parent().expect("log parent"))?;
    let (device_id, device_name) = device_identity(app_data_dir)?;
    let log = RecoveryLog {
        version: RECOVERY_VERSION,
        rel_path: rel_path.to_string(),
        kind: target.kind.as_str().to_string(),
        content: content.to_string(),
        saved_at_ms: timestamp_ms(),
        device_id,
        device_name,
    };
    let value = serde_json::to_value(&log).map_err(std::io::Error::other)?;
    write_log(&target.log_path, value, None)?;
    Ok(log)
}

pub fn read_recovery(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
) -> Result<Option<RecoveryInfo>, VaultError> {
    let _guard = migration::lock();
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    let log_path = &target.log_path;
    let meta = match fs::symlink_metadata(log_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(VaultError::Io(err)),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(VaultError::InvalidPath(format!(
            "invalid recovery log: {}",
            log_path.display()
        )));
    }
    let raw = match fs::read_to_string(log_path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(VaultError::Io(err)),
    };
    let (log, _) = decode_log(&raw, log_path, rel_path, target.kind)?;
    let config = load_or_create_config(app_data_dir)?;
    let from_other_device = log.device_id != config.device_id;
    // Any log older than the current disk file gets the stale warning, even
    // when written by this same device before an external edit.
    let stale = disk_mtime_ms(&target).is_some_and(|mtime| log.saved_at_ms <= mtime);
    Ok(Some(RecoveryInfo {
        log,
        from_other_device,
        stale,
    }))
}

fn prune_empty_dirs(parent: &Path, root: &Path) {
    let mut current = parent.to_path_buf();
    while current != root && current.starts_with(root) {
        if fs::remove_dir(&current).is_err() {
            break;
        }
        let Some(next) = current.parent() else {
            break;
        };
        current = next.to_path_buf();
    }
}

pub fn clear_recovery(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
) -> Result<bool, VaultError> {
    let _guard = migration::lock();
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    let log_path = &target.log_path;
    let meta = match fs::symlink_metadata(log_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(VaultError::Io(err)),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(VaultError::InvalidPath(format!(
            "invalid recovery log: {}",
            log_path.display()
        )));
    }
    match fs::remove_file(log_path) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(VaultError::Io(err)),
    }
    if let Some(parent) = log_path.parent() {
        prune_empty_dirs(parent, &target.recovery_root);
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::register_vault;
    use crate::ops::{create_book, create_chapter, create_volume};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lore-recovery-test-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn setup(tag: &str) -> (PathBuf, PathBuf, String) {
        let data = temp_dir(&format!("{tag}-data"));
        let vault = temp_dir(&format!("{tag}-vault"));
        let registration = register_vault(&data, &vault).unwrap();
        (data, vault, registration.vault_id)
    }

    #[test]
    fn writes_reads_and_clears_recovery_log_atomically() {
        let (data, vault, vault_id) = setup("atomic");
        let rel = "设定/人物.md";
        fs::create_dir_all(vault.join("设定")).unwrap();
        fs::write(vault.join(rel), "# 人物\n\n磁盘内容").unwrap();

        let log = write_recovery(&data, &vault, &vault_id, rel, "本地未保存内容").unwrap();
        assert_eq!(log.rel_path, rel);
        assert_eq!(log.kind, "document");
        assert_eq!(log.content, "本地未保存内容");
        assert!(!log.device_id.is_empty());
        assert!(log.saved_at_ms > 0);

        let log_file = data
            .join("recovery")
            .join(&vault_id)
            .join("设定/人物.md.json");
        assert!(log_file.is_file());
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&log_file).unwrap()).unwrap();
        assert_eq!(parsed["version"], 2);
        assert!(parsed.get("relPath").is_none());
        assert_eq!(parsed["content"], "本地未保存内容");
        let leftovers: Vec<_> = fs::read_dir(log_file.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".lore-"))
            .collect();
        assert!(leftovers.is_empty());

        let info = read_recovery(&data, &vault, &vault_id, rel)
            .unwrap()
            .unwrap();
        assert_eq!(info.log.content, "本地未保存内容");
        assert!(!info.from_other_device);
        assert!(!info.stale);

        assert!(clear_recovery(&data, &vault, &vault_id, rel).unwrap());
        assert!(!log_file.exists());
        assert!(
            read_recovery(&data, &vault, &vault_id, rel)
                .unwrap()
                .is_none()
        );
        assert!(!clear_recovery(&data, &vault, &vault_id, rel).unwrap());
        assert!(data.join("recovery").join(&vault_id).is_dir());
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn stores_chapter_logs_under_book_lore_with_volume_path() {
        let (data, vault, vault_id) = setup("chapter");
        create_book(&vault, "长夜").unwrap();
        create_volume(&vault, "长夜", "第一卷").unwrap();
        let chapter = create_chapter(&vault, "长夜", "第1章 初入", Some("第一卷")).unwrap();

        write_recovery(&data, &vault, &vault_id, &chapter.rel_path, "章节本地内容").unwrap();
        let log_file = vault.join("长夜/.lore/recovery/第一卷/第1章 初入.md.json");
        assert!(log_file.is_file());
        assert!(!data.join("recovery").join(&vault_id).join("长夜").exists());

        let info = read_recovery(&data, &vault, &vault_id, &chapter.rel_path)
            .unwrap()
            .unwrap();
        assert_eq!(info.log.kind, "chapter");
        assert_eq!(info.log.content, "章节本地内容");
        assert!(clear_recovery(&data, &vault, &vault_id, &chapter.rel_path).unwrap());
        assert!(!log_file.exists());
        assert!(!vault.join("长夜/.lore/recovery/第一卷").exists());
        assert!(vault.join("长夜/.lore").is_dir());
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn accepts_uppercase_markdown_extension_and_survives_missing_book_marker() {
        let (data, vault, vault_id) = setup("uppercase");
        create_book(&vault, "长夜").unwrap();
        fs::write(vault.join("长夜/正文/第1章.MD"), "# 第1章\n\n正文").unwrap();
        let rel = "长夜/正文/第1章.MD";
        write_recovery(&data, &vault, &vault_id, rel, "本地大写扩展名").unwrap();
        let log_file = vault.join("长夜/.lore/recovery/第1章.MD.json");
        assert!(log_file.is_file());
        assert_eq!(
            read_recovery(&data, &vault, &vault_id, rel)
                .unwrap()
                .unwrap()
                .log
                .content,
            "本地大写扩展名"
        );

        // Removing book.json must not move the chapter log into app data.
        fs::remove_file(vault.join("长夜/.lore/book.json")).unwrap();
        write_recovery(&data, &vault, &vault_id, rel, "标记丢失后的本地内容").unwrap();
        assert_eq!(
            read_recovery(&data, &vault, &vault_id, rel)
                .unwrap()
                .unwrap()
                .log
                .content,
            "标记丢失后的本地内容"
        );
        assert!(!data.join("recovery").join(&vault_id).join("长夜").exists());
        assert!(clear_recovery(&data, &vault, &vault_id, rel).unwrap());
        assert!(!log_file.exists());
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn isolates_vault_ids_for_the_same_relative_path() {
        let data = temp_dir("isolation-data");
        let vault_a = temp_dir("isolation-a");
        let vault_b = temp_dir("isolation-b");
        let id_a = register_vault(&data, &vault_a).unwrap().vault_id;
        let id_b = register_vault(&data, &vault_b).unwrap().vault_id;
        assert_ne!(id_a, id_b);
        let rel = "随笔.md";
        fs::write(vault_a.join(rel), "甲").unwrap();
        fs::write(vault_b.join(rel), "乙").unwrap();

        write_recovery(&data, &vault_a, &id_a, rel, "甲本地").unwrap();
        write_recovery(&data, &vault_b, &id_b, rel, "乙本地").unwrap();
        assert_eq!(
            read_recovery(&data, &vault_a, &id_a, rel)
                .unwrap()
                .unwrap()
                .log
                .content,
            "甲本地"
        );
        assert_eq!(
            read_recovery(&data, &vault_b, &id_b, rel)
                .unwrap()
                .unwrap()
                .log
                .content,
            "乙本地"
        );
        clear_recovery(&data, &vault_a, &id_a, rel).unwrap();
        assert!(
            read_recovery(&data, &vault_a, &id_a, rel)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            read_recovery(&data, &vault_b, &id_b, rel)
                .unwrap()
                .unwrap()
                .log
                .content,
            "乙本地"
        );
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault_a).unwrap();
        fs::remove_dir_all(vault_b).unwrap();
    }

    #[test]
    fn rejects_unsafe_paths_and_vault_ids() {
        let (data, vault, vault_id) = setup("safety");
        fs::write(vault.join("安全.md"), "内容").unwrap();
        for bad in [
            "../逃逸.md",
            "/etc/passwd.md",
            "设定\\人物.md",
            "正文/../逃逸.md",
            ".lore/隐藏.md",
            "设定/.",
            "",
        ] {
            assert!(
                write_recovery(&data, &vault, &vault_id, bad, "坏").is_err(),
                "should reject {bad:?}"
            );
        }
        assert!(write_recovery(&data, &vault, &vault_id, "笔记.txt", "坏").is_err());
        assert!(write_recovery(&data, &vault, "../坏", "安全.md", "坏").is_err());
        assert!(write_recovery(&data, &vault, &vault_id, "安全.md", "好").is_ok());

        #[cfg(unix)]
        {
            let outside = temp_dir("safety-outside");
            let linked_dir = vault.join("链接");
            std::os::unix::fs::symlink(&outside, &linked_dir).unwrap();
            let err = write_recovery(&data, &vault, &vault_id, "链接/x.md", "坏").unwrap_err();
            assert!(matches!(err, VaultError::InvalidPath(_)));

            // A symlinked recovery directory inside a book is rejected too.
            create_book(&vault, "书").unwrap();
            fs::write(vault.join("书/正文/第1章.md"), "正文").unwrap();
            let fake_recovery = outside.join("recovery");
            fs::create_dir_all(&fake_recovery).unwrap();
            std::os::unix::fs::symlink(&fake_recovery, vault.join("书/.lore/recovery")).unwrap();
            let err =
                write_recovery(&data, &vault, &vault_id, "书/正文/第1章.md", "坏").unwrap_err();
            assert!(matches!(err, VaultError::InvalidPath(_)));
            fs::remove_dir_all(outside).unwrap();
        }
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn reports_unrecognized_or_corrupt_recovery_logs_instead_of_ignoring_them() {
        let (data, vault, vault_id) = setup("corrupt");
        let rel = "笔记.md";
        fs::write(vault.join(rel), "当前磁盘").unwrap();
        let log_file = data.join("recovery").join(&vault_id).join("笔记.md.json");
        fs::create_dir_all(log_file.parent().unwrap()).unwrap();

        fs::write(&log_file, "{not json").unwrap();
        let err = read_recovery(&data, &vault, &vault_id, rel).unwrap_err();
        assert!(matches!(err, VaultError::UnsupportedFormat(_)));
        assert_eq!(fs::read_to_string(&log_file).unwrap(), "{not json");

        // A log for another path is reported, not silently treated as none.
        let mut log = write_recovery(&data, &vault, &vault_id, rel, "草稿").unwrap();
        log.version = 1;
        log.rel_path = "另一篇.md".to_string();
        fs::write(&log_file, serde_json::to_string_pretty(&log).unwrap()).unwrap();
        let err = read_recovery(&data, &vault, &vault_id, rel).unwrap_err();
        assert!(matches!(err, VaultError::UnsupportedFormat(_)));

        // A future version is preserved and reported.
        log.rel_path = rel.to_string();
        log.version = RECOVERY_VERSION + 1;
        fs::write(&log_file, serde_json::to_string_pretty(&log).unwrap()).unwrap();
        let err = read_recovery(&data, &vault, &vault_id, rel).unwrap_err();
        assert!(matches!(err, VaultError::UnsupportedFormat(_)));
        assert!(log_file.is_file());

        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn marks_other_device_logs_older_than_disk_as_stale() {
        let (data, vault, vault_id) = setup("stale");
        let rel = "笔记.md";
        fs::write(vault.join(rel), "当前磁盘").unwrap();
        let mut log = write_recovery(&data, &vault, &vault_id, rel, "另一设备").unwrap();
        log.version = 1;
        log.device_id = "device-other".to_string();
        log.saved_at_ms = 1;
        let log_file = data.join("recovery").join(&vault_id).join("笔记.md.json");
        fs::write(&log_file, serde_json::to_string_pretty(&log).unwrap()).unwrap();
        let info = read_recovery(&data, &vault, &vault_id, rel)
            .unwrap()
            .unwrap();
        assert!(info.from_other_device);
        assert!(info.stale);

        // The same device also gets the stale marker when disk changed later.
        log.device_id = crate::config::device_identity(&data).unwrap().0;
        log.saved_at_ms = 1;
        fs::write(&log_file, serde_json::to_string_pretty(&log).unwrap()).unwrap();
        let same_device = read_recovery(&data, &vault, &vault_id, rel)
            .unwrap()
            .unwrap();
        assert!(!same_device.from_other_device);
        assert!(same_device.stale);
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }
}
