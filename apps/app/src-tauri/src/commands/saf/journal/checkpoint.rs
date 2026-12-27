//! Only a receipt for a particular record can authorize replacing or clearing it.
use super::{CommandError, Journal, PreparedSave, Record, center};
use lore_core::SaveResult;
use lore_vault::{FileKind, RecoveryInfo};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointRevision {
    pub draft: Option<String>,
    pub pending: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../../packages/host/src/generated/")]
pub struct CheckpointRead {
    // RecoveryInfo is exported from the independent lore-vault crate.
    #[ts(type = r#"import("./RecoveryInfo").RecoveryInfo | null"#)]
    pub info: Option<RecoveryInfo>,
    pub warning: Option<String>,
    pub revision: CheckpointRevision,
}

// A foreground check may observe a different object while the dirty editor
// still needs to checkpoint its text. Keep one private-draft authority until
// the next successful read. Save and clear always require the current object.
#[derive(Clone)]
struct Authority {
    vault_id: String,
    kind: FileKind,
    identity: String,
    revision: CheckpointRevision,
    baseline: SaveResult,
}

#[derive(Clone)]
pub(in crate::commands::saf) struct Opened {
    kind: FileKind,
    identity: String,
    version: SaveResult,
    // The latest accepted editor baseline, independent of later foreground
    // reads and of the older receipt that may still be cleared after a save.
    accepted: String,
    authorized: Option<Authority>,
}

impl Opened {
    pub fn new(kind: FileKind, identity: String, version: SaveResult) -> Self {
        Self {
            kind,
            identity,
            accepted: version.hash.clone(),
            version,
            authorized: None,
        }
    }

    pub fn refresh(&mut self, kind: FileKind, identity: String, version: SaveResult) {
        if kind != self.kind || identity != self.identity {
            self.accepted.clone_from(&version.hash);
        }
        self.kind = kind;
        self.identity = identity;
        self.version = version;
    }

    pub fn current_version(&self) -> &SaveResult {
        &self.version
    }

    pub fn committed(&mut self, version: &SaveResult) {
        self.accepted.clone_from(&version.hash);
        self.version.clone_from(version);
    }

    pub fn current_kind(&self, identity: &str) -> Result<FileKind, CommandError> {
        (self.identity == identity)
            .then_some(self.kind)
            .ok_or_else(|| CommandError::new("conflict", "文件身份已变化，请重新打开。"))
    }

    pub fn observe(
        &mut self,
        source: &Journal,
        revision: CheckpointRevision,
        baseline: &SaveResult,
    ) {
        if self.kind == source.kind && self.identity == source.identity && &self.version == baseline
        {
            self.accepted.clone_from(&baseline.hash);
        }
        self.authorized = Some(Authority {
            vault_id: source.registration.vault_id.clone(),
            kind: source.kind,
            identity: source.identity.clone(),
            revision,
            baseline: baseline.clone(),
        });
    }

    fn authority(
        &self,
        vault_id: &str,
        identity: &str,
        revision: &CheckpointRevision,
    ) -> Result<&Authority, CommandError> {
        self.authorized
            .as_ref()
            .filter(|a| a.vault_id == vault_id && a.identity == identity && &a.revision == revision)
            .ok_or_else(conflict)
    }

    pub fn draft_kind(
        &self,
        vault_id: &str,
        identity: &str,
        revision: &CheckpointRevision,
        baseline: &SaveResult,
    ) -> Result<FileKind, CommandError> {
        let a = self.authority(vault_id, identity, revision)?;
        // A provider commit can advance the current baseline while this editor
        // is still draining writes for its previously receipted draft.
        if &a.baseline != baseline
            && (self.current_kind(identity)? != a.kind || &self.version != baseline)
        {
            return Err(conflict());
        }
        Ok(a.kind)
    }

    pub fn clear_source(
        &self,
        vault_id: &str,
        identity: &str,
        revision: &CheckpointRevision,
    ) -> Result<(FileKind, &SaveResult), CommandError> {
        let a = self.authority(vault_id, identity, revision)?;
        if self.current_kind(identity)? != a.kind {
            return Err(conflict());
        }
        Ok((a.kind, &a.baseline))
    }

    pub fn authorize_save(
        &self,
        request: &PreparedSave<'_>,
        overwrite: bool,
    ) -> Result<(), CommandError> {
        let source = request.journal;
        let issued = self.authorized.as_ref().filter(|a| {
            a.vault_id == source.registration.vault_id
                && a.identity == source.identity
                && a.kind == source.kind
        });
        if self.current_kind(&source.identity)? != source.kind
            || (self.version.hash != source.baseline
                && (issued.is_none() || self.accepted != source.baseline))
            || (!overwrite
                && request.pending.is_some()
                && issued.is_none_or(|a| a.revision.pending != request.pending))
        {
            return Err(conflict());
        }
        Ok(())
    }
}

pub(in crate::commands::saf) fn conflict() -> CommandError {
    CommandError::new(
        "conflict",
        "恢复记录已变化，已保留原件。请在本机恢复中心核对。",
    )
}

impl CheckpointRevision {
    fn validate(&self) -> Result<(), CommandError> {
        if [&self.draft, &self.pending]
            .into_iter()
            .flatten()
            .any(|key| !center::hash_key(key))
        {
            return Err(conflict());
        }
        Ok(())
    }
}

impl Journal {
    pub(super) fn matches(&self, record: &Record) -> bool {
        record.kind == self.kind.as_str()
            && record.matches(&self.registration.vault_id, &self.identity, &self.baseline)
    }

    pub(in crate::commands::saf) fn read_checkpoint(&self) -> Result<CheckpointRead, CommandError> {
        let draft = self.load("draft.lore")?;
        let pending = self.load("pending.lore")?;
        let revision = CheckpointRevision {
            draft: draft.as_ref().map(|r| r.digest.clone()),
            pending: pending.as_ref().map(|r| r.digest.clone()),
        };
        let warning = [&draft, &pending].into_iter().flatten().any(|r| !self.matches(r))
            .then(|| "存在旧版检查点、未完成写入或与当前正文不匹配的草稿，已保留原件。请在本机恢复中心核对并另存。".into());
        let current = match (
            draft.filter(|r| self.matches(r)),
            pending.filter(|r| self.matches(r)),
        ) {
            (Some(d), Some(p)) if p.is_prior(&d) => Some(p),
            (Some(d), _) => Some(d),
            (None, p) => p,
        };
        let info = current
            .map(|record| record.log())
            .transpose()?
            .map(|log| RecoveryInfo {
                from_other_device: log.device_id != self.registration.device_id,
                log,
                stale: false,
            });
        Ok(CheckpointRead {
            info,
            warning,
            revision,
        })
    }

    pub(in crate::commands::saf) fn write_checkpoint(
        &self,
        revision: &CheckpointRevision,
        content: &str,
        preserve: bool,
    ) -> Result<CheckpointRevision, CommandError> {
        revision.validate()?;
        let previous = self.load("draft.lore")?;
        if previous.as_ref().map(|r| &r.digest) != revision.draft.as_ref() {
            return Err(conflict());
        }
        self.check_dir(true)?;
        if let Some(d) = &previous
            && (preserve || !self.matches(d))
        {
            // An editor can replace an unbound slot only after its exact bytes
            // have been published and verified in the offline recovery center.
            d.archive()?;
        }
        let draft = Record::create(
            self,
            "draft.lore",
            content,
            None,
            None,
            revision.draft.as_deref(),
        )?;
        Ok(CheckpointRevision {
            draft: Some(draft.digest),
            // Saves own pending.lore. A draft write, even if concurrent with a
            // save, may never confer permission to clear a new pending record.
            pending: revision.pending.clone(),
        })
    }

    pub(in crate::commands::saf) fn clear_checkpoint(
        &self,
        revision: &CheckpointRevision,
    ) -> Result<bool, CommandError> {
        revision.validate()?;
        let draft = self.load("draft.lore")?;
        let pending = self.load("pending.lore")?;
        // A successfully committed save may already have retired its pending
        // record. Its absence does not invalidate a separately receipted draft.
        for (record, expected) in [(&draft, &revision.draft), (&pending, &revision.pending)] {
            if let Some(r) = record {
                if expected.as_ref() != Some(&r.digest) || !self.matches(r) {
                    return Err(conflict());
                }
                r.verify()?;
            }
        }
        if let Some(p) = &pending {
            p.archive()?;
            self.remove(p)?;
        }
        if let Some(d) = &draft {
            self.remove(d)?;
        }
        Ok(pending.is_some() || draft.is_some())
    }
}
