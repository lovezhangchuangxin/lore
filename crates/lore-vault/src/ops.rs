use std::fs;
use std::path::{Path, PathBuf};

use lore_core::{SaveResult, chapter_location, read_text_file, write_text_atomic, write_text_new};

use crate::error::VaultError;
use crate::migration::{self, PathMove};
use crate::model::BookMeta;
use crate::mutation::{MutationEffect, MutationReceipt, WriteScope};
use crate::paths::{
    CONTENT_DIR, LORE_DIR, book_data_exists, canonical_root, clean_title, exists, is_real_dir,
    is_real_file, resolve_dir, resolve_path, resolve_path_allow_missing_last, sanitize_stem,
    strip_md_extension, trash_sibling, validate_entry_name,
};
use crate::scan::has_book_marker;
use crate::self_writes::{SelfWrite, note_self_write};

mod source;
pub(crate) use source::{content_marker, source_token, verify};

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

/// Missing IPC parameters must never silently grant overwrite authority.
#[derive(Debug, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub enum SaveMode {
    Checked(SaveResult),
    Overwrite(SaveResult),
}

pub(crate) fn save_content(
    scope: &WriteScope<'_>,
    rel: &str,
    text: &str,
    mode: SaveMode,
) -> Result<SaveResult, VaultError> {
    let (path, parts) =
        resolve_path_allow_missing_last(&scope.root, rel).map_err(|err| match err {
            VaultError::NotFound(_) => VaultError::Conflict("文件所在目录已被移动或删除。".into()),
            other => other,
        })?;
    if lore_core::md_stem(parts.last().expect("validated")).is_none() {
        return Err(VaultError::UnsupportedFormat(format!(
            "只能保存 Markdown 文件：{rel}"
        )));
    }
    // Explicit overwrite waives the editor baseline only. Protect edits made
    // while staging, and never replace a file recreated during that interval.
    let expected = match mode {
        SaveMode::Checked(version) => Some(version),
        SaveMode::Overwrite(baseline) => {
            if !crate::recovery::valid_version(&baseline) {
                return Err(VaultError::Conflict("覆盖缺少打开时的有效版本。".into()));
            }
            if path.try_exists()? {
                let on_disk = read_text_file(&path)?.version();
                if on_disk.file_key != baseline.file_key {
                    return Err(VaultError::Conflict(
                        "原位置已是另一文件，不能覆盖。请另存或重新打开核对。".into(),
                    ));
                }
                Some(on_disk)
            } else {
                crate::recovery::verify_recreation(scope, rel, &baseline)?;
                None
            }
        }
    };
    commit_content(&path, text, expected.as_ref())
}

fn commit_content(
    path: &Path,
    text: &str,
    expected: Option<&SaveResult>,
) -> Result<SaveResult, VaultError> {
    let result = match expected {
        Some(version) => write_text_atomic(path, text, version)?,
        None => write_text_new(path, text).map_err(|error| match error {
            lore_core::CoreError::AlreadyExists(_) => {
                VaultError::Conflict("文件已被重新创建，请核对后再保存。".into())
            }
            other => other.into(),
        })?,
    };
    note_self_write(SelfWrite::Content {
        path,
        hash: &result.hash,
    });
    Ok(result)
}

pub fn content_kind(root: &Path, rel: &str) -> Result<FileKind, VaultError> {
    resolve_content_path(root, rel).map(|(_, kind)| kind)
}

pub(crate) fn create_book(
    scope: &WriteScope<'_>,
    name: &str,
) -> Result<MutationReceipt, VaultError> {
    let name = validate_entry_name(name)?;
    let target = scope.vacant(&name, true)?;
    crate::paths::staged(
        &target,
        |stage| {
            let lore = stage.root().join(LORE_DIR);
            stage.directory(&lore)?;
            stage.directory(&stage.root().join(CONTENT_DIR))?;
            let meta = serde_json::to_string_pretty(&BookMeta::new(&name))
                .map_err(std::io::Error::other)?;
            stage.write(&lore.join("book.json"), &format!("{meta}\n"))?;
            Ok(())
        },
        || scope.vacant(&name, true),
    )?;
    Ok(MutationReceipt::created(name))
}

fn resolve_book(root: &Path, book_rel_path: &str) -> Result<(PathBuf, String), VaultError> {
    let (book, parts) = resolve_path(root, book_rel_path)?;
    if parts.len() != 1 || !is_real_dir(&book) || !crate::scan::known_book(&book) {
        return Err(VaultError::InvalidPath(format!(
            "不是书目录：{book_rel_path}"
        )));
    }
    Ok((book, parts[0].clone()))
}

// When 正文 is absent, publish it together with its first child. A refused
// operation or process exit must not leave a half-created visible hierarchy.
fn create_in_book(
    scope: &WriteScope<'_>,
    book: &str,
    volume: Option<&str>,
    leaf: &str,
    body: Option<&str>,
) -> Result<MutationReceipt, VaultError> {
    let (book_dir, book_name) = resolve_book(&scope.root, book)?;
    let content = book_dir.join(CONTENT_DIR);
    let parent = match volume {
        Some(volume) => {
            let volume = validate_entry_name(volume)?;
            if !is_real_dir(&content) || !is_real_dir(&content.join(&volume)) {
                return Err(VaultError::NotFound(format!(
                    "卷不存在：{book_name}/{CONTENT_DIR}/{volume}"
                )));
            }
            format!("{book_name}/{CONTENT_DIR}/{volume}")
        }
        None => format!("{book_name}/{CONTENT_DIR}"),
    };
    let rel = format!("{parent}/{leaf}");
    let target = scope.vacant(&rel, body.is_none())?;
    let hash = if is_real_dir(&content) {
        match body {
            Some(body) => Some(write_text_new(&target, body)?.hash),
            None => {
                fs::create_dir(&target)?;
                None
            }
        }
    } else {
        let hash = crate::paths::staged(
            &content,
            |stage| {
                let path = stage.root().join(leaf);
                match body {
                    Some(body) => Ok(Some(stage.write(&path, body)?)),
                    None => {
                        stage.directory(&path)?;
                        Ok(None)
                    }
                }
            },
            || scope.vacant(&rel, body.is_none()),
        )?;
        note_self_write(SelfWrite::Directory(&book_dir));
        hash
    };
    match hash {
        Some(hash) => note_entry(SelfWrite::Content {
            path: &target,
            hash: &hash,
        }),
        None => note_entry(SelfWrite::Directory(&target)),
    }
    Ok(MutationReceipt::created(rel))
}

pub(crate) fn create_volume(
    scope: &WriteScope<'_>,
    book: &str,
    name: &str,
) -> Result<MutationReceipt, VaultError> {
    create_in_book(scope, book, None, &validate_entry_name(name)?, None)
}

pub(crate) fn create_chapter(
    scope: &WriteScope<'_>,
    book: &str,
    title: &str,
    volume: Option<&str>,
) -> Result<MutationReceipt, VaultError> {
    let title = clean_title(title, "章节")?;
    let stem = sanitize_stem(&title, "未命名章节");
    create_in_book(
        scope,
        book,
        volume,
        &format!("{stem}.md"),
        Some(&format!("# {title}\n")),
    )
}

fn ensure_ordinary_parent(
    root: &Path,
    parent_rel: Option<&str>,
) -> Result<(PathBuf, Vec<String>), VaultError> {
    let (parent, parts) = resolve_dir(root, parent_rel)?;
    if parts.len() >= 2 && parts[1] == CONTENT_DIR && book_data_exists(&root.join(&parts[0]))? {
        return Err(VaultError::InvalidPath(
            "不能在正文的章节区域新建普通目录或文档".to_string(),
        ));
    }
    Ok((parent, parts))
}

pub(crate) fn create_directory(
    scope: &WriteScope<'_>,
    parent: Option<&str>,
    name: &str,
) -> Result<MutationReceipt, VaultError> {
    let name = validate_entry_name(name)?;
    let (_, mut parts) = ensure_ordinary_parent(&scope.root, parent)?;
    if parts.len() == 1 && name == CONTENT_DIR && book_data_exists(&scope.root.join(&parts[0]))? {
        return Err(VaultError::InvalidPath(
            "请通过新建章节或卷创建正文目录。".into(),
        ));
    }
    parts.push(name);
    let rel = parts.join("/");
    let target = scope.vacant(&rel, true)?;
    fs::create_dir(&target)?;
    note_entry(SelfWrite::Directory(&target));
    Ok(MutationReceipt::created(rel))
}

pub(crate) fn create_document(
    scope: &WriteScope<'_>,
    parent: Option<&str>,
    title: &str,
) -> Result<MutationReceipt, VaultError> {
    let title = clean_title(title, "文档")?;
    publish_document(scope, parent, &title, false, "").map(MutationReceipt::created)
}

/// New, imported and recovered documents all reserve the exact same slots.
pub(crate) fn publish_document(
    scope: &WriteScope<'_>,
    parent: Option<&str>,
    title: &str,
    automatic: bool,
    content: &str,
) -> Result<String, VaultError> {
    let (_, mut parts) = ensure_ordinary_parent(&scope.root, parent)?;
    let stem = sanitize_stem(title, "未命名文档");
    for n in 1..=10_000 {
        let leaf = if n == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem} ({n}).md")
        };
        parts.push(leaf);
        let rel = parts.join("/");
        parts.pop();
        let target = match scope.vacant(&rel, false) {
            Err(VaultError::AlreadyExists(_)) if automatic => continue,
            checked => checked?,
        };
        let saved = write_text_new(&target, content)?;
        note_entry(SelfWrite::Content {
            path: &target,
            hash: &saved.hash,
        });
        return Ok(rel);
    }
    Err(VaultError::AlreadyExists(format!(
        "没有可用的导入名称：{stem}"
    )))
}

/// Explicit exit for unsaved editor text: publish a fresh root document
/// without touching the conflicted original, its tabs or its drafts.
pub(crate) fn save_document_as(
    scope: &WriteScope<'_>,
    title: &str,
    content: &str,
) -> Result<MutationReceipt, VaultError> {
    let title = clean_title(title, "文档")?;
    let rel = publish_document(scope, None, &title, false, content)?;
    Ok(MutationReceipt::new(rel, MutationEffect::Exported))
}

pub(crate) fn rename_entry(
    scope: &WriteScope<'_>,
    rel_path: &str,
    new_name: &str,
    expected: &str,
) -> Result<MutationReceipt, VaultError> {
    scope.protect(rel_path)?;
    let real_root = &scope.root;
    let (source, mut parts) = resolve_path(real_root, rel_path)?;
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
            && book_data_exists(&real_root.join(&parts[0]))?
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
        source::verify(scope, rel_path, expected)?;
        return Ok(MutationReceipt::new(
            rel_path.into(),
            MutationEffect::Renamed,
        ));
    }
    let entry = PathMove::sibling(source, &name)?;
    let is_book = parts.len() == 1 && file_type.is_dir() && book_data_exists(&entry.from)?;
    let mut destination = parts.clone();
    *destination.last_mut().expect("validated") = name.clone();
    scope.protect(&destination.join("/"))?;
    let mut moves = crate::recovery::plan_rename(
        scope.data,
        real_root,
        scope.id,
        &parts,
        &name,
        file_type.is_dir(),
    )?;
    moves.push(entry);
    let PathMove {
        from: source,
        to: target,
    } = moves.last().expect("entry move");
    let warning = crate::journal::apply(scope.data, real_root, scope.id, &moves, is_book, || {
        source::verify(scope, rel_path, expected)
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
    Ok(MutationReceipt {
        rel_path: parts.join("/"),
        effect: MutationEffect::Renamed,
        warning,
    })
}

pub(crate) fn rename_chapter_title(
    scope: &WriteScope<'_>,
    rel_path: &str,
    title: &str,
    expected: &SaveResult,
) -> Result<SaveResult, VaultError> {
    scope.protect(rel_path)?;
    let (path, kind) = resolve_content_path(&scope.root, rel_path).map_err(|err| match err {
        VaultError::NotFound(_) => VaultError::Conflict("章节已被移动或删除。".into()),
        other => other,
    })?;
    if kind != FileKind::Chapter
        || content_marker(&scope.root, &crate::paths::validate_rel(rel_path)?)?.is_none()
    {
        return Err(VaultError::InvalidPath(format!("不是章节：{rel_path}")));
    }
    let title = clean_title(title, "章节")?;
    let file = read_text_file(&path)?;
    if &file.version() != expected {
        return Err(VaultError::Conflict(
            "章节已修改，请核对后再改标题。".into(),
        ));
    }
    if file.needs_notice() {
        return Err(VaultError::NeedsNormalization(format!(
            "请先在编辑器中确认保存编码转换，再修改章节标题：{rel_path}"
        )));
    }
    let content = rewrite_chapter_title(&file.text, &title);
    commit_content(&path, &content, Some(expected))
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

pub(crate) fn delete_entry(
    scope: &WriteScope<'_>,
    rel_path: &str,
    expected: &str,
) -> Result<MutationReceipt, VaultError> {
    scope.protect(rel_path)?;
    let real_root = &scope.root;
    let (source, parts) = resolve_path(real_root, rel_path)?;
    if parts.len() == 2 && parts[1] == CONTENT_DIR && book_data_exists(&real_root.join(&parts[0]))?
    {
        return Err(VaultError::InvalidPath("不能删除正文目录".to_string()));
    }
    crate::recovery::check_deletion(scope, &parts, &source)?;
    let trash = trash_sibling(&source)?;
    let reviewed = source::verify(scope, rel_path, expected)?;
    migration::move_path(&source, &trash)?;
    #[cfg(test)]
    tests::deletion::boundary(&trash, "claimed");
    // An external writer may have changed the entry between inspection and
    // claim. Preserve the entire claim if its identity cannot be proven.
    let removal = crate::paths::Manifest::verified(&trash, &reviewed).map_err(|error| {
        VaultError::Unconfirmed(format!(
            "删除结果待核对，已停止清理。请检查 {} 和 {}（{error}）",
            source.display(),
            trash.display()
        ))
    })?;
    note_entry(SelfWrite::Removed(&source));
    let mut receipt = MutationReceipt::new(rel_path.into(), MutationEffect::Deleted);
    // Removal from the visible tree is the commit point. Never repeat that
    // deletion because a hidden remnant could not be cleaned up.
    #[cfg(test)]
    tests::deletion::boundary(&trash, "verified");
    if let Err(error) = removal.clean() {
        receipt.warning = Some(format!(
            "已删除，仍有残留文件，请核对 {}（{error}）",
            trash.display()
        ));
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests;
