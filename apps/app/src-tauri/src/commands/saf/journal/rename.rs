//! One durable intent per tree. Recovery observes the provider, never replays a mutation.
use super::{CommandError, Record, center, io, validate};
use lore_core::{text::sha256_hex, write_text_atomic};
use lore_vault::validate_rel;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

// Keys are relative to the renamed entry ("" for the entry itself). Values are
// SHA-256 for files and "dir" for directories, including empty ones.
pub type Snapshot = BTreeMap<String, String>;

#[derive(Serialize, Deserialize)]
struct Transfer {
    from: String,
    to: String,
    name: String,
    original: String,
    migrated: String,
}

#[derive(Serialize, Deserialize)]
pub struct Plan {
    tree: String,
    pub from: String,
    pub to: String,
    snapshot: Snapshot,
    transfers: Vec<Transfer>,
    publishing: bool,
}

pub fn uncertain() -> CommandError {
    CommandError::new(
        "operation-uncertain",
        "改名尚未核实。请重新扫描并核对新旧位置，勿重复操作。本机恢复中心可另存稿件。",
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
    // Preserve unknown fields as well as pre-truncate bytes, timestamps and device IDs.
    let mut r: serde_json::Value = serde_json::from_slice(raw).map_err(io)?;
    r["log"]["relPath"] = to.into();
    if r.get("prior_draft").is_some_and(|v| !v.is_null()) {
        r["prior_draft"]["relPath"] = to.into();
    }
    serde_json::to_string(&r).map_err(io)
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
    let path = intent(data, tree);
    if !path.try_exists().map_err(io)? {
        return Ok(None);
    }
    let (digest, json): (String, String) =
        serde_json::from_slice(&center::read_raw(&path)?).map_err(io)?;
    if key(&json) != digest {
        return Err(uncertain());
    }
    let plan: Plan = serde_json::from_str(&json).map_err(io)?;
    if plan.tree != tree
        || plan.from == plan.to
        || plan.transfers.iter().any(|t| {
            !active(&t.name)
                || !under(&t.from, &plan.from)
                || t.to != format!("{}{}", plan.to, &t.from[plan.from.len()..])
        })
    {
        return Err(uncertain());
    }
    Ok(Some(plan))
}

pub fn guard(data: &Path, tree: &str, rel: &str) -> Result<(), CommandError> {
    if let Some(p) = load(data, tree)?
        && (under(rel, &p.from) || under(rel, &p.to))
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
        write_text_atomic(
            &path,
            &serde_json::to_string(&(key(&json), json)).map_err(io)?,
            None,
        )?;
        Ok(())
    }

    pub fn prepare(
        data: &Path,
        tree: &str,
        from: &str,
        to: &str,
        snapshot: Snapshot,
    ) -> Result<Self, CommandError> {
        validate_rel(from)?;
        validate_rel(to)?;
        let parent = |p: &str| p.rsplit_once('/').map(|(d, _)| d.to_owned());
        if from == to
            || parent(from) != parent(to)
            || load(data, tree)?.is_some()
            || !snapshot.contains_key("")
        {
            return Err(uncertain());
        }
        let mut plan = Self {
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

    // Do not discard the intent on a timeout, partial listing, auto-suffix or content change.
    pub fn reconcile(
        mut self,
        data: &Path,
        old: Option<&Snapshot>,
        new: Option<&Snapshot>,
    ) -> Result<bool, CommandError> {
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
                    write_text_atomic(&to, &json, None)?;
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
}
