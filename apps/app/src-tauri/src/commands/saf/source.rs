//! Before the provider acts, identity and bytes must still agree for every
//! open descendant. Provider IDs may change on rename, so only the preflight
//! compares the pre-rename IDs. Recovery binds the new IDs independently.
use super::{
    CommandError,
    journal::rename::{Snapshot, valid_objects},
};
use lore_core::text::sha256_hex;
use lore_vault::{SourceKind, SourceSelection, SourceVersion};
use std::collections::HashSet;

#[derive(serde::Deserialize)]
pub(super) struct Initial {
    pub identity: String,
    first: Option<String>,
    pub snapshot: Snapshot,
    pub identities: Snapshot,
}

impl Initial {
    pub fn verify(&self, selected: &SourceSelection) -> Result<(), CommandError> {
        let error = || {
            CommandError::new(
                "conflict",
                "所选条目的身份、标题或文稿范围已变化，请刷新后核对。",
            )
        };
        let leaf = selected.rel_path.rsplit('/').next().ok_or_else(error)?;
        if self.identities.get("") != Some(&selected.entry_key) {
            return Err(error());
        }
        let (kind, title) = if self.snapshot.get("").is_some_and(|ty| ty == "dir") {
            (SourceKind::Directory, leaf.to_owned())
        } else {
            let stem = lore_core::md_stem(leaf).ok_or_else(error)?;
            (
                SourceKind::Document,
                lore_core::title_from_content(self.first.as_deref().unwrap_or_default(), &stem),
            )
        };
        let mut files = HashSet::new();
        for (suffix, hash) in &self.snapshot {
            if !suffix.is_empty()
                && hash != "dir"
                && lore_core::md_stem(suffix).is_some()
                && lore_vault::validate_rel(suffix).is_ok()
            {
                let key = self.identities.get(suffix).ok_or_else(error)?;
                files.insert((format!("{}/{suffix}", selected.rel_path), key.clone()));
            }
        }
        if kind != selected.kind
            || title != selected.title
            || files.len() != selected.files.len()
            || !selected.files.iter().all(|file| files.remove(file))
        {
            return Err(error());
        }
        Ok(())
    }

    pub fn token(
        &self,
        uri: &str,
        vault_id: &str,
        rel: &str,
        accepted: &[SourceVersion],
    ) -> Result<String, CommandError> {
        let conflict = || {
            CommandError::new(
                "conflict",
                "原位置的文件身份或内容与编辑器版本不符，请重新核对。",
            )
        };
        if !valid_objects(&self.identity, &self.snapshot, &self.identities) {
            return Err(conflict());
        }
        let mut seen = HashSet::new();
        for file in accepted {
            let path = if file.rel_path == rel {
                ""
            } else {
                file.rel_path
                    .strip_prefix(rel)
                    .and_then(|rest| rest.strip_prefix('/'))
                    .ok_or_else(conflict)?
            };
            if !seen.insert(path)
                || file.version.file_key.is_some()
                || file.version.mtime_ms != 0
                || file.version.hash == "dir"
                || self.snapshot.get(path) != Some(&file.version.hash)
                || file
                    .provider_identity
                    .as_ref()
                    .is_none_or(|id| id.is_empty() || self.identities.get(path) != Some(id))
            {
                return Err(conflict());
            }
        }
        let bytes = serde_json::to_vec(&(
            uri,
            vault_id,
            rel,
            &self.identity,
            &self.snapshot,
            &self.identities,
        ))
        .map_err(|e| CommandError::internal(e.to_string()))?;
        Ok(sha256_hex(&bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lore_core::SaveResult;

    fn hash(value: &str) -> String {
        sha256_hex(value.as_bytes())
    }

    fn example() -> Initial {
        Initial {
            first: None,
            identity: hash("folder"),
            snapshot: Snapshot::from([("".into(), "dir".into()), ("子.md".into(), hash("body"))]),
            identities: Snapshot::from([
                ("".into(), hash("folder")),
                ("子.md".into(), hash("child")),
            ]),
        }
    }

    fn child() -> SourceVersion {
        SourceVersion {
            rel_path: "书/子.md".into(),
            version: SaveResult {
                mtime_ms: 0,
                hash: hash("body"),
                file_key: None,
            },
            provider_identity: Some(hash("child")),
        }
    }

    #[test]
    fn same_bytes_on_a_different_provider_object_cannot_be_renamed() {
        let mut source = example();
        let before = source.token("uri", "vault", "书", &[child()]).unwrap();
        assert_eq!(before, source.token("uri", "vault", "书", &[]).unwrap());
        source
            .identities
            .insert("子.md".into(), hash("replacement"));
        assert_ne!(before, source.token("uri", "vault", "书", &[]).unwrap());
        assert_eq!(
            source
                .token("uri", "vault", "书", &[child()])
                .unwrap_err()
                .code,
            "conflict"
        );
    }

    #[test]
    fn raw_provider_callback_and_editor_marker_are_both_pinned_for_a_single_file() {
        let doc_uri = "content://provider/document/id";
        let marker = hash(&format!("false:{doc_uri}"));
        let mut source = Initial {
            first: None,
            identity: hash(doc_uri),
            snapshot: Snapshot::from([(String::new(), hash("body"))]),
            identities: Snapshot::from([(String::new(), marker.clone())]),
        };
        let mut file = child();
        file.provider_identity = Some(marker);
        file.version.hash = hash("body");
        let token = source
            .token("uri", "vault", "书/子.md", std::slice::from_ref(&file))
            .unwrap();
        source.identity = hash("another raw object");
        assert_ne!(
            source.token("uri", "vault", "书/子.md", &[]).unwrap(),
            token
        );
        source.identity = hash(doc_uri);
        source
            .identities
            .insert(String::new(), hash(&format!("true:{doc_uri}")));
        assert_ne!(
            source.token("uri", "vault", "书/子.md", &[]).unwrap(),
            token
        );
        assert!(source.token("uri", "vault", "书/子.md", &[file]).is_err());
    }

    #[test]
    fn selection_must_match_the_snapshot_identity_title_and_scope() {
        let source = example();
        let selected = SourceSelection {
            kind: SourceKind::Directory,
            rel_path: "书".into(),
            entry_key: hash("folder"),
            title: "书".into(),
            files: vec![("书/子.md".into(), hash("child"))],
        };
        source.verify(&selected).unwrap();
        let mut changed = selected.clone();
        changed.entry_key = hash("replacement");
        assert_eq!(source.verify(&changed).unwrap_err().code, "conflict");
        changed = selected.clone();
        changed.title = "另一本书".into();
        assert_eq!(source.verify(&changed).unwrap_err().code, "conflict");
        changed = selected.clone();
        changed.files.clear();
        assert_eq!(source.verify(&changed).unwrap_err().code, "conflict");
        changed = selected.clone();
        changed.files.push(("书/额外的.md".into(), hash("extra")));
        assert_eq!(source.verify(&changed).unwrap_err().code, "conflict");
        changed = selected.clone();
        changed.kind = SourceKind::Document;
        assert_eq!(source.verify(&changed).unwrap_err().code, "conflict");

        let document = Initial {
            first: Some("# 标题".into()),
            identity: hash("file"),
            snapshot: Snapshot::from([(String::new(), hash("body"))]),
            identities: Snapshot::from([(String::new(), hash("file"))]),
        };
        let file = SourceSelection {
            kind: SourceKind::Document,
            rel_path: "笔记.md".into(),
            entry_key: hash("file"),
            title: "标题".into(),
            files: Vec::new(),
        };
        document.verify(&file).unwrap();
        let mut wrong = file;
        wrong.title = "笔记".into();
        assert_eq!(document.verify(&wrong).unwrap_err().code, "conflict");
    }

    #[test]
    fn missing_or_stale_open_descendants_abort_preparation() {
        let source = example();
        let check = |versions: &[SourceVersion]| {
            assert!(source.token("uri", "vault", "书", versions).is_err())
        };
        check(&[child(), child()]);
        check(&[SourceVersion {
            provider_identity: None,
            ..child()
        }]);
        check(&[SourceVersion {
            rel_path: "书外/子.md".into(),
            ..child()
        }]);
        let mut stale = child();
        stale.version.hash = hash("old");
        check(&[stale]);
        let mut directory = child();
        directory.rel_path = "书".into();
        directory.version.hash = "dir".into();
        directory.provider_identity = Some(hash("folder"));
        check(&[directory]);
        let mut partial = example();
        partial.identities.remove("子.md");
        assert!(partial.token("uri", "vault", "书", &[]).is_err());
        for malformed in [hash("folder"), "not a digest".into()] {
            partial.identities.insert("子.md".into(), malformed);
            assert!(partial.token("uri", "vault", "书", &[]).is_err());
        }
    }
}
