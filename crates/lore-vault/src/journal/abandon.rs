//! Controlled retirement of an attributable plan/preparation that can no
//! longer be reconciled. Original bytes are archived before the active slot
//! is released; manuscript files and drafts are never moved or deleted.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use lore_core::text::{sha256_hex, write_text_new};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::intent::{self, Intent, SlotEntry};
use super::{Result, Scope, changed};
use crate::VaultError;
use crate::config::timestamp_ms;
use crate::migration::{move_path, validate_vault_id};
use crate::paths::validate_rel;

const FORMAT: &str = "lore.rename.abandoned";
const VERSION: u32 = 1;
const MAX_ARTIFACT: u64 = 64 * 1024 * 1024;
const RECEIPT_LIMIT: u64 = 16 * 1024;

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct RenameAbandonOffer {
    pub token: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct RenameAbandonRecord {
    pub id: String,
    pub source: String,
    pub from: Option<String>,
    pub to: Option<String>,
    #[ts(type = "number")]
    pub abandoned_at_ms: i64,
    pub evidence_sha256: String,
    #[ts(type = "number")]
    pub evidence_bytes: u64,
    pub message: String,
}

#[derive(Debug, Default, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct RenameAbandonCatalog {
    pub entries: Vec<RenameAbandonRecord>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct RenameAbandonReceipt {
    pub record: RenameAbandonRecord,
    pub warning: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Stored {
    format: String,
    version: u32,
    id: String,
    source: String,
    from: Option<String>,
    to: Option<String>,
    abandoned_at_ms: i64,
    evidence_sha256: String,
    evidence_bytes: u64,
    message: String,
}

pub(super) struct Candidate {
    pub source: &'static str,
    pub path: PathBuf,
    pub size: u64,
    pub digest: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub message: String,
    pub token: String,
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn digest_file(path: &Path) -> Result<(u64, String)> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > MAX_ARTIFACT {
        return Err(changed(path));
    }
    let mut file = fs::File::open(path)?;
    let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > MAX_ARTIFACT {
            return Err(changed(path));
        }
        <sha2::Sha256 as sha2::Digest>::update(&mut hasher, &buffer[..count]);
    }
    if total != meta.len() {
        return Err(changed(path));
    }
    Ok((total, hex(&sha2::Digest::finalize(hasher))))
}

fn token(scope: &Scope<'_>, source: &str, size: u64, digest: &str) -> String {
    sha256_hex(format!("abandon\0{}\0{source}\0{size}\0{digest}", scope.id).as_bytes())
}

fn offer_message(source: &str) -> String {
    if source == intent::PREPARING {
        "准备中的改名记录损坏、撕裂或无法继续核对。确认放弃会先把原始字节保留为证据，再结束未决状态；当前文件与草稿不会被移动或删除。"
            .into()
    } else {
        "改名计划与当前位置、内容或关联数据不符，无法继续执行或撤销。确认放弃只会保留原始计划字节作为证据并结束未决状态；当前文件与草稿保持原状，之后请自行核对新旧位置。"
            .into()
    }
}

pub(super) fn valid_candidate(scope: &Scope<'_>, intent: &Intent) -> Candidate {
    let size = intent.bytes.len() as u64;
    let digest = sha256_hex(&intent.bytes);
    Candidate {
        source: intent.name,
        path: scope.slot().join(intent.name),
        size,
        digest: digest.clone(),
        from: Some(intent.plan.from.clone()),
        to: Some(intent.plan.to.clone()),
        message: offer_message(intent.name),
        token: token(scope, intent.name, size, &digest),
    }
}

/// Only a single regular known artifact in this vault's own private slot is
/// attributable. A parsed plan for another vault/root is foreign and left alone.
pub(super) fn damaged_candidate(
    scope: &Scope<'_>,
    error: &VaultError,
) -> Result<Option<Candidate>> {
    let (source, path) = match scope.slot_entry()? {
        SlotEntry::File { name, path } => (name, path),
        SlotEntry::Empty | SlotEntry::Unrecognized(_) => return Ok(None),
    };
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_file() || meta.len() > MAX_ARTIFACT {
        return Ok(None);
    }
    let mut prefix = Vec::new();
    fs::File::open(&path)?
        .take(intent::LIMIT + 1)
        .read_to_end(&mut prefix)?;
    let mut foreign = false;
    let mut from = None;
    let mut to = None;
    if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&prefix)
        && let Some(plan) = value.get("plan").and_then(serde_json::Value::as_object)
    {
        let root = plan.get("root").and_then(serde_json::Value::as_str);
        let vault_id = plan.get("vault_id").and_then(serde_json::Value::as_str);
        // Only explicit contradictory ownership is foreign. A torn or corrupt
        // file in this vault's private slot is attributable to the vault by
        // its fixed location and name; we never guess another vault's file.
        foreign = root.is_some_and(|value| Path::new(value) != scope.root)
            || vault_id.is_some_and(|value| value != scope.id);
        if !foreign {
            from = plan
                .get("from")
                .and_then(serde_json::Value::as_str)
                .filter(|value| validate_rel(value).is_ok())
                .map(str::to_owned);
            to = plan
                .get("to")
                .and_then(serde_json::Value::as_str)
                .filter(|value| validate_rel(value).is_ok())
                .map(str::to_owned);
        }
    }
    if foreign {
        return Ok(None);
    }
    let (size, digest) = digest_file(&path)?;
    let mut message = offer_message(source);
    if !error.to_string().trim().is_empty() {
        message.push(' ');
        message.push_str(&error.to_string());
    }
    Ok(Some(Candidate {
        source,
        path,
        size,
        digest: digest.clone(),
        from,
        to,
        token: token(scope, source, size, &digest),
        message,
    }))
}

fn ensure_dir(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(VaultError::UnsupportedFormat(format!(
            "改名证据目录不可用，已保留原件：{}",
            path.display()
        ))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(path)?;
            if let Some(parent) = path.parent() {
                intent::sync_directory(parent)?;
            }
            Ok(())
        }
        Err(error) => Err(error.into()),
    }
}

fn evidence_root(scope: &Scope<'_>) -> PathBuf {
    scope.data.join("rename-abandoned").join(scope.id)
}

pub(super) fn abandon(scope: &Scope<'_>, candidate: &Candidate) -> Result<RenameAbandonReceipt> {
    validate_vault_id(scope.id)?;
    let base = scope.data.join("rename-abandoned");
    if !intent::directory(scope.data)? {
        return Err(VaultError::NotFound(scope.data.display().to_string()));
    }
    ensure_dir(&base)?;
    let root = evidence_root(scope);
    ensure_dir(&root)?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let evidence_path = root.join(format!("{id}.bin"));
    let receipt_path = root.join(format!("{id}.json"));
    if evidence_path.try_exists()? || receipt_path.try_exists()? {
        return Err(VaultError::Conflict("改名证据标识冲突，请重试。".into()));
    }
    let meta = fs::symlink_metadata(&candidate.path)?;
    if !meta.is_file() || meta.len() != candidate.size {
        return Err(changed(&candidate.path));
    }
    // Move the exact original bytes into private evidence, then verify them
    // before retiring the active slot. A simultaneous replacement is restored.
    move_path(&candidate.path, &evidence_path)?;
    let verified = digest_file(&evidence_path);
    if !matches!(&verified, Ok((size, digest)) if *size == candidate.size && digest == &candidate.digest)
    {
        let restored = move_path(&evidence_path, &candidate.path);
        return Err(VaultError::Unconfirmed(format!(
            "改名记录在放弃前已变化，计划仍保留{}。",
            if restored.is_ok() {
                ""
            } else {
                "；原件保留在证据目录，请核对"
            }
        )));
    }
    intent::sync_directory(&root)?;
    let record = RenameAbandonRecord {
        id: id.clone(),
        source: candidate.source.into(),
        from: candidate.from.clone(),
        to: candidate.to.clone(),
        abandoned_at_ms: timestamp_ms(),
        evidence_sha256: candidate.digest.clone(),
        evidence_bytes: candidate.size,
        message: candidate.message.clone(),
    };
    let stored = Stored {
        format: FORMAT.into(),
        version: VERSION,
        id: id.clone(),
        source: candidate.source.into(),
        from: candidate.from.clone(),
        to: candidate.to.clone(),
        abandoned_at_ms: record.abandoned_at_ms,
        evidence_bytes: record.evidence_bytes,
        evidence_sha256: record.evidence_sha256.clone(),
        message: record.message.clone(),
    };
    let json = serde_json::to_string(&stored).map_err(std::io::Error::other)?;
    write_text_new(&receipt_path, &json).map_err(|error| {
        VaultError::Unconfirmed(format!(
            "改名原件已归档，但放弃回执未能写入，请重新核对：{error}"
        ))
    })?;
    intent::sync_directory(&root)?;
    let slot = scope.slot();
    let mut warning = None;
    match fs::remove_dir(&slot) {
        Ok(()) => {
            if let Some(parent) = slot.parent() {
                intent::sync_directory(parent)?;
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error)
            if error.kind() == std::io::ErrorKind::DirectoryNotEmpty
                || error.kind() == std::io::ErrorKind::AlreadyExists =>
        {
            warning = Some(format!(
                "改名记录已放弃，但目录中仍有无法识别的内容，已保留，请核对：{}",
                slot.display()
            ));
        }
        Err(error) => {
            warning = Some(format!("改名记录已放弃，但空目录暂未移除，请核对：{error}"));
        }
    }
    Ok(RenameAbandonReceipt { record, warning })
}

fn valid_record(record: &Stored, expected_id: &str) -> bool {
    record.format == FORMAT
        && record.version == VERSION
        && record.id == expected_id
        && matches!(
            record.source.as_str(),
            intent::PREPARING | intent::ACTIVE | intent::RETIRING
        )
        && record.from.as_ref().is_none_or(|v| validate_rel(v).is_ok())
        && record.to.as_ref().is_none_or(|v| validate_rel(v).is_ok())
        && record.abandoned_at_ms >= 0
        && record.evidence_sha256.len() == 64
        && record
            .evidence_sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
        && record.evidence_bytes <= MAX_ARTIFACT
        && !record.message.trim().is_empty()
}

fn read_receipt(path: &Path) -> Result<Stored> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(VaultError::UnsupportedFormat(
            "改名放弃回执不是普通文件，原件已保留".into(),
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(RECEIPT_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > RECEIPT_LIMIT {
        return Err(VaultError::UnsupportedFormat(
            "改名放弃回执过大或损坏，原件已保留".into(),
        ));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| VaultError::UnsupportedFormat("改名放弃回执损坏，原件已保留".into()))
}

pub(super) fn list(scope: &Scope<'_>) -> Result<RenameAbandonCatalog> {
    validate_vault_id(scope.id)?;
    let mut catalog = RenameAbandonCatalog::default();
    if !intent::directory(scope.data)? {
        return Ok(catalog);
    }
    let base = scope.data.join("rename-abandoned");
    match fs::symlink_metadata(&base) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(catalog),
        Ok(meta) if meta.is_dir() => (),
        Ok(_) | Err(_) => {
            catalog
                .warnings
                .push(format!("改名证据目录异常，已保留：{}", base.display()));
            return Ok(catalog);
        }
    }
    let root = evidence_root(scope);
    match fs::symlink_metadata(&root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(catalog),
        Ok(meta) if meta.is_dir() => (),
        Ok(_) | Err(_) => {
            catalog
                .warnings
                .push(format!("改名证据目录异常，已保留：{}", root.display()));
            return Ok(catalog);
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        let path = entry.path();
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            catalog.warnings.push(format!(
                "改名证据文件名无法识别，已保留：{}",
                path.display()
            ));
            continue;
        };
        let Some((id, suffix)) = name.rsplit_once('.') else {
            catalog
                .warnings
                .push(format!("改名证据文件无法识别，已保留：{}", path.display()));
            continue;
        };
        if !matches!(suffix, "json" | "bin")
            || id.len() != 32
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            catalog
                .warnings
                .push(format!("改名证据文件无法识别，已保留：{}", path.display()));
            continue;
        }
        seen.insert(id.to_owned());
    }
    for id in seen {
        let receipt_path = root.join(format!("{id}.json"));
        let evidence_path = root.join(format!("{id}.bin"));
        let receipt = match read_receipt(&receipt_path) {
            Ok(value) if valid_record(&value, &id) => value,
            Ok(_) | Err(_) => {
                catalog
                    .warnings
                    .push(format!("改名放弃回执损坏或无法识别，原件已保留：{id}"));
                continue;
            }
        };
        let matches = match digest_file(&evidence_path) {
            Ok((size, digest)) => {
                size == receipt.evidence_bytes && digest == receipt.evidence_sha256
            }
            Err(_) => false,
        };
        if !matches {
            catalog
                .warnings
                .push(format!("改名证据原件缺失或已变化，已保留：{id}"));
            continue;
        }
        catalog.entries.push(RenameAbandonRecord {
            id: receipt.id,
            source: receipt.source,
            from: receipt.from,
            to: receipt.to,
            abandoned_at_ms: receipt.abandoned_at_ms,
            evidence_sha256: receipt.evidence_sha256,
            evidence_bytes: receipt.evidence_bytes,
            message: receipt.message,
        });
    }
    catalog.entries.sort_by(|a, b| {
        b.abandoned_at_ms
            .cmp(&a.abandoned_at_ms)
            .then(a.id.cmp(&b.id))
    });
    Ok(catalog)
}
