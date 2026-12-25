use std::fs;
use std::path::{Path, PathBuf};

use lore_core::{
    chapter_location, read_text_file, write_text_atomic, write_text_atomic_checked, write_text_new,
};

use crate::error::VaultError;
use crate::migration::{self, PathMove};
use crate::model::{BookMeta, CreateResult, RenameResult, TreeResult, VaultTree};
use crate::paths::{
    CONTENT_DIR, LORE_DIR, canonical_root, child_path, clean_title, exists, is_real_dir,
    is_real_file, resolve_dir, resolve_path, resolve_path_allow_missing_last, sanitize_stem,
    strip_md_extension, trash_sibling, unique_child, validate_entry_name,
};
use crate::scan::{has_book_marker, scan_vault};
use crate::self_writes::{SelfWrite, note_self_write};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Chapter,
    Document,
}

impl FileKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FileKind::Chapter => "chapter",
            FileKind::Document => "document",
        }
    }
}

fn scan(root: &Path) -> Result<VaultTree, VaultError> {
    scan_vault(root)
}

/// Tell the watcher about an entry the app created, renamed or removed in its
/// directory: the watcher reports that directory along with the entry.
pub(crate) fn note_entry(write: SelfWrite<'_>) {
    if let Some(parent) = write.path().parent() {
        note_self_write(SelfWrite::Directory(parent));
    }
    note_self_write(write);
}

fn book_is_valid(root: &Path, rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    parts.len() == 1 && is_real_dir(&root.join(parts[0])) && has_book_marker(&root.join(parts[0]))
}

pub fn resolve_content_path(root: &Path, rel: &str) -> Result<(PathBuf, FileKind), VaultError> {
    let real_root = canonical_root(root)?;
    let (path, parts) = resolve_path(&real_root, rel)?;
    if !is_real_file(&path) {
        return Err(VaultError::NotFound(rel.to_string()));
    }
    if lore_core::md_stem(&parts.last().cloned().unwrap_or_default()).is_none() {
        return Err(VaultError::UnsupportedFormat(format!(
            "只有 .md 文件可以在编辑器中打开：{rel}"
        )));
    }
    let kind = if parts.len() >= 3 && book_is_valid(&real_root, &parts[0]) {
        let book_rel: PathBuf = parts[1..].iter().collect();
        if chapter_location(&book_rel).is_some() {
            FileKind::Chapter
        } else {
            FileKind::Document
        }
    } else {
        FileKind::Document
    };
    Ok((path, kind))
}

/// Resolve a Markdown content path for an explicit overwrite. Same validation
/// and kind classification as [`resolve_content_path`], except the final file
/// may be absent (recreating a file removed externally); its parent directory
/// chain must still exist and be free of symlinks.
pub fn resolve_content_path_allow_missing(
    root: &Path,
    rel: &str,
) -> Result<(PathBuf, FileKind), VaultError> {
    let real_root = canonical_root(root)?;
    let (path, parts) = resolve_path_allow_missing_last(&real_root, rel)?;
    if lore_core::md_stem(&parts.last().cloned().unwrap_or_default()).is_none() {
        return Err(VaultError::UnsupportedFormat(format!(
            "只有 .md 文件可以在编辑器中打开：{rel}"
        )));
    }
    let kind = if parts.len() >= 3 && book_is_valid(&real_root, &parts[0]) {
        let book_rel: PathBuf = parts[1..].iter().collect();
        if chapter_location(&book_rel).is_some() {
            FileKind::Chapter
        } else {
            FileKind::Document
        }
    } else {
        FileKind::Document
    };
    Ok((path, kind))
}

pub fn content_kind(root: &Path, rel: &str) -> Result<FileKind, VaultError> {
    resolve_content_path(root, rel).map(|(_, kind)| kind)
}

fn update_book_title(book_dir: &Path, title: &str) -> Result<(), VaultError> {
    let path = book_dir.join(LORE_DIR).join("book.json");
    let file = read_text_file(&path)?;
    // A damaged or newer marker is not an empty book. Preserve it and roll back.
    let mut meta = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&file.text)
        .ok()
        .filter(|map| !file.lossy && map.get("version").is_none_or(|v| v == 1))
        .ok_or_else(|| {
            VaultError::UnsupportedFormat("书籍标记损坏或版本不支持，已保留原件".into())
        })?;
    meta.insert("version".into(), 1.into());
    meta.insert("title".into(), title.into());
    let json = serde_json::to_string_pretty(&meta).map_err(std::io::Error::other)?;
    write_text_atomic_checked(
        &path,
        &format!("{json}\n"),
        Some(file.mtime_ms),
        Some(&file.hash),
    )?;
    Ok(())
}

pub fn create_book(root: &Path, name: &str) -> Result<CreateResult, VaultError> {
    let root = canonical_root(root)?;
    let name = validate_entry_name(name)?;
    let target = root.join(&name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name));
    }
    let staging = crate::paths::staging_sibling(&target)?;
    fs::create_dir(&staging)?;
    let build = (|| -> Result<(), VaultError> {
        fs::create_dir(staging.join(LORE_DIR))?;
        fs::create_dir(staging.join(CONTENT_DIR))?;
        let meta =
            serde_json::to_string_pretty(&BookMeta::new(&name)).map_err(std::io::Error::other)?;
        write_text_new(
            &staging.join(LORE_DIR).join("book.json"),
            &format!("{meta}\n"),
        )?;
        Ok(())
    })();
    if let Err(err) = build {
        let _ = crate::paths::remove_path(&staging);
        return Err(err);
    }
    if let Err(err) = fs::rename(&staging, &target) {
        let _ = crate::paths::remove_path(&staging);
        return Err(VaultError::Io(err));
    }
    note_self_write(SelfWrite::Directory(&target));
    Ok(CreateResult {
        tree: scan(&root)?,
        rel_path: name,
    })
}

fn resolve_book(root: &Path, book_rel_path: &str) -> Result<(PathBuf, String), VaultError> {
    let (book, parts) = resolve_path(root, book_rel_path)?;
    if parts.len() != 1 || !is_real_dir(&book) || !has_book_marker(&book) {
        return Err(VaultError::InvalidPath(format!(
            "不是书目录：{book_rel_path}"
        )));
    }
    Ok((book, parts[0].clone()))
}

pub fn create_volume(
    root: &Path,
    book_rel_path: &str,
    name: &str,
) -> Result<CreateResult, VaultError> {
    let real_root = canonical_root(root)?;
    let (book, book_name) = resolve_book(&real_root, book_rel_path)?;
    let name = validate_entry_name(name)?;
    let name_for_error = name.clone();
    let content = book.join(CONTENT_DIR);
    if !is_real_dir(&content) {
        fs::create_dir(&content)?;
        note_entry(SelfWrite::Directory(&content));
    }
    let target = content.join(&name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name_for_error));
    }
    fs::create_dir(&target)?;
    note_entry(SelfWrite::Directory(&target));
    Ok(CreateResult {
        tree: scan(&real_root)?,
        rel_path: format!("{book_name}/{CONTENT_DIR}/{name}"),
    })
}

pub fn create_chapter(
    root: &Path,
    book_rel_path: &str,
    title: &str,
    volume: Option<&str>,
) -> Result<CreateResult, VaultError> {
    let real_root = canonical_root(root)?;
    let (book, book_name) = resolve_book(&real_root, book_rel_path)?;
    let title = clean_title(title, "章节")?;
    let content = book.join(CONTENT_DIR);
    let (parent, parent_rel) = match volume {
        Some(volume_name) => {
            let volume_name = validate_entry_name(volume_name)?;
            let dir = content.join(&volume_name);
            if !is_real_dir(&dir) {
                return Err(VaultError::NotFound(format!(
                    "卷不存在：{book_name}/{CONTENT_DIR}/{volume_name}"
                )));
            }
            let rel = format!("{book_name}/{CONTENT_DIR}/{volume_name}");
            (dir, rel)
        }
        None => (content.clone(), format!("{book_name}/{CONTENT_DIR}")),
    };
    let stem = sanitize_stem(&title, "未命名章节");
    let file_name = format!("{stem}.md");
    let target = parent.join(&file_name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(format!(
            "{parent_rel}/{file_name}"
        )));
    }
    // Only once the request is known to stand: a refusal must not leave a
    // `正文` folder behind that the caller never got a tree for.
    if !is_real_dir(&content) {
        fs::create_dir(&content)?;
        note_entry(SelfWrite::Directory(&content));
    }
    let saved = write_text_new(&target, &format!("# {title}\n"))?;
    note_entry(SelfWrite::Content {
        path: &target,
        hash: &saved.hash,
    });
    Ok(CreateResult {
        tree: scan(&real_root)?,
        rel_path: format!("{parent_rel}/{file_name}"),
    })
}

fn ensure_ordinary_parent(
    root: &Path,
    parent_rel: Option<&str>,
) -> Result<(PathBuf, Vec<String>), VaultError> {
    let (parent, parts) = resolve_dir(root, parent_rel)?;
    if !parts.is_empty()
        && book_is_valid(root, &parts[0])
        && parts.len() >= 2
        && parts[1] == CONTENT_DIR
    {
        return Err(VaultError::InvalidPath(
            "不能在正文的章节区域新建普通目录或文档".to_string(),
        ));
    }
    Ok((parent, parts))
}

pub fn create_directory(
    root: &Path,
    parent_rel: Option<&str>,
    name: &str,
) -> Result<CreateResult, VaultError> {
    let real_root = canonical_root(root)?;
    let name = validate_entry_name(name)?;
    let (parent, parts) = ensure_ordinary_parent(&real_root, parent_rel)?;
    let target = child_path(&parent, &name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(name));
    }
    fs::create_dir(&target)?;
    note_entry(SelfWrite::Directory(&target));
    let mut rel_parts = parts;
    rel_parts.push(name);
    Ok(CreateResult {
        tree: scan(&real_root)?,
        rel_path: rel_parts.join("/"),
    })
}

pub fn create_document(
    root: &Path,
    parent_rel: Option<&str>,
    title: &str,
) -> Result<CreateResult, VaultError> {
    let real_root = canonical_root(root)?;
    let title = clean_title(title, "文档")?;
    let (parent, mut parts) = ensure_ordinary_parent(&real_root, parent_rel)?;
    let stem = sanitize_stem(&title, "未命名文档");
    let file_name = format!("{stem}.md");
    let target = parent.join(&file_name);
    if exists(&target) {
        return Err(VaultError::AlreadyExists(format!(
            "{}/{file_name}",
            parts.join("/")
        )));
    }
    let saved = write_text_new(&target, "")?;
    note_entry(SelfWrite::Content {
        path: &target,
        hash: &saved.hash,
    });
    parts.push(file_name.clone());
    Ok(CreateResult {
        tree: scan(&real_root)?,
        rel_path: parts.join("/"),
    })
}

pub fn rename_entry(
    app_data_dir: &Path,
    root: &Path,
    vault_id: &str,
    rel_path: &str,
    new_name: &str,
) -> Result<RenameResult, VaultError> {
    let guard = migration::lock();
    let real_root = canonical_root(root)?;
    let (source, mut parts) = resolve_path(&real_root, rel_path)?;
    let file_type = fs::symlink_metadata(&source)?.file_type();
    let name = if file_type.is_file() {
        if lore_core::md_stem(parts.last().expect("validated")).is_none() {
            return Err(VaultError::UnsupportedFormat(format!(
                "只能重命名 Markdown 内容文件：{rel_path}"
            )));
        }
        let stem = sanitize_stem(&strip_md_extension(new_name), "未命名");
        format!("{stem}.md")
    } else if file_type.is_dir() {
        let name = validate_entry_name(new_name)?;
        if parts.len() == 2
            && (parts[1] == CONTENT_DIR || name == CONTENT_DIR)
            && is_real_dir(&real_root.join(&parts[0]).join(LORE_DIR))
        {
            return Err(VaultError::InvalidPath(
                "不能通过重命名更改正文目录".to_string(),
            ));
        }
        name
    } else {
        return Err(VaultError::InvalidPath(format!(
            "不支持的条目类型：{rel_path}"
        )));
    };
    if parts.last() == Some(&name) {
        drop(guard);
        return Ok(RenameResult {
            tree: scan(&real_root)?,
            rel_path: rel_path.to_string(),
        });
    }
    let entry = PathMove::sibling(source, &name)?;
    let is_book = parts.len() == 1 && file_type.is_dir() && has_book_marker(&entry.from);
    let mut moves = crate::recovery::plan_rename(
        app_data_dir,
        &real_root,
        vault_id,
        &parts,
        &name,
        file_type.is_dir(),
    )?;
    moves.push(entry);
    let PathMove {
        from: source,
        to: target,
    } = moves.last().expect("entry move");
    migration::apply(&moves, || {
        if is_book {
            update_book_title(target, &name)?;
        }
        Ok(())
    })?;
    *parts.last_mut().expect("validated") = name;
    // Recorded only now: a book whose metadata could not be rewritten is put
    // back above, and nothing of it may stay recorded as gone.
    if !exists(source) {
        note_entry(SelfWrite::Removed(source));
    }
    if file_type.is_dir() {
        note_entry(SelfWrite::Directory(target));
    } else if let Ok(file) = read_text_file(target) {
        note_entry(SelfWrite::Content {
            path: target,
            hash: &file.hash,
        });
    }
    drop(guard);
    Ok(RenameResult {
        tree: scan(&real_root)?,
        rel_path: parts.join("/"),
    })
}

pub fn rename_chapter_title(
    root: &Path,
    rel_path: &str,
    title: &str,
) -> Result<TreeResult, VaultError> {
    let real_root = canonical_root(root)?;
    let kind = content_kind(&real_root, rel_path)?;
    if kind != FileKind::Chapter {
        return Err(VaultError::InvalidPath(format!("不是章节：{rel_path}")));
    }
    let title = clean_title(title, "章节")?;
    let (path, _) = resolve_path(&real_root, rel_path)?;
    let file = read_text_file(&path)?;
    if file.needs_notice() {
        return Err(VaultError::NeedsNormalization(format!(
            "请先在编辑器中确认保存编码转换，再修改章节标题：{rel_path}"
        )));
    }
    let content = rewrite_chapter_title(&file.text, &title);
    let saved = write_text_atomic(&path, &content, Some(file.mtime_ms))?;
    note_self_write(SelfWrite::Content {
        path: &path,
        hash: &saved.hash,
    });
    Ok(TreeResult {
        tree: scan(&real_root)?,
    })
}

fn rewrite_chapter_title(text: &str, title: &str) -> String {
    let heading = format!("# {title}");
    if let Some((first, rest)) = text.split_once('\n') {
        if first.starts_with("# ") {
            return format!("{heading}\n{rest}");
        }
        // A chapter without a title line keeps its body untouched: adding the
        // heading must not introduce an empty first paragraph.
        return format!("{heading}\n{text}");
    }
    if text.starts_with("# ") || text.is_empty() {
        format!("{heading}\n")
    } else {
        format!("{heading}\n{text}")
    }
}

pub fn delete_entry(root: &Path, rel_path: &str) -> Result<TreeResult, VaultError> {
    let real_root = canonical_root(root)?;
    let (source, parts) = resolve_path(&real_root, rel_path)?;
    if parts.len() == 2 && book_is_valid(&real_root, &parts[0]) && parts[1] == CONTENT_DIR {
        return Err(VaultError::InvalidPath("不能删除正文目录".to_string()));
    }
    let trash = trash_sibling(&source)?;
    fs::rename(&source, &trash)?;
    note_entry(SelfWrite::Removed(&source));
    // The entry has already disappeared from its visible location. A cleanup
    // failure leaves only an ignored hidden directory, never a half-deleted tree.
    let _ = crate::paths::remove_path(&trash);
    Ok(TreeResult {
        tree: scan(&real_root)?,
    })
}

/// Helpers shared with import functions and tests.
pub(crate) fn ordinary_parent_for_import(
    root: &Path,
    parent_rel: Option<&str>,
) -> Result<(PathBuf, Vec<String>), VaultError> {
    ensure_ordinary_parent(root, parent_rel)
}

pub(crate) fn unique_document_target(parent: &Path, title: &str) -> PathBuf {
    let stem = sanitize_stem(title, "未命名文档");
    unique_child(parent, &stem, ".md")
}

#[cfg(test)]
mod tests;
