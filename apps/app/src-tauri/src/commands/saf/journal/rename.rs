//! One durable intent per tree. Recovery observes the provider, never replays a mutation.
mod intent;
#[cfg(test)]
mod tests;

use super::{CommandError, Record, center, directory, exists, io, sync_dir, validate};
pub use intent::{Pending, load, pending, plan_slot, raw_path, selected};
use lore_core::text::sha256_hex;
use lore_vault::{registered_tree_uri, validate_rel};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

// Relative to the renamed entry, including hidden files, attachments and empty directories.
pub type Snapshot = BTreeMap<String, String>;
const ACTIVE: [&str; 2] = ["draft.lore", "pending.lore"];

fn valid_snapshot(entries: &Snapshot) -> bool {
    entries.contains_key("")
        && entries.iter().all(|(path, value)| {
            (value == "dir" || center::hash_key(value))
                && (path.is_empty()
                    || (component(leaf(path))
                        && !path.starts_with('/')
                        && entries.get(parent(path)).is_some_and(|kind| kind == "dir")))
        })
}

// Callback receipts always identify a raw URI. Only directories use that same
// ID inside a snapshot. Files use the editor ID, including the book marker.
pub fn valid_objects(root: &str, entries: &Snapshot, identities: &Snapshot) -> bool {
    let mut seen = BTreeSet::new();
    center::hash_key(root)
        && valid_snapshot(entries)
        && entries.keys().eq(identities.keys())
        && (entries[""] != "dir" || identities[""] == root)
        && identities
            .values()
            .all(|id| center::hash_key(id) && seen.insert(id))
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Observed {
    pub old: Option<Snapshot>,
    pub new: Option<Snapshot>,
    pub names: BTreeSet<String>,
    // The provider object can change on rename. Compare this only for the same position.
    pub identity: String,
    pub parent_identity: String,
    pub identities: Snapshot,
}

impl Observed {
    // Empty paths identify the root. Only compare descendants at the same
    // position: a provider may issue new object IDs on a directory rename.
    fn object_digest(&self) -> Result<String, CommandError> {
        let entries = self.old.as_ref().or(self.new.as_ref());
        let same_paths = match entries {
            None => self.identities.is_empty(),
            Some(entries) => valid_objects(&self.identity, entries, &self.identities),
        };
        if !same_paths
            || self
                .identities
                .values()
                .any(|id| id == &self.parent_identity)
        {
            return Err(uncertain());
        }
        Ok(sha256_hex(
            &serde_json::to_vec(&self.identities).map_err(io)?,
        ))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer {
    from: String,
    to: String,
    name: String,
    original: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Destination {
    identity: String,
    digest: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    nonce: String,
    vault_id: String,
    identity: String,
    source_objects: String,
    parent_identity: String,
    siblings: BTreeSet<String>,
    pub creating: bool,
    pub tree: String,
    pub from: String,
    pub to: String,
    snapshot: Snapshot,
    transfers: Vec<Transfer>,
    // The receipt pins both immutable replicas, the callback and publication marker.
    #[serde(skip)]
    receipt: intent::Receipt,
    // Pinned by the provider's callback or, if that never arrived, the two
    // agreeing observations that precede publication of the first local copy.
    #[serde(skip)]
    confirmed: Option<String>,
    #[serde(skip)]
    target_objects: Option<String>,
    #[serde(skip)]
    destinations: Vec<Destination>,
    #[serde(skip)]
    pub damaged: bool,
}

pub fn uncertain() -> CommandError {
    CommandError::new(
        "operation-uncertain",
        "文件操作未核实。请在本机恢复中心核对位置，勿重复操作。",
    )
}
fn key(s: &str) -> String {
    sha256_hex(s.as_bytes())
}
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}
fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap()
}
fn under(path: &str, parent: &str) -> bool {
    path == parent
        || path
            .strip_prefix(parent)
            .is_some_and(|tail| tail.starts_with('/'))
}
fn component(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

pub fn guard(data: &Path, tree: &str, rel: &str) -> Result<(), CommandError> {
    if let Some(plan) = load(data, tree).map_err(|_| uncertain())?
        && plan.affects(rel)
    {
        return Err(uncertain());
    }
    Ok(())
}

impl Plan {
    fn validate(&self, tree_key: &str) -> Result<(), CommandError> {
        validate_rel(&self.to)?;
        let root = self.snapshot.get("").ok_or_else(uncertain)?;
        if root != "dir" {
            validate(&self.to)?;
        }
        if !self.creating {
            validate_rel(&self.from)?;
            if root != "dir" {
                validate(&self.from)?;
            }
        }
        let mut unique = BTreeSet::new();
        if !center::hash_key(&self.nonce)
            || self.vault_id.trim().is_empty()
            || !center::hash_key(&self.source_objects)
            || self.target_objects.as_ref().is_some_and(|digest| {
                !center::hash_key(digest) || self.destinations.len() != self.transfers.len()
            })
            || self
                .destinations
                .iter()
                .any(|d| !center::hash_key(&d.identity) || !center::hash_key(&d.digest))
            || !center::hash_key(&self.identity)
            || !center::hash_key(&self.parent_identity)
            || self.creating != (self.parent_identity == self.identity)
            || key(&self.tree) != tree_key
            || !lore_vault::valid_tree_uri(&self.tree)
            || self.siblings.iter().any(|name| !component(name))
            || self.siblings.contains(leaf(&self.to))
            || !valid_snapshot(&self.snapshot)
            || (self.creating
                && (!self.from.is_empty()
                    || !self.transfers.is_empty()
                    || self.snapshot.len() != 1
                    || !(root == "dir" || root == &key(""))))
            || (!self.creating
                && (parent(&self.from) != parent(&self.to)
                    || !self.siblings.contains(leaf(&self.from))))
            || self.transfers.iter().any(|t| {
                !ACTIVE.contains(&t.name.as_str())
                    || !unique.insert((&t.from, &t.name))
                    || validate(&t.from).is_err()
                    || validate(&t.to).is_err()
                    || !center::hash_key(&t.original)
                    || self.destination(&t.from).as_ref().ok() != Some(&t.to)
            })
        {
            return Err(uncertain());
        }
        Ok(())
    }

    fn destination(&self, path: &str) -> Result<String, CommandError> {
        if self.creating || !under(path, &self.from) {
            return Err(uncertain());
        }
        let tail = &path[self.from.len()..];
        if !self
            .snapshot
            .get(tail.trim_start_matches('/'))
            .is_some_and(|v| center::hash_key(v))
        {
            return Err(io("无法确认待迁移草稿对应的普通文档"));
        }
        Ok(format!("{}{tail}", self.to))
    }

    pub fn affects(&self, rel: &str) -> bool {
        if under(rel, &self.to) || (!self.creating && under(rel, &self.from)) {
            return true;
        }
        let dir = parent(&self.to);
        let child = if dir.is_empty() {
            rel
        } else if let Some(s) = rel.strip_prefix(dir).and_then(|s| s.strip_prefix('/')) {
            s
        } else {
            return false;
        };
        !self.siblings.contains(child.split('/').next().unwrap())
    }

    // Private directories are hashed. For a single file the two exact keys suffice;
    // for a directory read only headers outside its prefixes, including closed drafts.
    fn active(&self, data: &Path) -> Result<BTreeMap<(String, String), String>, CommandError> {
        let tree = key(&self.tree);
        let root = data.join("saf").join(&tree);
        directory(&data.join("saf"), false)?;
        directory(&root, false)?;
        let mut records = BTreeMap::new();
        let mut remaining = intent::LIMIT;
        let mut visit = |doc: String| -> Result<(), CommandError> {
            if !center::hash_key(&doc) {
                return Err(io("无法识别日志目录"));
            }
            let dir = root.join(&doc);
            directory(&dir, false)?;
            for legacy in ["draft.json", "pending.json"] {
                if exists(&dir.join(legacy))? {
                    return Err(io("存在无法识别的未决记录，已保留原件"));
                }
            }
            for name in ACTIVE {
                let path = dir.join(name);
                if !exists(&path)? {
                    continue;
                }
                let record = Record::open(&path)?;
                record.check_location(&tree, &doc, name)?;
                if under(&record.rel_path, &self.to)
                    || (!self.creating && under(&record.rel_path, &self.from))
                {
                    if record.kind != "document" {
                        return Err(uncertain());
                    }
                    // Each transfer necessarily includes these fields, even when
                    // both source and destination exist during interrupted cleanup.
                    remaining = remaining
                        .checked_sub(record.rel_path.len() + record.digest.len())
                        .ok_or_else(intent::too_large)?;
                    record.verify()?;
                    // Do not retain an open file or the whole header for each entry in a large subtree.
                    records.insert((record.rel_path, name.into()), record.digest);
                }
            }
            Ok(())
        };
        if self.snapshot[""] == "dir" {
            if exists(&root)? {
                for item in fs::read_dir(root.as_path()).map_err(io)? {
                    visit(
                        item.map_err(io)?
                            .file_name()
                            .into_string()
                            .map_err(|_| io("无法识别日志目录"))?,
                    )?;
                }
            }
        } else {
            if !self.creating {
                visit(key(&self.from))?;
            }
            visit(key(&self.to))?;
        }
        Ok(records)
    }

    pub fn prepare(
        data: &Path,
        tree: &str,
        vault_id: &str,
        from: &str,
        to: &str,
        directory: bool,
        check: Observed,
    ) -> Result<Self, CommandError> {
        if registered_tree_uri(data, tree)?.vault_id != vault_id {
            return Err(CommandError::new(
                "conflict",
                "书库身份已变化，请重新选择书库。",
            ));
        }
        if !matches!(load(data, tree), Ok(None))
            || check.new.is_some()
            || from.is_empty() != check.old.is_none()
        {
            return Err(uncertain());
        }
        let mut plan = Self {
            nonce: super::nonce(),
            vault_id: vault_id.into(),
            source_objects: check.object_digest()?,
            identity: check.identity,
            parent_identity: check.parent_identity,
            siblings: check.names,
            creating: from.is_empty(),
            tree: tree.into(),
            from: from.into(),
            to: to.into(),
            snapshot: check.old.unwrap_or_else(|| {
                Snapshot::from([(
                    String::new(),
                    if directory { "dir".into() } else { key("") },
                )])
            }),
            transfers: vec![],
            receipt: Default::default(),
            confirmed: None,
            target_objects: None,
            destinations: vec![],
            damaged: false,
        };
        plan.validate(&key(tree))?;
        let root = data.join("saf").join(key(tree));
        for ((path, name), original) in plan.active(data)? {
            if under(&path, to) {
                return Err(io("目标路径已有未处理的恢复记录"));
            }
            let next = plan.destination(&path)?;
            let record = Record::open(&root.join(key(&path)).join(&name))?;
            if record.digest != original {
                return Err(uncertain());
            }
            let tail = path[plan.from.len()..].trim_start_matches('/');
            let object = check.identities.get(tail).ok_or_else(uncertain)?;
            if !record.matches(&plan.vault_id, object, &plan.snapshot[tail]) {
                return Err(io(
                    "原位置有无法确认归属的恢复记录，已保留原件。请到本机恢复中心核对。",
                ));
            }
            // Reject any path the checkpoint format cannot represent before
            // asking the provider to act. All object IDs have the same width.
            record.migrated_digest(&next)?;
            plan.transfers.push(Transfer {
                from: path,
                to: next,
                name,
                original,
            });
        }
        plan.persist(data)?;
        Ok(plan)
    }

    fn check_unmoved(&self, data: &Path) -> Result<(), CommandError> {
        let records = self.active(data)?;
        if self.transfers.len() != records.len()
            || self
                .transfers
                .iter()
                .any(|t| records.get(&(t.from.clone(), t.name.clone())) != Some(&t.original))
        {
            return Err(uncertain());
        }
        Ok(())
    }

    fn publish(&self, data: &Path) -> Result<(), CommandError> {
        if self.target_objects.is_none() || self.transfers.len() != self.destinations.len() {
            return Err(uncertain());
        }
        let root = data.join("saf").join(key(&self.tree));
        let mut records = self.active(data)?;
        let mut copies = vec![];
        // Validate the entire set before starting or resuming, including on both sides
        // of a partial publication. Do not accept an unrelated destination before publish.
        for (t, target) in self.transfers.iter().zip(&self.destinations) {
            let source = records.remove(&(t.from.clone(), t.name.clone()));
            let copy = records.remove(&(t.to.clone(), t.name.clone()));
            if source.is_none() && copy.is_none()
                || source.as_ref().is_some_and(|r| r != &t.original)
                || copy.as_ref().is_some_and(|r| r != &target.digest)
            {
                return Err(uncertain());
            }
            if copy.is_none() {
                copies.push((t, target));
            }
        }
        if !records.is_empty() {
            return Err(uncertain());
        }
        for (t, target) in copies {
            let record = Record::open(&root.join(key(&t.from)).join(&t.name))?;
            if record.digest != t.original {
                return Err(uncertain());
            }
            let destination = root.join(key(&t.to));
            directory(&destination, true)?;
            record
                .rebind(&target.identity)?
                .migrate(&t.to, &destination.join(&t.name))?;
        }
        // Only after ALL copies are present. Catch late additional drafts before removing any source.
        let mut records = self.active(data)?;
        let mut originals = vec![];
        for (t, target) in self.transfers.iter().zip(&self.destinations) {
            if records
                .remove(&(t.to.clone(), t.name.clone()))
                .is_none_or(|r| r != target.digest)
            {
                return Err(uncertain());
            }
            if let Some(r) = records.remove(&(t.from.clone(), t.name.clone())) {
                if r != t.original {
                    return Err(uncertain());
                }
                originals.push((t, target));
            }
        }
        if !records.is_empty() {
            return Err(uncertain());
        }
        // Matching snapshots after a lost callback prove current contents,
        // not continuity of a changed provider ID. Retain the exact originals
        // in the recovery center before retiring even the first source slot.
        if !self.receipt.has_callback()
            && self.target_objects.as_ref() != Some(&self.source_objects)
        {
            for (t, _) in &originals {
                let record = Record::open(&root.join(key(&t.from)).join(&t.name))?;
                if record.digest != t.original {
                    return Err(uncertain());
                }
                record.archive().map_err(|err| {
                    io(format!(
                        "未收到改名回执，无法完整归档旧稿。已保留原件和计划，请在恢复中心核对。{}",
                        err.message
                    ))
                })?;
            }
        }
        self.check_receipt(data)?;
        for (t, target) in originals {
            for (path, expected) in [(&t.from, &t.original), (&t.to, &target.digest)] {
                let record = Record::open(&root.join(key(path)).join(&t.name))?;
                if &record.digest != expected {
                    return Err(uncertain());
                }
                record.verify()?;
            }
            let dir = root.join(key(&t.from));
            fs::remove_file(dir.join(&t.name)).map_err(io)?;
            sync_dir(&dir)?;
        }
        Ok(())
    }

    fn reconcile(&mut self, data: &Path, actual: &Observed) -> Result<bool, CommandError> {
        self.check_receipt(data)?;
        let moved = match (&actual.old, &actual.new) {
            (None, None) if self.creating => false,
            (Some(original), None)
                if !self.creating && !self.receipt.publishing() && original == &self.snapshot =>
            {
                false
            }
            (None, Some(new)) if new == &self.snapshot => true,
            _ => return Err(uncertain()),
        };
        if moved && !self.creating {
            if !self.receipt.publishing() {
                // No target is ours until the publication marker was durable.
                self.check_unmoved(data)?;
                self.begin_publication(data, actual)?;
            }
            self.publish(data)?;
        } else {
            self.check_unmoved(data)?;
        }
        self.finish(data)?;
        Ok(moved)
    }

    pub fn review(&mut self, data: &Path, actual: &Observed) -> Result<bool, CommandError> {
        let describe = |item: &Option<Snapshot>| match item {
            None => "未找到",
            Some(s) if s == &self.snapshot => "内容符合计划",
            Some(_) => "内容或类型不同",
        };
        let status = if self.creating {
            format!("目标位置{}。", describe(&actual.new))
        } else {
            format!(
                "原位置{}，目标位置{}。",
                describe(&actual.old),
                describe(&actual.new)
            )
        };
        let source = leaf(&self.from);
        let target = leaf(&self.to);
        let objects = actual.object_digest()?;
        if !center::hash_key(&actual.identity)
            || actual.old.is_some() && self.source_objects != objects
            || self.target_objects.as_ref().is_some_and(|d| d != &objects)
            || actual.parent_identity != self.parent_identity
            || self.confirmed.as_ref().is_some_and(|id| {
                actual.old.is_some() || actual.new.is_none() || id != &actual.identity
            })
            || (actual.old.is_none() && actual.new.is_none())
                != (actual.identity == self.parent_identity)
            || actual.old.is_some() && self.identity != actual.identity
            || actual.names.contains(target) != actual.new.is_some()
            || actual.names.contains(source) != actual.old.is_some()
            || self
                .siblings
                .iter()
                .any(|entry| entry != source && !actual.names.contains(entry))
        {
            return Err(CommandError::new(
                "operation-uncertain",
                format!("{status}对象、同级条目已变化或枚举不完整。已保留计划。"),
            ));
        }
        let extra = actual
            .names
            .iter()
            .filter(|n| !self.siblings.contains(*n) && n.as_str() != target)
            .take(3)
            .cloned()
            .collect::<Vec<_>>();
        if !extra.is_empty() {
            return Err(CommandError::new(
                "operation-uncertain",
                format!(
                    "{status}同级新增了「{}」，可能是自动改名。请核对，已保留计划。",
                    extra.join("」「")
                ),
            ));
        }
        self.reconcile(data, actual).map_err(|err| {
            let reason = if err.code == "operation-uncertain" {
                "位置、内容或本机恢复记录与计划不符。请保留文件并先另存稿件。"
            } else {
                &err.message
            };
            CommandError::new("operation-uncertain", format!("{status}{reason}"))
        })
    }
}
