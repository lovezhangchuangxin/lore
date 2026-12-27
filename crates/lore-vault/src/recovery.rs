use std::fs;
use std::path::{Path, PathBuf};

use lore_core::{SaveResult, md_stem, text::sha256_hex, write_text_new};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::config::{registered_device, timestamp_ms};
use crate::error::VaultError;
use crate::migration::{self, DataPaths, PathMove};
use crate::ops::FileKind;
use crate::paths::{canonical_root, check_no_symlink, validate_rel};

use crate::mutation::WriteScope;

mod catalog;
pub use catalog::{DraftCatalog, DraftEntry, DraftPreview, DraftState, inspect_draft, list_drafts};
pub(crate) use catalog::{discard_draft, save_draft_as};

pub const RECOVERY_VERSION: u32 = 4;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RecoveryLog {
    pub version: u32,
    pub rel_path: String,
    // "chapter" or "document".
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
    // Written earlier than the current on-disk file (same or other device).
    pub stale: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct RecoveryEntry {
    pub token: String,
    pub baseline: SaveResult,
    pub verified: bool,
    pub info: RecoveryInfo,
}

#[derive(Debug, Default, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct RecoverySet {
    pub records: Vec<RecoveryEntry>,
    pub warnings: Vec<String>,
}

// Location alone supplies the path, so a same-parent rename never rewrites a draft.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    version: u32,
    vault_id: String,
    baseline: SaveResult,
    kind: String,
    content: String,
    saved_at_ms: i64,
    device_id: String,
    device_name: String,
}

struct RecoveryTarget {
    root: PathBuf,
    directory: PathBuf,
    disk_path: PathBuf,
    recovery_root: PathBuf,
    kind: FileKind,
}

impl RecoveryTarget {
    fn verify_kind(&self, rel: &str) -> Result<(), VaultError> {
        if self.kind == FileKind::Chapter
            && !crate::scan::known_book(&self.root.join(rel.split('/').next().unwrap_or_default()))
        {
            return Err(VaultError::Conflict(format!(
                "书籍标记缺失或无法识别，草稿归属待核对：{rel}"
            )));
        }
        Ok(())
    }
}

fn log_paths<'a>(app_data: &'a Path, root: &'a Path, vault_id: &'a str) -> DataPaths<'a> {
    DataPaths {
        app_data,
        root,
        vault_id,
        folder: "recovery",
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
    let kind = paths.file_kind(&parts)?;
    let (recovery_root, directory) = paths.location(&parts, kind, false)?;
    Ok(RecoveryTarget {
        root,
        directory,
        disk_path,
        recovery_root,
        kind,
    })
}

#[cfg(test)]
mod tests;

fn old_slot(directory: &Path) -> PathBuf {
    let name = directory
        .file_name()
        .expect("draft directory")
        .to_string_lossy();
    directory.with_file_name(format!("{}.json", &name[1..]))
}

fn unknown(path: &Path) -> VaultError {
    VaultError::UnsupportedFormat(format!(
        "恢复日志已损坏、版本不支持或归属不明，原件已保留：{}",
        path.display()
    ))
}

fn check_old_slot(directory: &Path) -> Result<(), VaultError> {
    let path = old_slot(directory);
    match fs::symlink_metadata(&path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.into()),
        Ok(_) => Err(unknown(&path)),
    }
}

fn valid_id(name: &str) -> bool {
    name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

fn new_key() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

// Bind the receipt to one location and to the exact bytes, including metadata.
// Neither the timestamp nor the originating device identifies a particular write.
fn receipt(vault_id: &str, target: &RecoveryTarget, id: &str, bytes: &[u8]) -> String {
    let path = sha256_hex(target.disk_path.as_os_str().as_encoded_bytes());
    let scope = format!("{vault_id}\0{path}\0{id}\0{}", sha256_hex(bytes));
    format!("{id}:{}", sha256_hex(scope.as_bytes()))
}

fn read_draft(path: &Path, kind: FileKind) -> Result<(Draft, Vec<u8>), VaultError> {
    if !fs::symlink_metadata(path)?.is_file()
        || !path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".json"))
            .is_some_and(valid_id)
    {
        return Err(unknown(path));
    }
    let mut file = fs::File::open(path)?;
    // A malformed, sparse or future record can be arbitrarily large. Reject
    // non-records with a streaming pass before allocating a full buffer. The
    // threshold switches algorithms, it does not cap legitimate manuscripts.
    if file.metadata()?.len() > 8 * 1024 * 1024 {
        use std::io::{BufReader, Seek};
        #[derive(Deserialize)]
        struct Header {
            version: u32,
        }
        let header = serde_json::from_reader::<_, Header>(BufReader::new(&mut file));
        if !header.is_ok_and(|header| header.version == RECOVERY_VERSION) {
            return Err(unknown(path));
        }
        file.rewind()?;
    }
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut file, &mut bytes)
        .map_err(|e| std::io::Error::new(e.kind(), format!("{}：{e}", path.display())))?;
    let draft = parse_draft(path, kind, &bytes)?;
    Ok((draft, bytes))
}

pub(crate) fn valid_version(version: &SaveResult) -> bool {
    let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    digest(&version.hash)
        && version.file_key.as_deref().is_none_or(digest)
        && (!cfg!(unix) || version.file_key.is_some())
        && (0..=253_402_300_799_999).contains(&version.mtime_ms)
}

// Serde also accepts a positional array for a struct. A future or corrupt
// encoding must not be interpreted as a v4 object or authorize deletion.
#[derive(Deserialize)]
struct BaselineShape<'a> {
    #[serde(borrow)]
    baseline: &'a serde_json::value::RawValue,
}

fn parse_draft(path: &Path, kind: FileKind, bytes: &[u8]) -> Result<Draft, VaultError> {
    let draft: Draft = serde_json::from_slice(bytes).map_err(|_| unknown(path))?;
    if draft.version != RECOVERY_VERSION
        || draft.kind != kind.as_str()
        || !(0..=253_402_300_799_999).contains(&draft.saved_at_ms)
        || draft.device_id.trim().is_empty()
        || draft.device_name.trim().is_empty()
        || crate::migration::validate_vault_id(&draft.vault_id).is_err()
        || !valid_version(&draft.baseline)
        || !bytes.trim_ascii_start().starts_with(b"{")
        || !serde_json::from_slice::<BaselineShape<'_>>(bytes)
            .is_ok_and(|shape| shape.baseline.get().starts_with('{'))
    {
        return Err(unknown(path));
    }
    Ok(draft)
}

/// Re-creating an externally deleted file is a name allocation. Unlike a
/// new document it may have drafts of the very version still in this editor.
pub(crate) fn verify_recreation(
    scope: &WriteScope<'_>,
    rel: &str,
    baseline: &SaveResult,
) -> Result<(), VaultError> {
    let target = resolve_target(scope.data, &scope.root, scope.id, rel)?;
    target.verify_kind(rel)?;
    let parts = validate_rel(rel)?;
    for (kind, path) in source_slots(scope, &parts, false)? {
        if kind != target.kind && path.try_exists()? {
            return Err(VaultError::Conflict(
                "同名路径原有其他类型的草稿，请在书库恢复中核对。".into(),
            ));
        }
    }
    let entries = match fs::read_dir(&target.directory) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    for entry in entries {
        let (draft, _) = read_draft(&entry?.path(), target.kind)?;
        if draft.vault_id != scope.id || draft.baseline != *baseline {
            return Err(VaultError::Conflict(
                "有其他版本的恢复记录，请先到书库恢复核对。".into(),
            ));
        }
    }
    Ok(())
}

/// Publish a fresh immutable record. No write can take over another draft,
/// even if reading the directory failed or an earlier IPC reply was lost.
pub fn write_recovery(
    app_data: &Path,
    root: &Path,
    vault_id: &str,
    rel: &str,
    content: &str,
    baseline: &SaveResult,
) -> Result<String, VaultError> {
    let _guard = crate::mutation_lock();
    let target = resolve_target(app_data, root, vault_id, rel)?;
    let (device_id, device_name) = registered_device(app_data, &target.root, vault_id)?;
    target.verify_kind(rel)?;
    crate::journal::guard(app_data, &target.root, vault_id, rel)?;
    if !valid_version(baseline) {
        return Err(VaultError::InvalidPath("草稿缺少有效的正文基线。".into()));
    }
    fs::create_dir_all(&target.directory)?;
    let draft = Draft {
        version: RECOVERY_VERSION,
        vault_id: vault_id.into(),
        baseline: baseline.clone(),
        kind: target.kind.as_str().into(),
        content: content.into(),
        saved_at_ms: timestamp_ms(),
        device_id,
        device_name,
    };
    let json = serde_json::to_string(&draft).map_err(std::io::Error::other)?;
    let id = new_key();
    write_text_new(&target.directory.join(format!("{id}.json")), &json)?;
    Ok(receipt(vault_id, &target, &id, json.as_bytes()))
}

pub fn read_recovery(
    app_data: &Path,
    root: &Path,
    vault_id: &str,
    rel: &str,
) -> Result<RecoverySet, VaultError> {
    let _guard = crate::mutation_lock();
    let target = resolve_target(app_data, root, vault_id, rel)?;
    let mut result = RecoverySet::default();
    let local = match registered_device(app_data, &target.root, vault_id) {
        Ok((id, _)) => Some(id),
        // Book-local records remain readable without the app registry.
        Err(error) if target.kind == FileKind::Chapter => {
            result.warnings.push(error.to_string());
            None
        }
        Err(error) => return Err(error),
    };
    if let Err(error) = check_old_slot(&target.directory) {
        result.warnings.push(error.to_string());
    }
    let entries = match fs::read_dir(&target.directory) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(result),
        Err(err) => return Err(err.into()),
    };
    let verified = local.is_some()
        && match target
            .verify_kind(rel)
            .and_then(|_| crate::journal::guard(app_data, &target.root, vault_id, rel))
        {
            Ok(()) => true,
            Err(error) => {
                result.warnings.push(error.to_string());
                false
            }
        };
    let modified = lore_core::mtime_ms(&target.disk_path).ok();
    for entry in entries {
        let path = entry?.path();
        let (draft, bytes) = match read_draft(&path, target.kind) {
            Ok(value) => value,
            Err(error) => {
                result.warnings.push(error.to_string());
                continue;
            }
        };
        let id = path
            .file_stem()
            .and_then(|n| n.to_str())
            .expect("validated key");
        if draft.vault_id != vault_id && local.is_some() {
            result.warnings.push(format!(
                "书库身份不符，草稿已保留，请前往书库恢复核对：{}",
                path.display()
            ));
        }
        result.records.push(RecoveryEntry {
            verified: verified && draft.vault_id == vault_id,
            baseline: draft.baseline,
            token: receipt(vault_id, &target, id, &bytes),
            info: RecoveryInfo {
                from_other_device: Some(&draft.device_id) != local.as_ref(),
                stale: modified.is_some_and(|ms| draft.saved_at_ms <= ms),
                log: RecoveryLog {
                    rel_path: rel.into(),
                    version: draft.version,
                    kind: draft.kind,
                    content: draft.content,
                    saved_at_ms: draft.saved_at_ms,
                    device_id: draft.device_id,
                    device_name: draft.device_name,
                },
            },
        });
    }
    result.records.sort_by(|a, b| {
        b.info
            .log
            .saved_at_ms
            .cmp(&a.info.log.saved_at_ms)
            .then(a.token.cmp(&b.token))
    });
    Ok(result)
}

/// A writer can replace the path even between validation and unlink. Claim
/// the entry under a fresh, still discoverable name and verify it again there.
pub fn clear_recovery(
    app_data: &Path,
    root: &Path,
    vault_id: &str,
    rel: &str,
    token: &str,
) -> Result<bool, VaultError> {
    let _guard = crate::mutation_lock();
    let target = resolve_target(app_data, root, vault_id, rel)?;
    registered_device(app_data, &target.root, vault_id)?;
    target.verify_kind(rel)?;
    crate::journal::guard(app_data, &target.root, vault_id, rel)?;
    clear_record(&target, vault_id, token, || {})
}

fn clear_record(
    target: &RecoveryTarget,
    vault_id: &str,
    token: &str,
    before_claim: impl FnOnce(),
) -> Result<bool, VaultError> {
    let (id, _) = token
        .split_once(':')
        .filter(|(id, hash)| {
            valid_id(id) && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
        })
        .ok_or_else(|| VaultError::InvalidPath("恢复记录标识无效".into()))?;
    let path = target.directory.join(format!("{id}.json"));
    let verify = |current: &Path| {
        let (draft, bytes) = read_draft(current, target.kind).map_err(|error| match error {
            VaultError::UnsupportedFormat(_) => unknown(&path),
            other => other,
        })?;
        if draft.vault_id != vault_id || receipt(vault_id, target, id, &bytes) != token {
            return Err(VaultError::Conflict(format!(
                "恢复日志已被替换，已保留，请重新打开核对：{}",
                path.display()
            )));
        }
        Ok(())
    };
    match verify(&path) {
        Err(VaultError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        result => result?,
    }
    before_claim();
    PathMove::sibling(path.clone(), &format!("{}.json", new_key()))?.claim_and_remove(verify)?;
    let mut dir = target.directory.as_path();
    while dir != target.recovery_root
        && dir.starts_with(&target.recovery_root)
        && fs::remove_dir(dir).is_ok()
    {
        dir = dir.parent().expect("within recovery root");
    }
    Ok(true)
}

mod associations;
pub(crate) use associations::{
    check_deletion, plan_rename, rename_slots, require_vacant, source_slots,
};
