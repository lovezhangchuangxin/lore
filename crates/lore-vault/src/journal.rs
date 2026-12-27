//! Crash recovery for same-parent renames spanning several locations.
//!
//! The immutable intent describes the original bytes, including absent data
//! slots. Each move consumes one prefix element. An interrupted rollback has
//! exactly the same shape as a shorter interrupted rename. An explicit review
//! may acknowledge either terminal state or undo a verified partial prefix.
//! It never replays the original request or writes a book marker.

mod abandon;
mod evidence;
mod intent;
#[cfg(test)]
mod tests;

use std::fs;
use std::path::{Path, PathBuf};

use lore_core::text::sha256_hex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::VaultError;
use crate::config::registered_device;
use crate::migration::{PathMove, move_path};
use crate::paths::snapshot;
use crate::paths::{LORE_DIR, canonical_root, check_no_symlink, overlaps, validate_rel};
use crate::recovery::rename_slots;
pub use abandon::{
    RenameAbandonCatalog, RenameAbandonOffer, RenameAbandonReceipt, RenameAbandonRecord,
};
use evidence::{BookUpdate, Side, side};
use intent::{Intent, sync_directory};

type Result<T> = std::result::Result<T, VaultError>;

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct PendingRename {
    pub from: Option<String>,
    pub to: Option<String>,
    // Present only when the current evidence permits the described action.
    pub token: Option<String>,
    pub message: String,
    // Only offered when the attributed plan/preparation cannot be reconciled.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub abandon: Option<RenameAbandonOffer>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RenameResolution {
    pub rel_path: String,
    pub warning: Option<String>,
}

struct Scope<'a> {
    data: &'a Path,
    root: &'a Path,
    id: &'a str,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    addresses: String,
    original: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    nonce: String,
    root: PathBuf,
    vault_id: String,
    from: String,
    to: String,
    directory: bool,
    proofs: Vec<Proof>,
    marker: Option<BookUpdate>,
    content_marker: Option<String>,
}

struct Observation {
    steps: Vec<PathMove>,
    moved: usize,
    committed: bool,
}

fn changed(path: &Path) -> VaultError {
    VaultError::Conflict(format!("位置、内容或类型已变化，请核对 {}", path.display()))
}

fn unconfirmed(error: VaultError) -> VaultError {
    VaultError::Unconfirmed(format!("改名结果待核对，请勿重复操作。{error}"))
}

fn relative(root: &Path, path: &Path) -> Result<String> {
    path.strip_prefix(root)
        .ok()
        .and_then(Path::to_str)
        .map(|s| s.replace(std::path::MAIN_SEPARATOR, "/"))
        .ok_or_else(|| VaultError::InvalidPath(path.display().to_string()))
}

fn addresses(item: &PathMove) -> String {
    let mut bytes = item.from.as_os_str().as_encoded_bytes().to_vec();
    bytes.push(0);
    bytes.extend(item.to.as_os_str().as_encoded_bytes());
    sha256_hex(&bytes)
}

impl Plan {
    fn valid(&self, scope: &Scope<'_>) -> bool {
        self.root == scope.root
            && self.vault_id == scope.id
            && uuid::Uuid::parse_str(&self.nonce).is_ok()
            && self.from != self.to
            && validate_rel(&self.from).is_ok()
            && validate_rel(&self.to).is_ok()
            && Path::new(&self.from).parent() == Path::new(&self.to).parent()
            && (self.marker.is_none() || (self.directory && !self.from.contains('/')))
            && self.proofs.last().is_some_and(|p| p.original.is_some())
    }

    /// Re-derive every permitted path from validated visible names. No private
    /// filesystem path is ever read from the plan and used as a move target.
    fn locations(&self, scope: &Scope<'_>) -> Result<Vec<PathMove>> {
        let from = validate_rel(&self.from)?;
        let to = validate_rel(&self.to)?;
        if self.content_marker != crate::ops::content_marker(scope.root, &from)? {
            return Err(changed(
                &scope.root.join(&from[0]).join(LORE_DIR).join("book.json"),
            ));
        }
        let mut locations = rename_slots(
            scope.data,
            scope.root,
            scope.id,
            &from,
            to.last().expect("validated"),
            self.directory,
        )?;
        locations.push(PathMove {
            from: check_no_symlink(scope.root, &from)?,
            to: check_no_symlink(scope.root, &to)?,
        });
        Ok(locations)
    }

    fn prepare(
        scope: &Scope<'_>,
        moves: &[PathMove],
        book: bool,
    ) -> Result<(Self, Option<String>)> {
        let entry = moves.last().expect("rename includes the visible entry");
        let from = relative(scope.root, &entry.from)?;
        let to = relative(scope.root, &entry.to)?;
        // Refuse before the first move if a parent cannot participate in
        // durable publication. A write-only directory can still allow rename.
        for item in moves {
            sync_directory(item.from.parent().expect("sibling"))?;
        }
        let (marker, text) = if book {
            if !crate::has_book_marker(&entry.from) {
                return Err(changed(&entry.from));
            }
            sync_directory(&entry.from.join(LORE_DIR))?;
            let (update, text) = BookUpdate::prepare(&entry.from, &to)?;
            (Some(update), Some(text))
        } else {
            (None, None)
        };
        let mut plan = Plan {
            nonce: uuid::Uuid::new_v4().to_string(),
            root: scope.root.to_owned(),
            vault_id: scope.id.to_owned(),
            content_marker: crate::ops::content_marker(scope.root, &validate_rel(&from)?)?,
            from,
            to,
            directory: fs::symlink_metadata(&entry.from)?.is_dir(),
            proofs: Vec::new(),
            marker,
        };
        let mut expected = moves.iter();
        for item in plan.locations(scope)? {
            let original = match side(&item)? {
                None => None,
                Some(Side::Old) if expected.next() == Some(&item) => {
                    Some(snapshot(&item.from, book && item.from == entry.from)?)
                }
                _ => return Err(changed(&item.from)),
            };
            plan.proofs.push(Proof {
                addresses: addresses(&item),
                original,
            });
        }
        if expected.next().is_some() || !plan.valid(scope) {
            return Err(changed(&entry.from));
        }
        Ok((plan, text))
    }
}

impl Intent {
    fn inspect(&self, scope: &Scope<'_>) -> Result<Observation> {
        let plan = &self.plan;
        let locations = plan.locations(scope)?;
        if locations.len() != plan.proofs.len() {
            return Err(changed(&scope.slot()));
        }
        let mut steps = Vec::new();
        let mut moved = 0;
        for (index, (item, proof)) in locations.into_iter().zip(&plan.proofs).enumerate() {
            let position = side(&item)?;
            if addresses(&item) != proof.addresses || position.is_some() != proof.original.is_some()
            {
                return Err(changed(&item.from));
            }
            let Some(original) = &proof.original else {
                continue;
            };
            let path = if position == Some(Side::New) {
                if moved != steps.len() {
                    return Err(changed(&item.to));
                }
                moved += 1;
                &item.to
            } else {
                &item.from
            };
            let book = plan.marker.is_some() && index + 1 == plan.proofs.len();
            if &snapshot(path, book)? != original {
                return Err(changed(path));
            }
            steps.push(item);
        }
        let entry = steps.last().expect("validated plan includes the entry");
        let renamed = moved == steps.len();
        let committed = match &plan.marker {
            Some(marker) => {
                marker.committed(if renamed { &entry.to } else { &entry.from }, renamed)?
            }
            None => renamed,
        };
        if !self.allowed(moved, committed) {
            return Err(changed(&scope.slot()));
        }
        self.verify(scope)?;
        Ok(Observation {
            steps,
            moved,
            committed,
        })
    }

    fn execute(&self, scope: &Scope<'_>, text: Option<&str>, completed: &mut usize) -> Result<()> {
        loop {
            let state = self.inspect(scope)?;
            if state.moved != *completed {
                return Err(changed(&scope.slot()));
            }
            let Some(item) = state.steps.get(*completed) else {
                if !state.committed {
                    let book = &state.steps.last().expect("visible entry").to;
                    let marker = self.plan.marker.as_ref().expect("book marker pending");
                    #[cfg(test)]
                    tests::boundary("before-marker", 0)?;
                    marker.apply(book, text.expect("prepared marker"))?;
                    #[cfg(test)]
                    tests::boundary("after-marker", 0)?;
                    sync_directory(&book.join(LORE_DIR))?;
                    if !self.inspect(scope)?.committed {
                        return Err(changed(book));
                    }
                }
                return Ok(());
            };
            #[cfg(test)]
            tests::boundary("before-move", *completed)?;
            move_path(&item.from, &item.to)?;
            *completed += 1;
            #[cfg(test)]
            tests::boundary("after-move", *completed)?;
            sync_directory(item.to.parent().expect("sibling"))?;
        }
    }

    /// Both callers have just verified the complete prefix under the write
    /// lock. Verify again after each undo, including the final original state.
    fn rollback(&self, scope: &Scope<'_>, original: &Observation) -> Result<()> {
        if original.committed {
            return Err(changed(&scope.slot()));
        }
        for count in (1..=original.moved).rev() {
            let item = &original.steps[count - 1];
            #[cfg(test)]
            tests::boundary("before-undo", count)?;
            move_path(&item.to, &item.from)?;
            #[cfg(test)]
            tests::boundary("after-undo", count)?;
            sync_directory(item.from.parent().expect("sibling"))?;
            let state = self.inspect(scope)?;
            if state.committed || state.moved != count - 1 {
                return Err(changed(&scope.slot()));
            }
        }
        Ok(())
    }

    fn finish(self, scope: &Scope<'_>) -> Option<String> {
        self.retire(scope)
            .err()
            .map(|error| format!("改名状态已核实，计划收尾失败，请再次核对。{error}"))
    }
}

/// Entry point for the writer, under its mutation lock. A lone same-parent move
/// without a marker has only one filesystem commit and needs no intent.
pub(crate) fn apply(
    data: &Path,
    root: &Path,
    id: &str,
    moves: &[PathMove],
    is_book: bool,
    verify_source: impl FnOnce() -> Result<String>,
) -> Result<Option<String>> {
    if let [entry] = moves
        && !is_book
    {
        let original = verify_source()?;
        move_path(&entry.from, &entry.to)?;
        if snapshot(&entry.to, false).map_err(unconfirmed)? != original {
            return Err(unconfirmed(changed(&entry.to)));
        }
        return Ok(None);
    }
    let scope = Scope { data, root, id };
    let (plan, text) = Plan::prepare(&scope, moves, is_book)?;
    verify_source()?;
    let intent = scope.publish(plan)?;
    let mut completed = 0;
    let Err(error) = intent.execute(&scope, text.as_deref(), &mut completed) else {
        return Ok(intent.finish(&scope));
    };
    let state = intent.inspect(&scope).map_err(unconfirmed)?;
    if state.moved != completed {
        return Err(unconfirmed(changed(&scope.slot())));
    }
    if state.committed {
        return Ok(Some(format!("已确认新名，计划仍保留，请核对。{error}")));
    }
    intent.rollback(&scope, &state).map_err(unconfirmed)?;
    if let Some(warning) = intent.finish(&scope) {
        return Err(VaultError::Conflict(format!("{error}。{warning}")));
    }
    Err(error)
}

pub(crate) fn has_plan(data: &Path, root: &Path, id: &str) -> Result<bool> {
    Ok(Scope { data, root, id }.load()?.is_some())
}

/// Called by every path mutation under the same lock. Reading the slot does
/// not traverse the manuscript or hash drafts on ordinary saves.
pub(crate) fn guard(data: &Path, root: &Path, id: &str, rel: &str) -> Result<()> {
    let scope = Scope { data, root, id };
    if let Some(intent) = scope
        .load()
        .map_err(|e| VaultError::Conflict(format!("无法核实改名计划，已暂停书库写入。{e}")))?
        && (overlaps(&intent.plan.from, rel) || overlaps(&intent.plan.to, rel))
    {
        return Err(VaultError::Conflict(format!(
            "此处有未核实的改名，请先核对 {} → {}",
            intent.plan.from, intent.plan.to
        )));
    }
    Ok(())
}

pub(crate) fn guard_unregistered(data: &Path, root: &Path) -> Result<()> {
    intent::require_no_intents(data).map_err(|error| {
        VaultError::Conflict(format!(
            "无法确认改名计划归属，已暂停写入 {}。{error}",
            root.display()
        ))
    })
}

/// Read-only, including on startup. Missing or damaged evidence isolates the
/// vault and cannot produce a token that would authorize recovery.
pub fn pending_rename(data: &Path, root: &Path, id: &str) -> Result<Option<PendingRename>> {
    let _guard = crate::mutation_lock();
    let root = canonical_root(root)?;
    registered_device(data, &root, id)?;
    let scope = Scope {
        data,
        root: &root,
        id,
    };
    let intent = match scope.load() {
        Ok(None) => return Ok(None),
        Ok(Some(intent)) => intent,
        Err(error) => {
            let abandon = abandon::damaged_candidate(&scope, &error)
                .ok()
                .flatten()
                .map(|candidate| RenameAbandonOffer {
                    token: candidate.token,
                    message: candidate.message,
                });
            return Ok(Some(PendingRename {
                from: None,
                to: None,
                token: None,
                message: format!("无法核实改名计划，已暂停本书库写入。{error}"),
                abandon,
            }));
        }
    };
    let (token, message, abandon) = match intent.inspect(&scope) {
        Ok(state) => {
            let message = if state.committed {
                "正文和关联数据已在新名下。确认后保留新名并结束计划。"
            } else if state.moved == 0 {
                "原名和关联数据完整。确认后保留原名并结束计划。"
            } else {
                "改名只完成了部分步骤。确认后将核实过的条目退回原名并结束计划。"
            };
            (
                Some(intent.token(state.moved, state.committed)),
                message.to_string(),
                None,
            )
        }
        Err(error) => {
            let candidate = abandon::valid_candidate(&scope, &intent);
            (
                None,
                format!("无法确认改名结果，已保留计划。请先另存稿件并核对新旧位置。{error}"),
                Some(RenameAbandonOffer {
                    token: candidate.token,
                    message: candidate.message,
                }),
            )
        }
    };
    Ok(Some(PendingRename {
        from: Some(intent.plan.from),
        to: Some(intent.plan.to),
        token,
        message,
        abandon,
    }))
}

/// Explicitly retire an attributed plan/preparation that cannot continue.
/// Manuscripts and drafts stay exactly where they are; original plan bytes
/// are archived first and listed as evidence in the recovery center.
pub fn abandon_rename(
    data: &Path,
    root: &Path,
    id: &str,
    token: &str,
) -> Result<RenameAbandonReceipt> {
    let _guard = crate::mutation_lock();
    let root = canonical_root(root)?;
    registered_device(data, &root, id)?;
    let scope = Scope {
        data,
        root: &root,
        id,
    };
    let candidate = match scope.load() {
        Ok(Some(intent)) => match intent.inspect(&scope) {
            Ok(_) => {
                return Err(VaultError::Conflict(
                    "改名结果仍可按计划核对，请先使用核对流程。".into(),
                ));
            }
            Err(_) => abandon::valid_candidate(&scope, &intent),
        },
        Ok(None) => {
            return Err(VaultError::Conflict("没有待放弃的改名计划。".into()));
        }
        Err(error) => abandon::damaged_candidate(&scope, &error)?.ok_or_else(|| {
            VaultError::Conflict(format!(
                "改名记录无法归属或包含无法识别的内容，已保留原件。{error}"
            ))
        })?,
    };
    if token.is_empty() || candidate.token != token {
        return Err(VaultError::Conflict(
            "放弃凭据已过期，请重新核对改名状态。".into(),
        ));
    }
    abandon::abandon(&scope, &candidate)
}

/// Read-only evidence history for abandoned plans/preparations.
pub fn list_rename_abandons(data: &Path, root: &Path, id: &str) -> Result<RenameAbandonCatalog> {
    let _guard = crate::mutation_lock();
    let root = canonical_root(root)?;
    registered_device(data, &root, id)?;
    let scope = Scope {
        data,
        root: &root,
        id,
    };
    abandon::list(&scope)
}

pub fn reconcile_rename(
    data: &Path,
    root: &Path,
    id: &str,
    token: &str,
    open_paths: &[String],
) -> Result<RenameResolution> {
    let _guard = crate::mutation_lock();
    let root = canonical_root(root)?;
    registered_device(data, &root, id)?;
    let scope = Scope {
        data,
        root: &root,
        id,
    };
    let intent = scope.load()?.ok_or_else(|| changed(&scope.slot()))?;
    crate::require_closed(open_paths, &intent.plan.from)?;
    crate::require_closed(open_paths, &intent.plan.to)?;
    let state = intent.inspect(&scope)?;
    if intent.token(state.moved, state.committed) != token {
        return Err(VaultError::Conflict(
            "核对凭据已过期，请重新检查改名状态。".into(),
        ));
    }
    let rel_path = if state.committed {
        intent.plan.to.clone()
    } else {
        intent.rollback(&scope, &state).map_err(unconfirmed)?;
        if state.moved == state.steps.len() {
            // Only a book waiting for its marker can need a public entry undone.
            let entry = state.steps.last().expect("visible entry");
            if !entry.to.exists() {
                crate::ops::note_entry(crate::SelfWrite::Removed(&entry.to));
            }
            crate::ops::note_entry(crate::SelfWrite::Directory(&entry.from));
        }
        intent.plan.from.clone()
    };
    Ok(RenameResolution {
        rel_path,
        warning: intent.finish(&scope),
    })
}
