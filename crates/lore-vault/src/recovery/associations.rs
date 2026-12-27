//! Map a visible name to all private and book-local slots, including legacy
//! names. An occupied slot is never evidence that its content may be claimed.

use super::*;
use crate::paths::{LORE_DIR, is_visible_entry};

fn slots(
    paths: &DataPaths<'_>,
    parts: &[String],
    directory: bool,
) -> Result<Vec<(FileKind, PathBuf)>, VaultError> {
    let slots = paths.slots(parts, directory)?;
    if !directory {
        for (_, path) in &slots {
            check_old_slot(path)?;
        }
    }
    // A directory can itself be called 甲.md. Its descendants use 甲.md/,
    // whereas a file's immutable records live in .甲.md/. Neither may cover
    // an orphan belonging to the opposite kind at the same visible name.
    if parts.last().and_then(|name| md_stem(name)).is_some() {
        for (kind, other) in paths.slots(parts, !directory)? {
            if directory {
                check_old_slot(&other)?;
            }
            if other.try_exists()? {
                validate_tree(&other, kind, directory, paths.vault_id)?;
                return Err(VaultError::AlreadyExists(format!(
                    "“{}”的同名文件或目录仍有恢复记录，请在书库恢复中核对。",
                    parts.join("/")
                )));
            }
        }
    }
    Ok(slots)
}

pub(crate) fn source_slots(
    scope: &WriteScope<'_>,
    parts: &[String],
    directory: bool,
) -> Result<Vec<(FileKind, PathBuf)>, VaultError> {
    slots(
        &log_paths(scope.data, &scope.root, scope.id),
        parts,
        directory,
    )
}

fn validate_tree(
    path: &Path,
    kind: FileKind,
    drafts: bool,
    vault_id: &str,
) -> Result<(), VaultError> {
    let mut queue = vec![(path.to_owned(), drafts)];
    while let Some((directory, records)) = queue.pop() {
        if !fs::symlink_metadata(&directory)?.is_dir() {
            return Err(unknown(&directory));
        }
        for entry in fs::read_dir(&directory)? {
            let path = entry?.path();
            if records {
                let (draft, _) = read_draft(&path, kind)?;
                if draft.vault_id != vault_id {
                    return Err(unknown(&path));
                }
            } else {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or_else(|| unknown(&path))?;
                let is_record_dir = name.strip_prefix('.').and_then(md_stem).is_some();
                if !is_record_dir && !is_visible_entry(name) {
                    return Err(unknown(&path));
                }
                queue.push((path, is_record_dir));
            }
        }
    }
    Ok(())
}

pub(crate) fn require_vacant(
    scope: &WriteScope<'_>,
    parts: &[String],
    directory: bool,
) -> Result<(), VaultError> {
    for (kind, path) in source_slots(scope, parts, directory)? {
        if path.try_exists()? {
            // A valid occupied slot may be skipped by automatic naming.
            // Unknown data requires a warning instead of a silent skip.
            validate_tree(&path, kind, !directory, scope.id)?;
            return Err(VaultError::AlreadyExists(format!(
                "“{}”仍有恢复记录，请在书库恢复中核对或换名。",
                parts.join("/")
            )));
        }
    }
    Ok(())
}

fn pairs(
    paths: &DataPaths<'_>,
    parts: &[String],
    new_name: &str,
    directory: bool,
) -> Result<Vec<(FileKind, PathMove)>, VaultError> {
    let mut destination = parts.to_vec();
    *destination.last_mut().expect("validated") = new_name.into();
    let source = slots(paths, parts, directory)?;
    let target = slots(paths, &destination, directory)?;
    if source.len() != target.len() {
        return Err(VaultError::Conflict(
            "改名前后关联数据的范围不同，请核对文件类型。".into(),
        ));
    }
    source
        .into_iter()
        .zip(target)
        .map(|((kind, from), (after, to))| {
            if kind != after || from.parent() != to.parent() {
                return Err(VaultError::Conflict(
                    "改名前后关联数据的范围不同，请核对文件类型。".into(),
                ));
            }
            Ok((kind, PathMove { from, to }))
        })
        .collect()
}

/// Recreate even *empty* slots from trusted roots when verifying a plan. A
/// later occupant at an unplanned position invalidates the original evidence.
pub(crate) fn rename_slots(
    app_data: &Path,
    root: &Path,
    vault_id: &str,
    parts: &[String],
    new_name: &str,
    directory: bool,
) -> Result<Vec<PathMove>, VaultError> {
    let paths = log_paths(app_data, root, vault_id);
    Ok(pairs(&paths, parts, new_name, directory)?
        .into_iter()
        .map(|(_, item)| item)
        .collect())
}

pub(crate) fn plan_rename(
    app_data: &Path,
    root: &Path,
    vault_id: &str,
    parts: &[String],
    new_name: &str,
    directory: bool,
) -> Result<Vec<PathMove>, VaultError> {
    let paths = log_paths(app_data, root, vault_id);
    let mut moves = Vec::new();
    for (kind, item) in pairs(&paths, parts, new_name, directory)? {
        if let Err(error) = migration::check_destination(&item.from, &item.to) {
            if matches!(error, VaultError::AlreadyExists(_)) {
                validate_tree(&item.to, kind, !directory, vault_id)?;
                return Err(VaultError::AlreadyExists(format!(
                    "“{new_name}”仍有恢复记录，请在书库恢复中核对或换名。"
                )));
            }
            return Err(error);
        }
        if item.from.try_exists()? {
            if !directory && kind != paths.file_kind(parts)? {
                return Err(VaultError::Conflict(
                    "原位置有不同类型的草稿，请先核对。".into(),
                ));
            }
            validate_tree(&item.from, kind, !directory, vault_id)?;
            moves.push(item);
        }
    }
    Ok(moves)
}

/// A single file or ordinary subtree may leave drafts behind. Never recurse
/// through a book's private metadata, nested books or invisible foreign data.
pub(crate) fn check_deletion(
    scope: &WriteScope<'_>,
    parts: &[String],
    source: &Path,
) -> Result<(), VaultError> {
    let directory = fs::symlink_metadata(source)?.is_dir();
    for (kind, path) in source_slots(scope, parts, directory)? {
        if path.try_exists()? {
            validate_tree(&path, kind, !directory, scope.id)?;
        }
    }
    let mut pending = vec![source.to_owned()];
    while let Some(path) = pending.pop() {
        let meta = fs::symlink_metadata(&path)?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if name == LORE_DIR && meta.is_dir() && path.parent() == Some(source) && parts.len() == 1 {
            check_book_data(&path)?;
        } else if meta.is_dir() && is_visible_entry(name) {
            for entry in fs::read_dir(&path)? {
                pending.push(entry?.path());
            }
        } else if !meta.is_file() || !is_visible_entry(name) || md_stem(name).is_none() {
            return Err(VaultError::Conflict(format!(
                "包含非书稿条目，请先在文件管理器中核对：{}",
                path.display()
            )));
        }
    }
    Ok(())
}

fn check_book_data(path: &Path) -> Result<(), VaultError> {
    // Reading a title tolerates extensions. Recursively deleting them cannot.
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct KnownMarker {
        version: u32,
        title: String,
    }
    let mut has_marker = false;
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let child = entry.path();
        let kind = entry.file_type()?;
        if entry.file_name() == "recovery"
            && kind.is_dir()
            && fs::read_dir(&child)?.next().is_none()
        {
            continue;
        }
        if entry.file_name() == "book.json" && kind.is_file() {
            let bytes = fs::read(&child)?;
            if bytes.trim_ascii_start().starts_with(b"{")
                && serde_json::from_slice::<KnownMarker>(&bytes)
                    .is_ok_and(|meta| meta.version == 1 && !meta.title.trim().is_empty())
            {
                has_marker = true;
                continue;
            }
        }
        return Err(VaultError::Conflict(format!(
            "书内仍有恢复记录或无法确认的关联数据，删除前请先核对：{}",
            child.display()
        )));
    }
    if !has_marker {
        return Err(VaultError::Conflict(format!(
            "书籍标记缺失，删除前请先核对 {}",
            path.display()
        )));
    }
    Ok(())
}
