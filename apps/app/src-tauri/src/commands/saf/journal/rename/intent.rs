//! Immutable plan replicas. A missing or unreadable copy always blocks ordinary access.
//! Only explicit review may consult the surviving evidence, never an unsupported version.
use super::super::{
    publish_private,
    record::{RAW_LIMIT, copy_file},
};
use super::{
    CommandError, Destination, Observed, Plan, Record, center, directory, exists, io, key,
    sha256_hex, sync_dir, uncertain,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

const FORMAT: &str = "lore.saf.intent";
const VERSION: u32 = 2;
const SUFFIXES: [&str; 4] = ["json", "mirror", "publishing", "confirmed"];
pub(super) const LIMIT: usize = 2 * 1024 * 1024;

fn read_copy(path: &Path) -> Result<Vec<u8>, CommandError> {
    let mut raw = Vec::new();
    copy_file(path, &mut raw, LIMIT)?;
    Ok(raw)
}

fn publish_copy(path: &Path, raw: &[u8]) -> Result<(), CommandError> {
    publish_private(
        path,
        false,
        |writer| writer.write_all(raw).map_err(io),
        |tmp| {
            if read_copy(tmp)? != raw {
                return Err(io("本机副本回读不一致"));
            }
            Ok(())
        },
    )
}

pub(super) fn too_large() -> CommandError {
    io("操作计划超过 2 MiB，已停止处理")
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    format: String,
    version: u32,
    sha256: String,
    plan: T,
}

// The last file retired must remember which target was checked, even when a
// process death lost the original callback or cleanup already removed it.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Publication<T> {
    intent: T,
    identity: String,
    target_objects: String,
    destinations: Vec<Destination>,
}

fn encode(plan: &impl Serialize) -> Result<Vec<u8>, CommandError> {
    let bytes = serde_json::to_vec(&Envelope {
        format: FORMAT.into(),
        version: VERSION,
        sha256: sha256_hex(&serde_json::to_vec(plan).map_err(io)?),
        plan,
    })
    .map_err(io)?;
    if bytes.len() > LIMIT {
        return Err(too_large());
    }
    Ok(bytes)
}
fn decode<T: serde::de::DeserializeOwned + Serialize>(bytes: &[u8]) -> Result<T, CommandError> {
    if bytes.len() > LIMIT {
        return Err(uncertain());
    }
    let envelope: Envelope<T> = serde_json::from_slice(bytes).map_err(io)?;
    let plan = envelope.plan;
    // Canonical bytes also reject positional arrays, duplicate names and missing fields.
    if encode(&plan)? != bytes {
        return Err(uncertain());
    }
    Ok(plan)
}

fn read_intent(bytes: &[u8], tree_key: &str, publishing: bool) -> Result<Plan, CommandError> {
    let plan = if publishing {
        let Publication {
            mut intent,
            identity,
            target_objects,
            destinations,
        } = decode::<Publication<Plan>>(bytes)?;
        if intent.creating || !center::hash_key(&identity) || identity == intent.parent_identity {
            return Err(uncertain());
        }
        intent.confirmed = Some(identity);
        intent.target_objects = Some(target_objects);
        intent.destinations = destinations;
        intent
    } else {
        decode::<Plan>(bytes)?
    };
    plan.validate(tree_key)?;
    Ok(plan)
}

pub fn plan_slot(name: &str) -> Option<&str> {
    let (tree, suffix) = name.split_once('.')?;
    (center::hash_key(tree) && SUFFIXES.contains(&suffix)).then_some(tree)
}
pub fn raw_path(data: &Path, name: &str) -> Result<PathBuf, CommandError> {
    plan_slot(name).ok_or_else(uncertain)?;
    let dir = data.join("saf-rename");
    directory(&dir, false)?;
    Ok(dir.join(name))
}

#[derive(Serialize, Default, PartialEq, Clone)]
pub(super) struct Receipt([Option<String>; SUFFIXES.len()]);
impl Receipt {
    fn id(&self, tree: &str) -> String {
        let digest = sha256_hex(&serde_json::to_vec(self).expect("string array"));
        format!("{tree}/{digest}")
    }
    pub(super) fn publishing(&self) -> bool {
        self.0[2].is_some()
    }
    pub(super) fn has_callback(&self) -> bool {
        self.0[3].is_some()
    }
    fn raw_ids(&self, tree: &str) -> Vec<String> {
        self.0
            .iter()
            .zip(SUFFIXES)
            .filter_map(|(digest, suffix)| {
                let digest = digest.as_ref().filter(|s| center::hash_key(s))?;
                Some(format!("plan/{tree}.{suffix}/{digest}"))
            })
            .collect()
    }
}
struct Inspection {
    receipt: Receipt,
    plan: Option<Plan>,
}

#[derive(Deserialize)]
struct Header {
    format: String,
    version: u32,
    plan: Origin,
}

#[derive(Deserialize)]
struct Origin {
    tree: String,
    nonce: String,
}

// Persist an actual callback independently of the intent: after a timeout or kill
// there may be no callback, so its absence is never evidence of failure.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    identity: String,
    sha256: String,
}
fn confirmation(digest: &str, identity: &str) -> Result<Vec<u8>, CommandError> {
    if !center::hash_key(identity) {
        return Err(uncertain());
    }
    serde_json::to_vec(&Confirmation {
        identity: identity.into(),
        sha256: key(&format!("{digest}{identity}")),
    })
    .map_err(io)
}

fn inspect(data: &Path, tree: &str) -> Result<Option<Inspection>, CommandError> {
    let dir = data.join("saf-rename");
    directory(&dir, false)?;
    let mut receipt = Receipt::default();
    let mut valid: Option<Plan> = None;
    let mut conflict = false;
    let mut valid_digest: Option<String> = None;
    let mut origins = Vec::new();
    for (index, suffix) in SUFFIXES.iter().enumerate() {
        let path = dir.join(format!("{tree}.{suffix}"));
        if !exists(&path)? {
            continue;
        }
        let mut raw = Vec::new();
        let Ok((_, digest)) = copy_file(&path, &mut raw, LIMIT) else {
            receipt.0[index] = Some(
                copy_file(&path, std::io::sink(), RAW_LIMIT)
                    .map(|(_, digest)| digest)
                    .unwrap_or_else(|_| "unreadable".into()),
            );
            conflict = true;
            continue;
        };
        receipt.0[index] = Some(digest);
        if *suffix == "confirmed" {
            if let (Some(plan), Some(digest), Ok(proof)) = (
                &mut valid,
                &valid_digest,
                serde_json::from_slice::<Confirmation>(&raw),
            ) && confirmation(digest, &proof.identity).is_ok_and(|bytes| bytes == raw)
                && plan
                    .confirmed
                    .as_ref()
                    .is_none_or(|id| id == &proof.identity)
            {
                plan.confirmed = Some(proof.identity);
            } else {
                conflict = true;
            }
            continue;
        }
        let publishing = *suffix == "publishing";
        if !publishing && valid_digest == receipt.0[index] {
            continue;
        }
        match read_intent(&raw, tree, publishing) {
            Ok(plan) => {
                // The receipt binds each complete file. Compare only the embedded
                // intent across replicas and when verifying a provider callback.
                let base = if publishing {
                    Some(sha256_hex(&encode(&plan)?))
                } else {
                    receipt.0[index].clone()
                };
                if valid_digest.is_some() {
                    conflict |= valid_digest != base;
                }
                valid_digest = base;
                valid = Some(plan);
            }
            Err(_) => {
                // A parseable foreign contract, or a well-formed plan for a different tree,
                // is independent evidence. Never assume it is a damaged twin.
                if publishing {
                    conflict = true;
                } else if let Ok(header) = serde_json::from_slice::<Header>(&raw) {
                    conflict |= header.format != FORMAT
                        || header.version != VERSION
                        || key(&header.plan.tree) != tree;
                    origins.push(header.plan.nonce);
                } else if serde_json::from_slice::<serde::de::IgnoredAny>(&raw).is_ok() {
                    conflict = true;
                }
            }
        }
    }
    if receipt.0.iter().all(Option::is_none) {
        return Ok(None);
    }
    if let Some(plan) = &mut valid {
        plan.damaged = receipt.0[..2].iter().any(|digest| digest != &valid_digest);
        plan.receipt = receipt.clone();
        conflict |= origins.iter().any(|nonce| nonce != &plan.nonce);
    }
    Ok(Some(Inspection {
        receipt,
        plan: if conflict { None } else { valid },
    }))
}

pub fn load(data: &Path, tree: &str) -> Result<Option<Plan>, CommandError> {
    let Some(slot) = inspect(data, &key(tree))? else {
        return Ok(None);
    };
    slot.plan
        .filter(|p| !p.damaged)
        .map(Some)
        .ok_or_else(uncertain)
}

fn stale() -> CommandError {
    CommandError::new("stale", "操作计划已变化，请刷新记录后重新核对。")
}
pub fn selected(data: &Path, id: &str) -> Result<Plan, CommandError> {
    let (tree, _) = id
        .split_once('/')
        .filter(|(tree, digest)| center::hash_key(tree) && center::hash_key(digest))
        .ok_or_else(stale)?;
    let slot = inspect(data, tree)?
        .filter(|s| s.receipt.id(tree) == id)
        .ok_or_else(stale)?;
    slot.plan.ok_or_else(|| {
        CommandError::new(
            "operation-uncertain",
            "操作计划损坏、版本不支持或证据不一致。请先另存原件和稿件。书库仍暂停编辑。",
        )
    })
}

impl Plan {
    pub(super) fn persist(&mut self, data: &Path) -> Result<(), CommandError> {
        let dir = data.join("saf-rename");
        directory(&dir, true)?;
        let raw = encode(self)?;
        // Reject a near-limit plan before any provider call. All identities have
        // the same encoded width, so this reserves exactly the marker overhead.
        if !self.creating {
            encode(&Publication {
                intent: &*self,
                identity: self.identity.clone(),
                target_objects: self.source_objects.clone(),
                destinations: vec![
                    Destination {
                        identity: self.identity.clone(),
                        digest: self.identity.clone()
                    };
                    self.transfers.len()
                ],
            })?;
        }
        let digest = sha256_hex(&raw);
        let tree = key(&self.tree);
        let incomplete = |e: CommandError| {
            CommandError::new(
                "operation-uncertain",
                format!(
                    "计划未能完整落盘，未请求新建或改名。请在恢复中心核对。{}",
                    e.message
                ),
            )
        };
        for suffix in &SUFFIXES[..2] {
            publish_copy(&dir.join(format!("{tree}.{suffix}")), &raw).map_err(incomplete)?;
        }
        self.receipt = Receipt([Some(digest.clone()), Some(digest), None, None]);
        self.check_receipt(data).map_err(incomplete)
    }
    pub fn confirm(&mut self, data: &Path, identity: String) -> Result<(), CommandError> {
        self.check_receipt(data)?;
        let raw = confirmation(self.receipt.0[0].as_deref().ok_or_else(stale)?, &identity)?;
        let path = raw_path(data, &format!("{}.confirmed", key(&self.tree)))?;
        publish_copy(&path, &raw)?;
        self.receipt.0[3] = Some(sha256_hex(&raw));
        self.confirmed = Some(identity);
        self.check_receipt(data)
    }
    pub(super) fn check_receipt(&self, data: &Path) -> Result<(), CommandError> {
        if lore_vault::registered_tree_uri(data, &self.tree)?.vault_id != self.vault_id {
            return Err(uncertain());
        }
        let slot = inspect(data, &key(&self.tree))?.ok_or_else(stale)?;
        if self.receipt != slot.receipt || slot.plan.is_none() {
            return Err(stale());
        }
        Ok(())
    }
    pub(super) fn begin_publication(
        &mut self,
        data: &Path,
        actual: &Observed,
    ) -> Result<(), CommandError> {
        self.check_receipt(data)?;
        let identity = &actual.identity;
        if self.creating
            || actual.old.is_some()
            || actual.new.as_ref() != Some(&self.snapshot)
            || !center::hash_key(identity)
            || identity == &self.parent_identity
            || self.confirmed.as_ref().is_some_and(|id| id != identity)
        {
            return Err(uncertain());
        }
        let target_objects = actual.object_digest()?;
        let root = data.join("saf").join(key(&self.tree));
        let mut destinations = Vec::with_capacity(self.transfers.len());
        for t in &self.transfers {
            let tail = t.to[self.to.len()..].trim_start_matches('/');
            let object = actual.identities.get(tail).ok_or_else(uncertain)?;
            let record = Record::open(&root.join(key(&t.from)).join(&t.name))?;
            if record.digest != t.original {
                return Err(uncertain());
            }
            destinations.push(Destination {
                identity: object.clone(),
                digest: record.rebind(object)?.migrated_digest(&t.to)?,
            });
        }
        let raw = encode(&Publication {
            intent: &*self,
            identity: identity.clone(),
            target_objects: target_objects.clone(),
            destinations: destinations.clone(),
        })?;
        let marker = raw_path(data, &format!("{}.publishing", key(&self.tree)))?;
        publish_copy(&marker, &raw)?;
        self.receipt.0[2] = Some(sha256_hex(&raw));
        self.confirmed = Some(identity.clone());
        self.target_objects = Some(target_objects);
        self.destinations = destinations;
        self.check_receipt(data)
    }
    pub(super) fn finish(&self, data: &Path) -> Result<(), CommandError> {
        self.check_receipt(data)?;
        let tree = key(&self.tree);
        let dir = data.join("saf-rename");
        let replicas = sha256_hex(&encode(self)?);
        // Preserve a broken replica byte-for-byte before retiring it. Always retire the
        // last intact replica last, so interruption never strands just a corrupt intent.
        let mut files: Vec<_> = SUFFIXES
            .iter()
            .zip(&self.receipt.0)
            .filter_map(|(suffix, expected)| Some((*suffix, expected.as_ref()?)))
            .collect();
        files.sort_by_key(|(suffix, digest)| (*suffix == "publishing", *digest == &replicas));
        for (suffix, digest) in files {
            let path = dir.join(format!("{tree}.{suffix}"));
            let raw = read_copy(&path)?;
            if sha256_hex(&raw) != *digest {
                return Err(stale());
            }
            if matches!(suffix, "json" | "mirror") && *digest != replicas {
                let kept = dir.join(format!("damaged-plan-{digest}.bin"));
                if !exists(&kept)? {
                    publish_copy(&kept, &raw)?;
                }
                if read_copy(&kept)? != raw {
                    return Err(io("损坏计划保留副本冲突，已停止收尾"));
                }
                sync_dir(&dir)?;
            }
            fs::remove_file(path).map_err(io)?;
            sync_dir(&dir)?;
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub(super) id: String,
    tree: String,
    pub(super) kind: &'static str,
    from: String,
    to: String,
    protected: Vec<String>,
    publishing: bool,
    pub(super) raw_ids: Vec<String>,
}
pub fn pending(data: &Path) -> Result<Vec<Pending>, CommandError> {
    let dir = data.join("saf-rename");
    directory(&dir, false)?;
    if !exists(&dir)? {
        return Ok(vec![]);
    }
    let mut keys = BTreeSet::new();
    for file in fs::read_dir(&dir).map_err(io)? {
        if let Some(key) = file.map_err(io)?.file_name().to_str().and_then(plan_slot) {
            keys.insert(key.to_owned());
        }
    }
    let mut result = vec![];
    for tree in keys {
        let Some(Inspection { receipt, plan }) = inspect(data, &tree)? else {
            continue;
        };
        let mut row = Pending {
            id: receipt.id(&tree),
            tree: format!("书库标识 {}", &tree[..12]),
            kind: "damaged",
            from: String::new(),
            to: String::new(),
            protected: vec![],
            publishing: receipt.publishing(),
            raw_ids: vec![],
        };
        if let Some(p) = plan {
            if !p.damaged {
                row.kind = if !p.creating {
                    "rename"
                } else if p.snapshot[""] == "dir" {
                    "directory"
                } else {
                    "document"
                };
            }
            row.tree = p.tree;
            row.from = p.from;
            row.to = p.to;
            row.protected = p
                .transfers
                .iter()
                .map(|t| {
                    format!(
                        "{} · {}",
                        t.from,
                        if t.name == "draft.lore" {
                            "编辑草稿"
                        } else {
                            "未完成写入"
                        }
                    )
                })
                .collect();
        }
        if row.kind == "damaged" {
            row.raw_ids = receipt.raw_ids(&tree);
        }
        result.push(row);
    }
    Ok(result)
}
