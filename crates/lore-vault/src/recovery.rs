use std::fs;
use std::path::{Path, PathBuf};

use lore_core::{chapter_location, md_stem, write_text_atomic};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::config::{device_identity, load_or_create_config, timestamp_ms};
use crate::error::VaultError;
use crate::paths::{LORE_DIR, canonical_root, is_real_dir, resolve_path, validate_rel};
use crate::scan::has_book_marker;

pub const RECOVERY_VERSION: u32 = 1;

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
    anchor: PathBuf,
    parent_rel: PathBuf,
    file_name: String,
    disk_path: PathBuf,
    recovery_root: PathBuf,
    kind: &'static str,
}

impl RecoveryTarget {
    fn log_path(&self) -> PathBuf {
        self.anchor.join(&self.parent_rel).join(&self.file_name)
    }
}

fn validate_vault_id(vault_id: &str) -> Result<(), VaultError> {
    if vault_id.is_empty()
        || vault_id.len() > 128
        || vault_id
            .chars()
            .any(|ch| !(ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
    {
        return Err(VaultError::InvalidPath(format!(
            "invalid vault id: {vault_id}"
        )));
    }
    Ok(())
}

fn check_no_symlink(root: &Path, parts: &[String]) -> Result<PathBuf, VaultError> {
    let mut current = root.to_path_buf();
    let last = parts.len().saturating_sub(1);
    for (index, part) in parts.iter().enumerate() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(VaultError::InvalidPath(format!(
                        "symbolic links are not supported: {}",
                        parts.join("/")
                    )));
                }
                if index < last && !meta.file_type().is_dir() {
                    return Err(VaultError::InvalidPath(parts.join("/")));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
    Ok(current)
}

fn resolve_target(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
) -> Result<RecoveryTarget, VaultError> {
    let root = canonical_root(vault_root)?;
    let parts = validate_rel(rel_path)?;
    let last = parts.last().cloned().unwrap_or_default();
    if md_stem(&last).is_none() {
        return Err(VaultError::UnsupportedFormat(format!(
            "只有 .md 文件有恢复日志：{rel_path}"
        )));
    }
    let disk_path = check_no_symlink(&root, &parts)?;

    let book_name = parts[0].clone();
    let book_path = root.join(&book_name);
    // Keep chapter logs in `.lore/recovery/` if the book marker is temporarily
    // missing but its `.lore/` directory still exists, so the log location does
    // not drift to the document directory when `book.json` disappears.
    let chapter_like_book = is_real_dir(&book_path)
        && (has_book_marker(&book_path) || is_real_dir(&book_path.join(LORE_DIR)));
    let chapter_rel = if parts.len() >= 3 && chapter_like_book {
        chapter_location(Path::new(&parts[1..].join("/")))
    } else {
        None
    };

    if chapter_rel.is_some() {
        let (book_dir, _) = resolve_path(&root, &book_name)?;
        let check_parts: Vec<String> = std::iter::once(".lore".to_string())
            .chain(std::iter::once("recovery".to_string()))
            .collect();
        for part in &check_parts {
            let candidate = book_dir.join(part);
            if let Ok(meta) = fs::symlink_metadata(&candidate)
                && (meta.file_type().is_symlink() || !meta.file_type().is_dir())
            {
                return Err(VaultError::InvalidPath(format!(
                    "invalid recovery directory: {}",
                    candidate.display()
                )));
            }
        }
        let mut parent_rel = PathBuf::from(LORE_DIR);
        parent_rel.push("recovery");
        for part in &parts[2..parts.len() - 1] {
            parent_rel.push(part);
        }
        let file_name = format!("{last}.json");
        let recovery_root = book_dir.join(LORE_DIR).join("recovery");
        return Ok(RecoveryTarget {
            anchor: book_dir,
            parent_rel,
            file_name,
            disk_path,
            recovery_root,
            kind: "chapter",
        });
    }

    validate_vault_id(vault_id)?;
    let anchor = fs::canonicalize(app_data_dir).unwrap_or_else(|_| app_data_dir.to_path_buf());
    let mut parent_rel = PathBuf::from("recovery");
    parent_rel.push(vault_id);
    for part in &parts[..parts.len() - 1] {
        parent_rel.push(part);
    }
    let file_name = format!("{last}.json");
    let recovery_root = anchor.join("recovery").join(vault_id);
    Ok(RecoveryTarget {
        anchor,
        parent_rel,
        file_name,
        disk_path,
        recovery_root,
        kind: "document",
    })
}

fn ensure_dir_chain(anchor: &Path, relative: &Path) -> Result<(), VaultError> {
    let mut current = anchor.to_path_buf();
    for component in relative.components() {
        let std::path::Component::Normal(name) = component else {
            return Err(VaultError::InvalidPath(relative.display().to_string()));
        };
        current.push(name);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                    return Err(VaultError::InvalidPath(format!(
                        "invalid recovery directory: {}",
                        current.display()
                    )));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current)?;
            }
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
    Ok(())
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
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    fs::create_dir_all(&target.anchor)?;
    let anchor = fs::canonicalize(&target.anchor)?;
    ensure_dir_chain(&anchor, &target.parent_rel)?;
    let log_path = anchor.join(&target.parent_rel).join(&target.file_name);
    let (device_id, device_name) = device_identity(app_data_dir)?;
    let log = RecoveryLog {
        version: RECOVERY_VERSION,
        rel_path: rel_path.to_string(),
        kind: target.kind.to_string(),
        content: content.to_string(),
        saved_at_ms: timestamp_ms(),
        device_id,
        device_name,
    };
    let json = serde_json::to_string_pretty(&log)
        .map_err(|err| VaultError::Io(std::io::Error::other(err)))?;
    write_text_atomic(&log_path, &format!("{json}\n"), None)?;
    Ok(log)
}

pub fn read_recovery(
    app_data_dir: &Path,
    vault_root: &Path,
    vault_id: &str,
    rel_path: &str,
) -> Result<Option<RecoveryInfo>, VaultError> {
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    let log_path = target.log_path();
    let meta = match fs::symlink_metadata(&log_path) {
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
    let raw = match fs::read_to_string(&log_path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(VaultError::Io(err)),
    };
    let log = match serde_json::from_str::<RecoveryLog>(&raw) {
        Ok(log) if log.version == RECOVERY_VERSION && log.rel_path == rel_path => log,
        Ok(log) if log.version > RECOVERY_VERSION => {
            return Err(VaultError::UnsupportedFormat(format!(
                "恢复日志由更高版本创建（版本 {}），原始文件已保留：{}",
                log.version,
                log_path.display()
            )));
        }
        Ok(_) => {
            return Err(VaultError::UnsupportedFormat(format!(
                "恢复日志内容与当前文档不匹配或版本无法识别，原始文件已保留：{}",
                log_path.display()
            )));
        }
        Err(_) => {
            return Err(VaultError::UnsupportedFormat(format!(
                "恢复日志已损坏，无法解析，原始文件已保留：{}",
                log_path.display()
            )));
        }
    };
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
    let target = resolve_target(app_data_dir, vault_root, vault_id, rel_path)?;
    let log_path = target.log_path();
    let meta = match fs::symlink_metadata(&log_path) {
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
    match fs::remove_file(&log_path) {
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
