mod callbacks;
mod migration;
mod replicas;
mod scope;

use super::super::{Journal, center::Version};
use super::*;
use crate::FileKind;
use std::path::PathBuf;

const URI: &str = "content://provider/tree/fixture";
fn fixture() -> (PathBuf, Journal) {
    let (data, j) = super::super::tests::fixture();
    crate::register_tree_uri(&data, URI).unwrap();
    (data, j)
}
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
fn file() -> Snapshot {
    Snapshot::from([("".into(), key("original"))])
}
fn observation(old: Option<Snapshot>, new: Option<Snapshot>, names: &[&str]) -> Observed {
    let identities: Snapshot = old
        .as_ref()
        .or(new.as_ref())
        .into_iter()
        .flat_map(|s| s.iter())
        .map(|(path, kind)| {
            (
                path.clone(),
                key(if kind == &key("original") {
                    "uri"
                } else {
                    path
                }),
            )
        })
        .collect();
    Observed {
        identity: identities.get("").cloned().unwrap_or_else(|| key("parent")),
        identities,
        parent_identity: key("parent"),
        old,
        new,
        names: names.iter().map(|s| s.to_string()).collect(),
    }
}
impl Observed {
    fn set_identity(&mut self, id: String) {
        self.identities.insert(String::new(), id.clone());
        self.identity = id;
    }
}
fn moved_as(id: &str) -> Observed {
    let mut actual = moved();
    actual.set_identity(id.into());
    actual
}
fn prepare(
    data: &Path,
    tree: &str,
    from: &str,
    to: &str,
    directory: bool,
    check: Observed,
) -> Result<Plan, SafError> {
    let id = registered_tree_uri(data, tree)?.vault_id;
    Plan::prepare(data, tree, &id, from, to, directory, check)
}
fn rename(data: &Path) -> Result<Plan, SafError> {
    prepare(
        data,
        URI,
        "a.md",
        "b.md",
        false,
        observation(Some(file()), None, &["a.md", "邻居.md"]),
    )
}
fn moved() -> Observed {
    observation(None, Some(file()), &["b.md", "邻居.md"])
}
fn unchanged() -> Observed {
    observation(Some(file()), None, &["a.md", "邻居.md"])
}

fn restart(data: &Path) -> Plan {
    load(data, URI).unwrap().unwrap()
}
fn only_row(data: &Path) -> Pending {
    let mut rows = pending(data).unwrap();
    assert_eq!(rows.len(), 1);
    rows.pop().unwrap()
}
fn replica(data: &Path, suffix: &str) -> PathBuf {
    raw_path(data, &format!("{}.{suffix}", key(URI))).unwrap()
}
