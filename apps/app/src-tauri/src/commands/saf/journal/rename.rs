//! One durable intent per tree. Recovery observes the provider, never replays a mutation.
use super::{CommandError, Record, center, io, validate};
use lore_core::text::sha256_hex;
use lore_vault::validate_rel;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

// Keys are relative to the renamed entry ("" for the entry itself). Values are
// SHA-256 for files and "dir" for directories, including empty ones.
pub type Snapshot = BTreeMap<String, String>;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer {
    from: String,
    to: String,
    name: String,
    original: String,
    migrated: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    // Absent on plans from the second spike. A creation has no source.
    #[serde(default)]
    siblings: Option<BTreeSet<String>>,
    #[serde(default)]
    pub creating: bool,
    pub tree: String,
    pub from: String,
    pub to: String,
    snapshot: Snapshot,
    transfers: Vec<Transfer>,
    publishing: bool,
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
fn intent(data: &Path, tree: &str) -> PathBuf {
    data.join("saf-rename").join(format!("{}.json", key(tree)))
}
fn journals(data: &Path, tree: &str) -> PathBuf {
    data.join("saf").join(key(tree))
}
fn under(path: &str, parent: &str) -> bool {
    path == parent
        || path
            .strip_prefix(parent)
            .is_some_and(|tail| tail.starts_with('/'))
}
fn active(name: &str) -> bool {
    matches!(name, "draft.json" | "pending.json")
}
fn directory(path: &Path) -> Result<(), CommandError> {
    if path.try_exists().map_err(io)? && !fs::symlink_metadata(path).map_err(io)?.is_dir() {
        return Err(io("恢复目录不安全"));
    }
    Ok(())
}
fn incoming(raw: &[u8], to: &str) -> Result<String, CommandError> {
    // Keep the already validated byte array borrowed. Expanding each byte into a
    // Value could require hundreds of MiB for a single large pending record.
    use serde_json::value::RawValue;
    let mut fields: BTreeMap<String, &RawValue> = serde_json::from_slice(raw).map_err(io)?;
    let mut changed = BTreeMap::new();
    for name in ["log", "prior_draft"] {
        if let Some(value) = fields.get(name).filter(|v| v.get() != "null") {
            let mut log: BTreeMap<String, serde_json::Value> =
                serde_json::from_str(value.get()).map_err(io)?;
            log.insert("relPath".into(), to.into());
            changed.insert(name, serde_json::value::to_raw_value(&log).map_err(io)?);
        }
    }
    for (name, value) in &changed {
        fields.insert((*name).into(), value);
    }
    serde_json::to_string(&fields).map_err(io)
}

// Private directories are keyed by hashes, so a prefix search must inspect closed files too.
fn visit_active(
    data: &Path,
    tree: &str,
    mut visit: impl FnMut(Record, &str, &[u8]) -> Result<(), CommandError>,
) -> Result<(), CommandError> {
    let root = journals(data, tree);
    directory(&data.join("saf"))?;
    directory(&root)?;
    if root.try_exists().map_err(io)? {
        for child in fs::read_dir(&root).map_err(io)? {
            let child = child.map_err(io)?;
            let doc = child
                .file_name()
                .into_string()
                .map_err(|_| io("无法识别日志目录"))?;
            if !center::hash_key(&doc) {
                continue;
            }
            directory(&child.path())?;
            for name in ["draft.json", "pending.json"] {
                let file = child.path().join(name);
                if !file.try_exists().map_err(io)? {
                    continue;
                }
                let raw = center::read_raw(&file)?;
                let r: Record = center::decode(&raw, &key(tree), &doc, name)
                    .map_err(|_| io("存在来源不明的未决记录，请先核对"))?;
                visit(r, name, &raw)?;
            }
        }
    }
    Ok(())
}

pub fn load(data: &Path, tree: &str) -> Result<Option<Plan>, CommandError> {
    directory(&data.join("saf-rename"))?;
    let path = intent(data, tree);
    if !path.try_exists().map_err(io)? {
        return Ok(None);
    }
    decode_plan(&center::read_raw(&path)?, &key(tree)).map(Some)
}
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}
fn decode_plan(raw: &[u8], tree_key: &str) -> Result<Plan, CommandError> {
    let (digest, json): (String, String) = serde_json::from_slice(raw).map_err(io)?;
    if key(&json) != digest {
        return Err(uncertain());
    }
    let plan: Plan = serde_json::from_str(&json).map_err(io)?;
    validate_rel(&plan.to)?;
    if !plan.creating {
        validate_rel(&plan.from)?;
    }
    if key(&plan.tree) != tree_key
        || !plan.tree.starts_with("content://")
        || !plan.snapshot.contains_key("")
        || plan
            .snapshot
            .values()
            .any(|v| v != "dir" && !center::hash_key(v))
        || (plan.creating
            && (!plan.from.is_empty()
                || plan.publishing
                || !plan.transfers.is_empty()
                || plan.siblings.is_none()
                || plan.snapshot.len() != 1
                || !(plan.snapshot[""] == "dir" || plan.snapshot[""] == key(""))))
        || (!plan.creating && parent(&plan.from) != parent(&plan.to))
        || plan.from == plan.to
        || plan.transfers.iter().any(|t| {
            !active(&t.name)
                || validate(&t.from).is_err()
                || validate(&t.to).is_err()
                || !center::hash_key(&t.migrated)
                || !center::hash_key(&t.original)
                || !under(&t.from, &plan.from)
                || t.to != format!("{}{}", plan.to, &t.from[plan.from.len()..])
        })
    {
        return Err(uncertain());
    }
    Ok(plan)
}

pub fn guard(data: &Path, tree: &str, rel: &str) -> Result<(), CommandError> {
    if let Some(p) = load(data, tree).map_err(|_| uncertain())?
        && p.affects(rel)
    {
        return Err(uncertain());
    }
    Ok(())
}

impl Plan {
    fn persist(&self, data: &Path) -> Result<(), CommandError> {
        let path = intent(data, &self.tree);
        fs::create_dir_all(path.parent().unwrap()).map_err(io)?;
        let json = serde_json::to_string(self).map_err(io)?;
        let bytes = serde_json::to_vec(&(key(&json), json)).map_err(io)?;
        // Only the transition to publishing may replace an existing plan.
        super::publish_bytes(&path, &bytes, self.publishing)
    }

    #[cfg(test)]
    fn prepare(
        data: &Path,
        tree: &str,
        from: &str,
        to: &str,
        snapshot: Snapshot,
    ) -> Result<Self, CommandError> {
        Self::rename(data, tree, from, to, snapshot, None)
    }
    pub fn rename(
        data: &Path,
        tree: &str,
        from: &str,
        to: &str,
        snapshot: Snapshot,
        siblings: Option<BTreeSet<String>>,
    ) -> Result<Self, CommandError> {
        validate_rel(from)?;
        validate_rel(to)?;

        if from == to
            || parent(from) != parent(to)
            || load(data, tree)?.is_some()
            || !snapshot.contains_key("")
        {
            return Err(uncertain());
        }
        let mut plan = Self {
            siblings,
            creating: false,
            tree: tree.into(),
            from: from.into(),
            to: to.into(),
            snapshot,
            transfers: vec![],
            publishing: false,
        };
        if plan.snapshot[""] != "dir" {
            validate(from)?;
            validate(to)?;
        }
        visit_active(data, tree, |r, name, raw| {
            let path = r.log.rel_path;
            if under(&path, to) {
                return Err(io("目标路径已有未处理的恢复记录"));
            }
            if !under(&path, from) {
                return Ok(());
            }
            let tail = &path[from.len()..];
            if r.log.kind != "document"
                || !plan
                    .snapshot
                    .get(tail.trim_start_matches('/'))
                    .is_some_and(|v| center::hash_key(v))
            {
                return Err(io("无法确认待迁移草稿对应的普通文档"));
            }
            let next = format!("{to}{tail}");
            let migrated = key(&incoming(raw, &next)?);
            plan.transfers.push(Transfer {
                from: path,
                to: next,
                name: name.into(),
                original: sha256_hex(raw),
                migrated,
            });
            Ok(())
        })?;
        plan.persist(data)?;
        Ok(plan)
    }

    pub fn create(
        data: &Path,
        tree: &str,
        to: &str,
        dir: bool,
        siblings: BTreeSet<String>,
    ) -> Result<Self, CommandError> {
        validate_rel(to)?;
        if !dir {
            validate(to)?;
        }
        if load(data, tree)?.is_some() || siblings.contains(to.rsplit('/').next().unwrap()) {
            return Err(uncertain());
        }
        let plan = Self {
            from: String::new(),
            to: to.into(),
            tree: tree.into(),
            publishing: false,
            transfers: vec![],
            creating: true,
            siblings: Some(siblings),
            snapshot: Snapshot::from([(String::new(), if dir { "dir".into() } else { key("") })]),
        };
        plan.check_unmoved(data)?;
        plan.persist(data)?;
        Ok(plan)
    }

    fn check_unmoved(&self, data: &Path) -> Result<(), CommandError> {
        let mut remaining = self.transfers.len();
        visit_active(data, &self.tree, |r, name, raw| {
            let path = &r.log.rel_path;
            if under(path, &self.to) {
                return Err(uncertain());
            }
            if !self.creating && under(path, &self.from) {
                if !self
                    .transfers
                    .iter()
                    .any(|t| &t.from == path && t.name == name && t.original == sha256_hex(raw))
                {
                    return Err(uncertain());
                }
                remaining = remaining.checked_sub(1).ok_or_else(uncertain)?;
            }
            Ok(())
        })?;
        if remaining != 0 {
            return Err(uncertain());
        }
        Ok(())
    }

    fn affects(&self, rel: &str) -> bool {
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
        self.siblings
            .as_ref()
            .is_some_and(|before| !before.contains(child.split('/').next().unwrap()))
    }

    // Do not discard the intent on a timeout, partial listing, auto-suffix or content change.
    pub fn reconcile(
        &mut self,
        data: &Path,
        old: Option<&Snapshot>,
        new: Option<&Snapshot>,
    ) -> Result<bool, CommandError> {
        if self.creating {
            if old.is_some() || new.is_some_and(|n| n != &self.snapshot) {
                return Err(uncertain());
            }
            self.check_unmoved(data)?;
            fs::remove_file(intent(data, &self.tree)).map_err(io)?;
            return Ok(new.is_some());
        }
        let moved = match (old, new) {
            (Some(original), None) if !self.publishing && original == &self.snapshot => false,
            (None, Some(actual)) if actual == &self.snapshot => true,
            _ => return Err(uncertain()),
        };
        if moved {
            if !self.publishing {
                self.publishing = true;
                self.persist(data)?;
            }
            self.publish(data)?;
        } else {
            self.check_unmoved(data)?;
        }
        fs::remove_file(intent(data, &self.tree)).map_err(io)?;
        Ok(moved)
    }

    fn publish(&self, data: &Path) -> Result<(), CommandError> {
        let root = journals(data, &self.tree);
        // Another build could have opened the private data between a kill and restart.
        // Reject new pending versions even for documents with no initial transfer.
        let mut expected = BTreeMap::new();
        for t in &self.transfers {
            expected.insert((t.from.as_str(), t.name.as_str()), &t.original);
            expected.insert((t.to.as_str(), t.name.as_str()), &t.migrated);
        }
        visit_active(data, &self.tree, |r, name, raw| {
            let path = r.log.rel_path.as_str();
            if (under(path, &self.from) || under(path, &self.to))
                && expected.get(&(path, name)).copied() != Some(&sha256_hex(raw))
            {
                return Err(uncertain());
            }
            Ok(())
        })?;
        let mut originals = vec![];
        for t in &self.transfers {
            let src = root.join(key(&t.from));
            let dst = root.join(key(&t.to));
            directory(&src)?;
            directory(&dst)?;
            let from = src.join(&t.name);
            let to = dst.join(&t.name);
            if from.try_exists().map_err(io)? {
                let raw = center::read_raw(&from)?;
                if sha256_hex(&raw) != t.original {
                    return Err(uncertain());
                }
                let json = incoming(&raw, &t.to)?;
                if key(&json) != t.migrated {
                    return Err(uncertain());
                }
                if !to.try_exists().map_err(io)? {
                    fs::create_dir_all(&dst).map_err(io)?;
                    super::publish_copy(&to, json.as_bytes())?;
                }
                originals.push((from, to.clone(), t));
            }
            let copy = center::read_raw(&to)?;
            center::decode(&copy, &key(&self.tree), &key(&t.to), &t.name)?;
            if sha256_hex(&copy) != t.migrated {
                return Err(uncertain());
            }
        }
        // Only after ALL copies are present. A restart can finish any remaining removals.
        for (from, to, t) in originals {
            if sha256_hex(&center::read_raw(&from)?) != t.original
                || sha256_hex(&center::read_raw(&to)?) != t.migrated
            {
                return Err(uncertain());
            }
            fs::remove_file(from).map_err(io)?;
        }
        Ok(())
    }
}

// Rechecking can only finish private work. No provider mutation is accepted here.
#[derive(Deserialize, PartialEq)]
pub struct Observed {
    pub old: Option<Snapshot>,
    pub new: Option<Snapshot>,
    pub names: BTreeSet<String>,
}

#[derive(Serialize)]
pub struct Pending {
    id: String,
    tree: String,
    kind: &'static str,
    from: String,
    to: String,
    protected: Vec<String>,
    publishing: bool,
}

pub fn pending(data: &Path) -> Result<Vec<Pending>, CommandError> {
    let dir = data.join("saf-rename");
    directory(&dir)?;
    if !dir.try_exists().map_err(io)? {
        return Ok(vec![]);
    }
    let mut result = Vec::new();
    for item in fs::read_dir(dir).map_err(io)? {
        let item = item.map_err(io)?;
        let name = item.file_name();
        let Some(key) = name
            .to_str()
            .and_then(|s| s.strip_suffix(".json"))
            .filter(|s| center::hash_key(s))
        else {
            continue;
        };
        let record = center::read_raw(&item.path()).and_then(|raw| {
            let p = decode_plan(&raw, key)?;
            let protected = p
                .transfers
                .iter()
                .map(|t| {
                    format!(
                        "{} · {}",
                        t.from,
                        if t.name == "draft.json" {
                            "编辑草稿"
                        } else {
                            "未完成写入"
                        }
                    )
                })
                .collect();
            Ok(Pending {
                id: format!("{key}/{}", sha256_hex(&raw)),
                tree: p.tree,
                kind: if !p.creating {
                    "rename"
                } else if p.snapshot[""] == "dir" {
                    "directory"
                } else {
                    "document"
                },
                from: p.from,
                to: p.to,
                protected,
                publishing: p.publishing,
            })
        });
        result.push(record.unwrap_or_else(|_| Pending {
            id: key.into(),
            tree: format!("书库标识 {}", &key[..12]),
            kind: "damaged",
            from: String::new(),
            to: String::new(),
            protected: vec![],
            publishing: false,
        }));
    }
    Ok(result)
}

pub fn selected(data: &Path, id: &str) -> Result<Plan, CommandError> {
    let (key, digest) = id
        .split_once('/')
        .filter(|(k, d)| center::hash_key(k) && center::hash_key(d))
        .ok_or_else(uncertain)?;
    let dir = data.join("saf-rename");
    directory(&dir)?;
    let bytes = center::read_raw(&dir.join(format!("{key}.json")))?;
    if sha256_hex(&bytes) != digest {
        return Err(CommandError::new("stale", "计划已经变化，请刷新记录。"));
    }
    decode_plan(&bytes, key)
}

impl Plan {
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
        // Reject incomplete listings even if one of the snapshots happens to match.
        let source = self.from.rsplit('/').next().unwrap();
        let target = self.to.rsplit('/').next().unwrap();
        if actual.names.contains(target) != actual.new.is_some()
            || actual.names.contains(source) != actual.old.is_some()
            || self.siblings.as_ref().is_some_and(|known| {
                known
                    .iter()
                    .any(|entry| entry != source && !actual.names.contains(entry))
            })
        {
            return Err(CommandError::new(
                "operation-uncertain",
                format!("{status}目录枚举不完整或同级条目已变化。已保留计划。"),
            ));
        }
        let extra = actual
            .names
            .iter()
            .filter(|n| {
                self.siblings
                    .as_ref()
                    .is_some_and(|known| !known.contains(*n))
                    && Some(n.as_str()) != self.to.rsplit('/').next()
            })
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
        self.reconcile(data, actual.old.as_ref(), actual.new.as_ref())
            .map_err(|err| {
                let reason = if err.code == "operation-uncertain" {
                    "位置、内容或本机恢复记录与计划不符。请保留文件并先另存稿件。"
                } else {
                    &err.message
                };
                CommandError::new("operation-uncertain", format!("{status}{reason}"))
            })
    }
}
#[cfg(test)]
mod tests {
    use super::super::{Journal, tests::fixture};
    use super::*;
    use lore_vault::FileKind;
    const URI: &str = "content://provider/tree/fixture";
    fn entry(data: &Path, rel: &str) -> Journal {
        Journal::new(data, URI, rel, FileKind::Document).unwrap()
    }
    fn snapshot() -> Snapshot {
        Snapshot::from([
            ("".into(), "dir".into()),
            ("子".into(), "dir".into()),
            ("子/a.md".into(), key("original")),
            ("附件".into(), key("bytes")),
        ])
    }
    fn restart(data: &Path) -> Plan {
        load(data, URI).unwrap().unwrap()
    }
    #[test]
    fn interrupted_directory_rename_tracks_closed_logs_and_prior_versions_only_under_prefix() {
        let (data, _) = fixture();
        let old = entry(&data, "甲/子/a.md");
        let new = entry(&data, "乙/子/a.md");
        let other = entry(&data, "甲乙/b.md");
        let prior = old.write("早稿").unwrap();
        old.persist("pending.json", "保存中", Some(vec![255, 0, 1]), Some(prior))
            .unwrap();
        old.archive_pending().unwrap();
        old.write("最新").unwrap();
        other.write("邻居").unwrap();
        let before = snapshot();
        Plan::prepare(&data, URI, "甲", "乙", before.clone()).unwrap();
        assert!(guard(&data, URI, "甲/子/a.md").is_err());
        assert!(guard(&data, URI, "乙/子/a.md").is_err());
        guard(&data, URI, "甲乙/b.md").unwrap();
        for (left, right) in [
            (None, None),
            (Some(&before), Some(&before)),
            (None, Some(&Snapshot::new())),
        ] {
            assert!(restart(&data).reconcile(&data, left, right).is_err());
            assert_eq!(old.read().unwrap().unwrap().log.content, "最新");
            assert!(new.read().unwrap().is_none());
        }
        assert!(
            restart(&data)
                .reconcile(&data, None, Some(&before))
                .unwrap()
        );
        assert!(load(&data, URI).unwrap().is_none());
        assert!(old.read().unwrap().is_none());
        assert_eq!(fs::read_dir(&old.dir).unwrap().count(), 1);
        assert_eq!(new.read().unwrap().unwrap().log.content, "最新");
        let pending = new.load("pending.json").unwrap().unwrap();
        assert_eq!(pending.before, Some(vec![255, 0, 1]));
        assert_eq!(pending.log.content, "保存中");
        assert_eq!(pending.prior_draft.unwrap().rel_path, "乙/子/a.md");
        assert_eq!(other.read().unwrap().unwrap().log.content, "邻居");
        fs::remove_dir_all(data).unwrap();
    }
    #[test]
    fn refuses_target_and_orphan_and_changed_source_and_can_cancel_untouched_intent() {
        let (data, _) = fixture();
        let old = entry(&data, "a.md");
        let new = entry(&data, "b.md");
        let snapshot = Snapshot::from([("".into(), key("a"))]);
        let plan = || Plan::prepare(&data, URI, "a.md", "b.md", snapshot.clone());
        new.write("unrelated").unwrap();
        assert!(plan().is_err());
        new.clear().unwrap();
        entry(&data, "甲/孤立.md").write("orphan").unwrap();
        assert!(Plan::prepare(&data, URI, "甲", "乙", self::snapshot()).is_err());
        old.write("draft").unwrap();
        plan().unwrap();
        assert!(
            !restart(&data)
                .reconcile(&data, Some(&snapshot), None)
                .unwrap()
        );
        plan().unwrap();
        old.write("new edit").unwrap();
        assert!(
            restart(&data)
                .reconcile(&data, None, Some(&snapshot))
                .is_err()
        );
        assert!(new.read().unwrap().is_none());
        assert_eq!(old.read().unwrap().unwrap().log.content, "new edit");
        fs::write(intent(&data, URI), "broken").unwrap();
        assert!(guard(&data, URI, "a.md").is_err());
        fs::remove_dir_all(data).unwrap();
    }
    #[test]
    fn unplanned_versions_after_interruption_block_publication_on_either_side() {
        for path in ["甲/子/a.md", "乙/子/a.md"] {
            let (data, _) = fixture();
            let snap = snapshot();
            Plan::prepare(&data, URI, "甲", "乙", snap.clone()).unwrap();
            let late = entry(&data, path);
            late.write("未计划的草稿").unwrap();
            assert!(restart(&data).reconcile(&data, None, Some(&snap)).is_err());
            assert_eq!(late.read().unwrap().unwrap().log.content, "未计划的草稿");
            assert!(guard(&data, URI, path).is_err());
            fs::remove_dir_all(data).unwrap();
        }
    }
    #[test]
    fn resume_partial_publication_without_overwriting_unrelated_bytes() {
        let (data, _) = fixture();
        let old = entry(&data, "a.md");
        let new = entry(&data, "b.md");
        old.write("text").unwrap();
        old.persist("pending.json", "b", Some(vec![2]), None)
            .unwrap();
        let snap = Snapshot::from([("".into(), key("file"))]);
        Plan::prepare(&data, URI, "a.md", "b.md", snap.clone()).unwrap();
        fs::create_dir_all(&new.dir).unwrap();
        let conflict = new.dir.join("pending.json");
        fs::write(&conflict, "unexpected").unwrap();
        assert!(restart(&data).reconcile(&data, None, Some(&snap)).is_err());
        assert_eq!(fs::read(&conflict).unwrap(), b"unexpected");
        assert!(old.dir.join("draft.json").exists());
        assert!(!new.dir.join("draft.json").exists());
        assert!(restart(&data).reconcile(&data, Some(&snap), None).is_err());
        fs::remove_file(conflict).unwrap();
        // A process kill during the final removals leaves one original and both new copies.
        for name in ["draft.json", "pending.json"] {
            let json = incoming(&fs::read(old.dir.join(name)).unwrap(), "b.md").unwrap();
            fs::write(new.dir.join(name), json).unwrap();
        }
        fs::remove_file(old.dir.join("draft.json")).unwrap();
        assert!(restart(&data).reconcile(&data, None, Some(&snap)).unwrap());
        assert!(old.read().unwrap().is_none());
        assert_eq!(new.read().unwrap().unwrap().log.content, "text");
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn unchanged_source_still_requires_every_planned_log_and_complete_listing() {
        let (data, _) = fixture();
        let old = entry(&data, "a.md");
        old.write("早稿").unwrap();
        let original = Snapshot::from([("".into(), key("a"))]);
        let names = BTreeSet::from(["a.md".into(), "邻居.md".into()]);
        Plan::rename(
            &data,
            URI,
            "a.md",
            "b.md",
            original.clone(),
            Some(names.clone()),
        )
        .unwrap();
        let mut actual = Observed {
            old: Some(original),
            new: None,
            names: BTreeSet::from(["a.md".into()]),
        };
        assert!(restart(&data).review(&data, &actual).is_err());
        actual.names = names;
        let file = old.dir.join("draft.json");
        let saved = fs::read(&file).unwrap();
        fs::remove_file(&file).unwrap();
        assert!(restart(&data).review(&data, &actual).is_err());
        fs::write(&file, saved).unwrap();
        assert!(!restart(&data).review(&data, &actual).unwrap());
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn previous_plan_with_decimal_bytes_keeps_its_migrated_digest() {
        let (data, _) = fixture();
        let old = entry(&data, "a.md");
        let prior = old.write("上一版").unwrap();
        old.persist(
            "pending.json",
            "本次",
            Some((0..=255).collect()),
            Some(prior),
        )
        .unwrap();
        let raw = fs::read(old.dir.join("pending.json")).unwrap();
        let mut previous: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        previous["log"]["relPath"] = "b.md".into();
        previous["prior_draft"]["relPath"] = "b.md".into();
        assert_eq!(incoming(&raw, "b.md").unwrap(), previous.to_string());
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn interrupted_creation_checks_only_empty_targets_and_isolates_new_siblings() {
        for (name, dir) in [("稿/新.md", false), ("稿/新", true)] {
            let (data, _) = fixture();
            let known = BTreeSet::from(["邻居.md".into()]);
            Plan::create(&data, URI, name, dir, known.clone()).unwrap();
            assert!(guard(&data, URI, name).is_err());
            guard(&data, URI, "稿/邻居.md").unwrap();
            guard(&data, URI, "别处/新.md").unwrap();
            assert!(guard(&data, URI, "稿/自动改名.md").is_err());
            let id = pending(&data).unwrap().pop().unwrap().id;
            let mut plan = selected(&data, &id).unwrap();
            let mut actual = Observed {
                names: BTreeSet::from(["自动改名.md".into(), "邻居.md".into()]),
                old: None,
                new: None,
            };
            assert!(
                plan.review(&data, &actual)
                    .unwrap_err()
                    .message
                    .contains("自动改名")
            );
            actual.names = known.clone();
            actual.names.insert(name.rsplit('/').next().unwrap().into());
            actual.new = Some(Snapshot::from([(String::new(), key("外部正文"))]));
            assert!(plan.review(&data, &actual).is_err());
            actual.new = Some(plan.snapshot.clone());
            assert!(plan.review(&data, &actual).unwrap());
            assert!(selected(&data, &id).is_err());
            Plan::create(&data, URI, name, dir, known.clone()).unwrap();
            assert!(
                !restart(&data)
                    .review(
                        &data,
                        &Observed {
                            names: known,
                            old: None,
                            new: None
                        }
                    )
                    .unwrap()
            );
            assert!(pending(&data).unwrap().is_empty());
            fs::remove_dir_all(data).unwrap();
        }
    }
    #[test]
    fn pending_details_do_not_trust_broken_plans_or_replace_late_drafts() {
        let (data, _) = fixture();
        let target = entry(&data, "新/一.md");
        Plan::create(&data, URI, "新", true, BTreeSet::new()).unwrap();
        target.write("新稿").unwrap();
        assert!(restart(&data).reconcile(&data, None, None).is_err());
        let id = pending(&data).unwrap().pop().unwrap().id;
        fs::write(intent(&data, URI), "损坏").unwrap();
        assert!(selected(&data, &id).is_err());
        assert_eq!(pending(&data).unwrap()[0].kind, "damaged");
        assert!(guard(&data, URI, "邻居.md").is_err());
        assert!(guard(&data, "content://provider/tree/other", "邻居.md").is_ok());
        assert_eq!(target.read().unwrap().unwrap().log.content, "新稿");
        assert_eq!(fs::read_to_string(intent(&data, URI)).unwrap(), "损坏");
        fs::remove_dir_all(data).unwrap();
    }
}
