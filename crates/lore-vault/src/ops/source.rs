//! Bind a confirmation to one vault, one path and the reviewed objects. The
//! visible tree digest is independent of its own name so a move can be checked
//! again before committing a receipt or cleaning any hidden files.
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use lore_core::text::sha256_hex;

use crate::mutation::WriteScope;
use crate::paths::{
    CONTENT_DIR, LORE_DIR, book_data_exists, check_no_symlink, resolve_path, reviewed_snapshot,
    snapshot, validate_rel,
};
use crate::recovery::source_slots;
use crate::{SourceVersion, VaultError};

struct Source {
    token: String,
    visible: String,
}

/// A volume or chapter does not include its book marker in its subtree. Bind
/// both destructive confirmation and any pending move to that external evidence.
pub(crate) fn content_marker(root: &Path, parts: &[String]) -> Result<Option<String>, VaultError> {
    if parts.len() < 3 || parts[1] != CONTENT_DIR {
        return Ok(None);
    }
    let book = check_no_symlink(root, &parts[..1])?;
    if !book_data_exists(&book)? {
        return Ok(None);
    }
    if !crate::scan::known_book(&book) {
        return Err(VaultError::Conflict(format!(
            "书籍标记缺失或无法识别，请先核对 {}",
            book.display()
        )));
    }
    snapshot(&book.join(LORE_DIR).join("book.json"), false).map(Some)
}

fn inspect(
    scope: &WriteScope<'_>,
    rel: &str,
    accepted: &[SourceVersion],
) -> Result<Source, VaultError> {
    let (path, parts) = resolve_path(&scope.root, rel).map_err(|error| match error {
        VaultError::NotFound(_) if !accepted.is_empty() => {
            VaultError::Conflict(format!("原件已移走，请核对：{rel}"))
        }
        other => other,
    })?;
    let directory = fs::symlink_metadata(&path)?.is_dir();
    let mut versions = HashMap::with_capacity(accepted.len());
    for item in accepted {
        if item.provider_identity.is_some()
            || validate_rel(&item.rel_path).is_err()
            || !item
                .rel_path
                .rsplit('/')
                .next()
                .is_some_and(|name| lore_core::md_stem(name).is_some())
            || versions
                .insert(scope.root.join(&item.rel_path), &item.version)
                .is_some()
        {
            return Err(VaultError::Conflict(format!(
                "无法核对已打开的文档：{}",
                item.rel_path
            )));
        }
    }
    let visible = reviewed_snapshot(&path, versions)?;
    let mut bytes = b"lore.source.v1".to_vec();
    let mut field = |data: &[u8]| {
        bytes.extend_from_slice(&(data.len() as u64).to_le_bytes());
        bytes.extend_from_slice(data);
    };
    field(scope.id.as_bytes());
    field(scope.root.as_os_str().as_encoded_bytes());
    field(rel.as_bytes());
    field(visible.as_bytes());
    field(
        content_marker(&scope.root, &parts)?
            .unwrap_or_default()
            .as_bytes(),
    );
    for (kind, slot) in source_slots(scope, &parts, directory)? {
        field(kind.as_str().as_bytes());
        field(slot.as_os_str().as_encoded_bytes());
        field(optional_snapshot(&slot)?.as_bytes());
    }
    Ok(Source {
        token: sha256_hex(&bytes),
        visible,
    })
}

fn optional_snapshot(slot: &Path) -> Result<String, VaultError> {
    match fs::symlink_metadata(slot) {
        Ok(_) => snapshot(slot, false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn source_token(
    scope: &WriteScope<'_>,
    rel: &str,
    accepted: &[SourceVersion],
) -> Result<String, VaultError> {
    crate::journal::guard(scope.data, &scope.root, scope.id, rel)?;
    Ok(inspect(scope, rel, accepted)?.token)
}

pub(crate) fn verify(
    scope: &WriteScope<'_>,
    rel: &str,
    expected: &str,
) -> Result<String, VaultError> {
    let source = inspect(scope, rel, &[])?;
    if source.token != expected {
        return Err(VaultError::Conflict(format!(
            "原件或关联数据已变化，请重新核对：{rel}"
        )));
    }
    Ok(source.visible)
}
