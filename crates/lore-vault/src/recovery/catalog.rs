//! On-demand inventory. A directory entry is only a hint. Look up opaque
//! selections anew under the same roots and match the exact bytes before
//! preview or export. No client-supplied value is used as a filesystem path.

use std::collections::HashMap;

use super::*;
use crate::paths::{CONTENT_DIR, LORE_DIR, clean_title, is_visible_entry, strip_md_extension};
use crate::{MutationEffect, MutationReceipt, VaultWriter, journal, ops};

#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub enum DraftState {
    Matching,
    Orphan,
    Changed,
    Unverified,
    Unknown,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub id: String,
    pub rel_path: String,
    pub state: DraftState,
    pub location: String,
    #[ts(type = "number | null")]
    pub saved_at_ms: Option<i64>,
    pub device_name: Option<String>,
}

#[derive(Debug, Default, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct DraftCatalog {
    pub entries: Vec<DraftEntry>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct DraftPreview {
    pub entry: DraftEntry,
    pub content: Option<String>,
    pub truncated: bool,
}

struct Candidate {
    path: PathBuf,
    kind: FileKind,
    rel: Option<String>,
}

// Cache the observation, not a classification. Two drafts at one location
// can have very different baselines.
enum Original {
    Present(SaveResult),
    Missing,
    Unverified,
}

type Originals = HashMap<PathBuf, Original>;

impl Candidate {
    fn locator(&self) -> String {
        sha256_hex(self.path.as_os_str().as_encoded_bytes())
    }

    fn load(
        self,
        scope: &WriteScope<'_>,
        originals: &mut Originals,
    ) -> Result<(DraftEntry, Option<Draft>), VaultError> {
        let path = &self.path;
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() {
            return Err(unknown(path));
        }
        let object = self.locator();
        let parsed = self
            .rel
            .as_ref()
            .and_then(|_| read_draft(path, self.kind).ok());
        let (draft, fingerprint) = match parsed {
            Some((draft, bytes)) => (Some(draft), sha256_hex(&bytes)),
            // Unknown records have no readable content and authorize nothing.
            // Do not read arbitrary files just to offer their location.
            None => (
                None,
                format!(
                    "unknown:{:?}:{}:{:?}",
                    lore_core::text::file_key(&meta),
                    meta.len(),
                    meta.modified().ok()
                ),
            ),
        };
        // The short prefix is only a lookup hint. Bind the remainder to the
        // *full* locator and record digest before exposing or exporting bytes.
        let proof = sha256_hex(format!("{}\0{object}\0{fingerprint}", scope.id).as_bytes());
        let id = format!("{}{}", &object[..16], &proof[..48]);
        let rel_path = self.rel.unwrap_or_else(|| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });
        let state = match draft.as_ref() {
            None => DraftState::Unknown,
            Some(draft) if draft.vault_id != scope.id => DraftState::Unverified,
            Some(draft) => {
                let slot = path.parent().expect("collected file");
                let original = originals
                    .entry(slot.to_owned())
                    .or_insert_with(|| observe(scope, &rel_path, slot));
                match original {
                    Original::Present(version) if *version == draft.baseline => {
                        DraftState::Matching
                    }
                    Original::Present(_) => DraftState::Changed,
                    Original::Missing => DraftState::Orphan,
                    Original::Unverified => DraftState::Unverified,
                }
            }
        };
        let entry = DraftEntry {
            id,
            rel_path,
            state,
            location: path.display().to_string(),
            saved_at_ms: draft.as_ref().map(|d| d.saved_at_ms),
            device_name: draft.as_ref().map(|d| d.device_name.clone()),
        };
        Ok((entry, draft))
    }
}

fn observe(scope: &WriteScope<'_>, rel: &str, slot: &Path) -> Original {
    if journal::guard(scope.data, &scope.root, scope.id, rel).is_err() {
        return Original::Unverified;
    }
    let Ok(target) = resolve_target(scope.data, &scope.root, scope.id, rel) else {
        return Original::Unverified;
    };
    if target.verify_kind(rel).is_err() || target.directory != slot {
        return Original::Unverified;
    }
    match fs::symlink_metadata(&target.disk_path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Original::Missing,
        Ok(meta) if meta.is_file() => lore_core::text::disk_version(&target.disk_path)
            .map_or(Original::Unverified, Original::Present),
        _ => Original::Unverified,
    }
}

#[derive(Default)]
struct Inventory {
    files: Vec<Candidate>,
    warnings: Vec<String>,
}

impl Inventory {
    // Walk even old or malformed subtrees. Symlinks and special files are
    // reported in place and never opened. A broken entry cannot hide siblings.
    fn collect(&mut self, base: &Path, components: &[String], book: Option<&str>) {
        let directory = match check_no_symlink(base, components) {
            Ok(path) => path,
            Err(error) => {
                self.warnings.push(error.to_string());
                return;
            }
        };
        let kind = if book.is_some() {
            FileKind::Chapter
        } else {
            FileKind::Document
        };
        let mut queue = vec![directory.clone()];
        while let Some(path) = queue.pop() {
            let entries = match fs::read_dir(&path) {
                Ok(entries) => entries,
                Err(e) if path == directory && e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => {
                    self.warnings
                        .push(format!("无法核对 {}：{e}", path.display()));
                    continue;
                }
            };
            for entry in entries {
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(e) => {
                        self.warnings.push(e.to_string());
                        continue;
                    }
                };
                let child = entry.path();
                match entry.file_type() {
                    Ok(t) if t.is_dir() => queue.push(child),
                    Ok(t) if t.is_file() => {
                        let rel = relative_name(&directory, &child, book);
                        self.files.push(Candidate {
                            path: child,
                            kind,
                            rel,
                        });
                    }
                    _ => self.warnings.push(unknown(&child).to_string()),
                }
            }
        }
    }

    fn scan(scope: &WriteScope<'_>) -> Result<Self, VaultError> {
        let mut inventory = Self::default();
        inventory.collect(scope.data, &["recovery".into(), scope.id.into()], None);
        for entry in fs::read_dir(&scope.root)? {
            let item = match entry {
                Ok(item) => item,
                Err(e) => {
                    inventory.warnings.push(e.to_string());
                    continue;
                }
            };
            let Some(book) = item
                .file_name()
                .to_str()
                .filter(|s| is_visible_entry(s))
                .map(str::to_owned)
            else {
                continue;
            };
            if item.file_type()?.is_dir() {
                // A missing or damaged book marker must not conceal the drafts.
                inventory.collect(
                    &item.path(),
                    &[LORE_DIR.into(), "recovery".into()],
                    Some(&book),
                );
            }
        }
        Ok(inventory)
    }
}

fn relative_name(directory: &Path, path: &Path, book: Option<&str>) -> Option<String> {
    let slot = path.parent()?.strip_prefix(directory).ok()?;
    let leaf = slot.file_name()?.to_str()?.strip_prefix('.')?;
    md_stem(leaf)?;
    let mut parts = Vec::new();
    if let Some(book) = book {
        parts.extend([book, CONTENT_DIR]);
    }
    for item in slot.parent()? {
        parts.push(item.to_str()?);
    }
    parts.push(leaf);
    let rel = parts.join("/");
    validate_rel(&rel).ok()?;
    Some(rel)
}

pub fn list_drafts(data: &Path, root: &Path, id: &str) -> Result<DraftCatalog, VaultError> {
    let writer = VaultWriter::new(data, root, id, &[]);
    let scope = writer.lock()?;
    let Inventory {
        files,
        mut warnings,
    } = Inventory::scan(&scope)?;
    if let Err(error) = crate::config::check_draft_roots(data) {
        warnings.push(error.to_string());
    }
    let mut entries = Vec::new();
    let mut originals = Originals::new();
    for file in files {
        match file.load(&scope, &mut originals) {
            Ok((entry, _)) => entries.push(entry),
            Err(error) => warnings.push(error.to_string()),
        }
    }
    entries.sort_by(|a, b| b.saved_at_ms.cmp(&a.saved_at_ms).then(a.id.cmp(&b.id)));
    Ok(DraftCatalog { entries, warnings })
}

struct Selected {
    path: PathBuf,
    kind: FileKind,
    entry: DraftEntry,
    draft: Option<Draft>,
}

fn select_file(scope: &WriteScope<'_>, id: &str) -> Result<Selected, VaultError> {
    if id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        for file in Inventory::scan(scope)?.files {
            if !file.locator().starts_with(&id[..16]) {
                continue;
            }
            let path = file.path.clone();
            let kind = file.kind;
            if let Ok((entry, draft)) = file.load(scope, &mut Originals::new())
                && entry.id == id
            {
                return Ok(Selected {
                    path,
                    kind,
                    entry,
                    draft,
                });
            }
        }
    }
    Err(VaultError::Conflict(
        "恢复记录已变化或不可读，请重新核对。".into(),
    ))
}

fn select(scope: &WriteScope<'_>, id: &str) -> Result<(DraftEntry, Option<Draft>), VaultError> {
    let selected = select_file(scope, id)?;
    Ok((selected.entry, selected.draft))
}

pub fn inspect_draft(
    data: &Path,
    root: &Path,
    vault_id: &str,
    id: &str,
) -> Result<DraftPreview, VaultError> {
    let writer = VaultWriter::new(data, root, vault_id, &[]);
    let scope = writer.lock()?;
    let (entry, draft) = select(&scope, id)?;
    let mut content = draft.map(|draft| draft.content);
    let mut truncated = false;
    if let Some(text) = &mut content
        && let Some((end, _)) = text.char_indices().nth(8192)
    {
        truncated = true;
        text.truncate(end);
    }
    Ok(DraftPreview {
        entry,
        content,
        truncated,
    })
}

pub(crate) fn save_draft_as(
    scope: &WriteScope<'_>,
    id: &str,
    title: &str,
) -> Result<MutationReceipt, VaultError> {
    let (entry, draft) = select(scope, id)?;
    let draft = draft.ok_or_else(|| unknown(Path::new(&entry.location)))?;
    let title = clean_title(&strip_md_extension(title), "文档")?;
    let rel = ops::publish_document(scope, None, &title, false, &draft.content)?;
    Ok(MutationReceipt::new(rel, MutationEffect::Exported))
}

/// Remove one parsed stale draft after explicit confirmation. Unknown,
/// foreign and matching records are retained; bytes are verified again under
/// a claim name so a concurrent replacement is never deleted.
pub(crate) fn discard_draft(
    scope: &WriteScope<'_>,
    id: &str,
    draft_rel_path: &str,
) -> Result<MutationReceipt, VaultError> {
    let Selected {
        path,
        kind,
        entry,
        draft,
    } = select_file(scope, id)?;
    if entry.rel_path != draft_rel_path {
        return Err(VaultError::Conflict(
            "恢复记录与原路径不符，已保留，请重新核对。".into(),
        ));
    }
    let draft =
        draft.ok_or_else(|| VaultError::Conflict("无法识别这份记录，原件已保留。".into()))?;
    if draft.vault_id != scope.id {
        return Err(VaultError::Conflict(
            "草稿归属待核对，已保留，不能在这里删除。".into(),
        ));
    }
    if !matches!(entry.state, DraftState::Orphan | DraftState::Changed) {
        return Err(VaultError::Conflict(
            "只有原稿已变化或找不到原稿的草稿可以在这里删除。".into(),
        ));
    }
    journal::guard(scope.data, &scope.root, scope.id, &entry.rel_path)?;
    let (_, before) = read_draft(&path, kind)?;
    let fingerprint = sha256_hex(&before);
    crate::migration::PathMove::sibling(path.clone(), &format!("{}.json", new_key()))?
        .claim_and_remove(|current| {
            let (_, bytes) = read_draft(current, kind).map_err(|error| match error {
                VaultError::UnsupportedFormat(_) => unknown(&path),
                other => other,
            })?;
            if sha256_hex(&bytes) != fingerprint {
                return Err(VaultError::Conflict(
                    "恢复记录已变化，已保留，请重新核对。".into(),
                ));
            }
            Ok(())
        })?;
    let recovery_root = match kind {
        FileKind::Chapter => {
            let book = entry
                .rel_path
                .split('/')
                .next()
                .ok_or_else(|| VaultError::InvalidPath(entry.rel_path.clone()))?;
            scope.root.join(book).join(LORE_DIR).join("recovery")
        }
        FileKind::Document => scope.data.join("recovery").join(scope.id),
    };
    let mut dir = path.parent();
    while let Some(current) = dir {
        if current == recovery_root || !current.starts_with(&recovery_root) {
            break;
        }
        if fs::remove_dir(current).is_err() {
            break;
        }
        dir = current.parent();
    }
    Ok(MutationReceipt::new(
        entry.rel_path,
        MutationEffect::Discarded,
    ))
}
