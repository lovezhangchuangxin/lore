//! Writing an imported book: into a hidden staging folder first, then made
//! durable, then renamed into place under its own name.
//!
//! The files are written without syncing. Syncing right after each small
//! write makes every chapter wait for the drive to flush once, which is what
//! took seconds per book; synced together once the whole book is written, the
//! first call flushes the rest. Every file is still synced before the rename,
//! so a crash or a power loss leaves either the complete book or only the
//! staging folder.

use std::fs;
use std::io;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use crate::error::VaultError;
use crate::model::BookMeta;
use crate::paths::{
    CONTENT_DIR, LORE_DIR, remove_path, sanitize_stem, staging_sibling, unique_child,
};
use crate::self_writes::{SelfWrite, note_self_write};

use super::book::{ParsedBook, Placement};

/// The book as it stands in the staging folder, none of it synced yet.
struct Built {
    files: Vec<PathBuf>,
    folders: Vec<PathBuf>,
    volumes: usize,
}

/// Write the book into a staging folder beside `target`, make it durable and
/// rename it into place. Returns the number of volume folders. On any failure
/// the staging folder is removed as far as the file system allows, and
/// nothing is left under the book's name.
pub(super) fn write_book(
    parsed: &ParsedBook,
    name: &str,
    target: &Path,
) -> Result<usize, VaultError> {
    let staging = staging_sibling(target)?;
    fs::create_dir(&staging)?;
    let built = build(&staging, parsed, name);
    let Built {
        files,
        folders,
        volumes,
    } = match built {
        Ok(built) => built,
        Err(err) => {
            let _ = remove_path(&staging);
            return Err(VaultError::Io(err));
        }
    };
    // A file whose sync fails is not durable, so the book is not published.
    // The folder entries are synced where the file system supports it, as the
    // atomic writer does.
    let publish = || -> Result<(), VaultError> {
        files.iter().try_for_each(|path| sync(path))?;
        folders
            .iter()
            .chain(std::iter::once(&staging))
            .for_each(|path| sync_folder(path));
        // Staging is private to this import. Only publication competes with
        // saves and structural changes in the visible vault.
        let _guard = crate::mutation_lock();
        crate::migration::move_path(&staging, target)?;
        note_self_write(SelfWrite::Directory(target));
        Ok(())
    };
    if let Err(err) = publish() {
        let _ = remove_path(&staging);
        return Err(err);
    }
    // The rename is durable once the folder that holds it is.
    if let Some(parent) = target.parent() {
        sync_folder(parent);
    }
    Ok(volumes)
}

/// `book.json`, a folder for each volume and a file for each chapter, named
/// the way the vault names chapters.
fn build(staging: &Path, parsed: &ParsedBook, name: &str) -> io::Result<Built> {
    let lore_dir = staging.join(LORE_DIR);
    let content_dir = staging.join(CONTENT_DIR);
    fs::create_dir(&lore_dir)?;
    fs::create_dir(&content_dir)?;
    let meta = lore_dir.join("book.json");
    // Line endings need no normalizing: the reader already made them LF.
    write_new(
        &meta,
        format!("{}\n", serde_json::to_string_pretty(&BookMeta::new(name))?),
    )?;
    let mut folders: Vec<Option<String>> = vec![None; parsed.volumes.len()];
    let mut files = vec![meta];
    for chapter in &parsed.chapters {
        let (parent, title) = match chapter.placement {
            Placement::Volume(index) => {
                let volume = &parsed.volumes[index];
                let folder = volume_folder(&mut folders, index, &content_dir, volume)?;
                (
                    content_dir.join(folder),
                    chapter.title.clone().unwrap_or_else(|| volume.clone()),
                )
            }
            Placement::Loose | Placement::Leading => (
                content_dir.clone(),
                chapter.title.clone().unwrap_or_default(),
            ),
        };
        let target = unique_child(&parent, &sanitize_stem(&title, "未命名章节"), ".md");
        let content = if chapter.body.is_empty() {
            format!("# {title}\n")
        } else {
            format!("# {title}\n{}\n", chapter.body)
        };
        write_new(&target, content)?;
        files.push(target);
    }
    let volumes = folders.iter().flatten().count();
    let mut folders: Vec<PathBuf> = folders
        .into_iter()
        .flatten()
        .map(|folder| content_dir.join(folder))
        .collect();
    folders.extend([lore_dir, content_dir]);
    Ok(Built {
        files,
        folders,
        volumes,
    })
}

/// Create the folder of a volume when its first chapter is written.
fn volume_folder(
    folders: &mut [Option<String>],
    index: usize,
    content_dir: &Path,
    title: &str,
) -> io::Result<String> {
    if let Some(folder) = &folders[index] {
        return Ok(folder.clone());
    }
    let stem = sanitize_stem(title, "未命名卷");
    let path = unique_child(content_dir, &stem, "");
    fs::create_dir(&path)?;
    let folder = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or(stem);
    folders[index] = Some(folder.clone());
    Ok(folder)
}

/// Write a new file under the name it will keep. `create_new` keeps the rule
/// that an import never overwrites a file; the sync comes once the whole book
/// is written.
fn write_new(path: &Path, content: String) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(content.as_bytes())
}

/// Make what a file holds durable. The file is opened for writing: Windows
/// flushes only a handle it was given write access.
fn sync(path: &Path) -> io::Result<()> {
    fs::OpenOptions::new().write(true).open(path)?.sync_all()
}

/// Make a folder's entries durable where the file system lets a folder be
/// synced; one that does not is no error.
fn sync_folder(path: &Path) {
    if let Ok(folder) = fs::File::open(path) {
        let _ = folder.sync_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::book::split_txt;
    use crate::test_support::temp_vault;

    /// A book that cannot be renamed into place takes its staging folder with
    /// it, files and all.
    #[test]
    fn a_book_that_cannot_be_renamed_into_place_leaves_no_staging_folder() {
        let root = temp_vault("import-rename-fails");
        let target = root.join("长夜");
        // A file in the way: a folder cannot be renamed over it.
        fs::write(&target, "原样").unwrap();
        let parsed = split_txt("第1章 开始\n正文一。\n第2章 转折\n正文二。\n", "书");

        assert!(matches!(
            write_book(&parsed, "长夜", &target),
            Err(VaultError::AlreadyExists(_))
        ));

        let entries: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, ["长夜"]);
        assert_eq!(fs::read_to_string(&target).unwrap(), "原样");
        fs::remove_dir_all(&root).unwrap();
    }
}
