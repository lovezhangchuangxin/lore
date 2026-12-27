use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::VaultError;

mod manifest;
mod snapshot;
mod staging;
pub(crate) use manifest::Manifest;
pub(crate) use snapshot::{reviewed_snapshot, snapshot};
pub(crate) use staging::{Stage, staged};

pub const LORE_DIR: &str = ".lore";
pub const CONTENT_DIR: &str = "正文";

/// Protect aliases on case-insensitive and normalization-insensitive volumes.
/// On a case-sensitive volume we may conservatively block a second spelling.
pub(crate) fn overlaps(a: &str, b: &str) -> bool {
    use unicode_normalization::UnicodeNormalization;
    let key = |s: &str| s.to_lowercase().nfc().collect::<String>();
    let a = key(a);
    let b = key(b);
    Path::new(&a).starts_with(&b) || Path::new(&b).starts_with(&a)
}

pub fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// Entries the scanner may expose must also be addressable by the path
/// resolver; otherwise a row would appear in the tree that cannot be opened.
pub fn is_visible_entry(name: &str) -> bool {
    !is_hidden(name) && validate_rel(name).is_ok()
}

/// A book's recovery namespace can only be absent when the filesystem
/// explicitly says so. An inaccessible or redirected directory is ambiguous.
pub(crate) fn book_data_exists(book: &Path) -> Result<bool, VaultError> {
    let path = book.join(LORE_DIR);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(VaultError::Conflict(format!(
            "书内数据目录异常，请核对 {}",
            path.display()
        ))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_dir() && !meta.file_type().is_symlink())
        .unwrap_or(false)
}

pub fn is_real_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_file() && !meta.file_type().is_symlink())
        .unwrap_or(false)
}

pub fn canonical_root(root: &Path) -> Result<PathBuf, VaultError> {
    let display = root.display().to_string();
    let real = fs::canonicalize(root).map_err(|_| VaultError::NotADirectory(display.clone()))?;
    if !real.is_dir() {
        return Err(VaultError::NotADirectory(display));
    }
    Ok(real)
}

pub fn validate_rel(rel: &str) -> Result<Vec<String>, VaultError> {
    if rel.is_empty() || rel.contains('\\') || rel.starts_with('/') {
        return Err(VaultError::InvalidPath(rel.to_string()));
    }
    let mut parts = Vec::new();
    for part in rel.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.starts_with('.')
            || part.ends_with(' ')
            || part.ends_with('.')
            || part.chars().any(|ch| ch.is_control())
        {
            return Err(VaultError::InvalidPath(rel.to_string()));
        }
        parts.push(part.to_string());
    }
    Ok(parts)
}

/// Resolve a vault-relative path without following symlinks. The root is
/// canonicalized once; every path component below it is checked explicitly.
pub fn resolve_path(root: &Path, rel: &str) -> Result<(PathBuf, Vec<String>), VaultError> {
    let parts = validate_rel(rel)?;
    let mut current = canonical_root(root)?;
    for (index, part) in parts.iter().enumerate() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(VaultError::InvalidPath(format!(
                        "symbolic links are not supported: {rel}"
                    )));
                }
                let last = index + 1 == parts.len();
                if !last && !meta.file_type().is_dir() {
                    return Err(VaultError::InvalidPath(rel.to_string()));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(VaultError::NotFound(rel.to_string()));
            }
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
    Ok((current, parts))
}

/// Resolve a possibly absent data path, checking each existing ancestor.
pub(crate) fn check_no_symlink(root: &Path, parts: &[String]) -> Result<PathBuf, VaultError> {
    let mut current = root.to_path_buf();
    let last = parts.len().saturating_sub(1);
    for (index, part) in parts.iter().enumerate() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(VaultError::InvalidPath(format!(
                        "symbolic links are not supported: {}",
                        parts.join("/")
                    )));
                }
                if index < last && !meta.file_type().is_dir() {
                    return Err(VaultError::InvalidPath(parts.join("/")));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
    Ok(current)
}

/// Resolve a vault-relative path whose final component may be absent. Parent
/// components must exist as real directories and no component may be a
/// symlink; used by explicit overwrite saves to recreate a deleted file.
pub fn resolve_path_allow_missing_last(
    root: &Path,
    rel: &str,
) -> Result<(PathBuf, Vec<String>), VaultError> {
    let parts = validate_rel(rel)?;
    let mut current = canonical_root(root)?;
    let last_index = parts.len() - 1;
    for (index, part) in parts.iter().enumerate() {
        current.push(part);
        let last = index == last_index;
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(VaultError::InvalidPath(format!(
                        "symbolic links are not supported: {rel}"
                    )));
                }
                if last {
                    if !meta.file_type().is_file() {
                        return Err(VaultError::InvalidPath(format!("not a file: {rel}")));
                    }
                } else if !meta.file_type().is_dir() {
                    return Err(VaultError::InvalidPath(rel.to_string()));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                if last {
                    return Ok((current, parts));
                }
                return Err(VaultError::NotFound(rel.to_string()));
            }
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
    Ok((current, parts))
}

/// Resolve an existing real directory (`rel == None` means the vault root).
pub fn resolve_dir(root: &Path, rel: Option<&str>) -> Result<(PathBuf, Vec<String>), VaultError> {
    let Some(rel) = rel else {
        return Ok((canonical_root(root)?, Vec::new()));
    };
    let (path, parts) = resolve_path(root, rel)?;
    if !is_real_dir(&path) {
        return Err(VaultError::InvalidPath(format!("not a directory: {rel}")));
    }
    Ok((path, parts))
}

pub fn validate_entry_name(input: &str) -> Result<String, VaultError> {
    let name = input.trim();
    if name.is_empty() {
        return Err(VaultError::InvalidName("名称不能为空".to_string()));
    }
    if name.chars().count() > 120 || name.len() > 240 {
        return Err(VaultError::InvalidName("名称过长".to_string()));
    }
    if name.starts_with('.') || name.ends_with('.') || name.ends_with(' ') {
        return Err(VaultError::InvalidName(
            "名称不能以点开头，也不能以点或空格结尾".to_string(),
        ));
    }
    if name.chars().any(|ch| {
        ch.is_control() || matches!(ch, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*')
    }) {
        return Err(VaultError::InvalidName(
            "名称包含不能用于文件名的字符".to_string(),
        ));
    }
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if reserved {
        return Err(VaultError::InvalidName("名称是系统保留名".to_string()));
    }
    Ok(name.to_string())
}

pub fn clean_title(input: &str, what: &str) -> Result<String, VaultError> {
    let title = input.trim();
    if title.is_empty() {
        return Err(VaultError::InvalidName(format!("{what}标题不能为空")));
    }
    if title.chars().count() > 300 {
        return Err(VaultError::InvalidName(format!("{what}标题过长")));
    }
    if title.chars().any(|ch| ch.is_control()) {
        return Err(VaultError::InvalidName(format!(
            "{what}标题不能包含控制字符或换行"
        )));
    }
    Ok(title.to_string())
}

/// Make a file-name stem from a title. The displayed heading keeps the original
/// title; only characters the filesystem rejects are replaced.
pub fn sanitize_stem(title: &str, fallback: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let mut trimmed = out.trim().trim_matches('.').trim().to_string();
    while trimmed.starts_with('.') {
        trimmed.remove(0);
    }
    if trimmed.is_empty() {
        trimmed = fallback.to_string();
    }
    let upper = trimmed
        .split('.')
        .next()
        .unwrap_or(&trimmed)
        .to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        trimmed.insert(0, '_');
    }
    const MAX_BYTES: usize = 180;
    if trimmed.len() > MAX_BYTES {
        let mut cut = 0usize;
        for (index, ch) in trimmed.char_indices() {
            if index + ch.len_utf8() > MAX_BYTES {
                break;
            }
            cut = index + ch.len_utf8();
        }
        trimmed.truncate(cut);
        trimmed = trimmed.trim().trim_end_matches('.').to_string();
        if trimmed.is_empty() {
            trimmed = fallback.to_string();
        }
    }
    trimmed
}

pub fn strip_md_extension(input: &str) -> String {
    let trimmed = input.trim();
    match trimmed
        .len()
        .checked_sub(3)
        .and_then(|start| trimmed.get(start..))
    {
        Some(ext) if ext.eq_ignore_ascii_case(".md") => trimmed[..trimmed.len() - 3].to_string(),
        _ => trimmed.to_string(),
    }
}

pub fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

pub fn unique_child(parent: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = parent.join(format!("{stem}{ext}"));
    if !exists(&first) {
        return first;
    }
    for index in 2..10_000 {
        let candidate = parent.join(format!("{stem} ({index}){ext}"));
        if !exists(&candidate) {
            return candidate;
        }
    }
    parent.join(format!("{stem} (overflow){ext}"))
}

fn unique_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}-{nanos}", std::process::id())
}

pub fn staging_sibling(target: &Path) -> Result<PathBuf, VaultError> {
    let parent = target
        .parent()
        .ok_or_else(|| VaultError::InvalidPath(target.display().to_string()))?;
    Ok(parent.join(format!(".lore-staging-{}", unique_token())))
}

pub fn trash_sibling(target: &Path) -> Result<PathBuf, VaultError> {
    let parent = target
        .parent()
        .ok_or_else(|| VaultError::InvalidPath(target.display().to_string()))?;
    Ok(parent.join(format!(".lore-trash-{}", unique_token())))
}
