//! Prepare the book in a private sibling. Reserve the same destination again
//! under the mutation lock once all chapters are ready to publish.
use std::path::Path;

use super::book::{ParsedBook, Placement};
use crate::model::BookMeta;
use crate::paths::{CONTENT_DIR, LORE_DIR, Stage, sanitize_stem, staged, unique_child};
use crate::{VaultError, VaultWriter};

pub(super) fn write_book(
    writer: &VaultWriter,
    parsed: &ParsedBook,
    name: &str,
) -> Result<usize, VaultError> {
    let target = writer.lock()?.vacant(name, true)?;
    staged(
        &target,
        |stage| build(stage, parsed, name),
        || {
            let scope = writer.lock()?;
            if scope.vacant(name, true)? != target {
                return Err(VaultError::Conflict("导入期间书库位置已变化。".into()));
            }
            Ok(scope)
        },
    )
}

/// `book.json`, a folder for each volume and a file for each chapter, named
/// the way the vault names chapters.
fn build(stage: &mut Stage, parsed: &ParsedBook, name: &str) -> Result<usize, VaultError> {
    let lore_dir = stage.root().join(LORE_DIR);
    let content_dir = stage.root().join(CONTENT_DIR);
    stage.directory(&lore_dir)?;
    stage.directory(&content_dir)?;
    let meta = lore_dir.join("book.json");
    // Line endings need no normalizing: the reader already made them LF.
    let json = serde_json::to_string_pretty(&BookMeta::new(name)).map_err(std::io::Error::other)?;
    stage.write(&meta, &format!("{json}\n"))?;
    let mut folders: Vec<Option<String>> = vec![None; parsed.volumes.len()];
    for chapter in &parsed.chapters {
        let (parent, title) = match chapter.placement {
            Placement::Volume(index) => {
                let volume = &parsed.volumes[index];
                let folder = volume_folder(stage, &mut folders, index, &content_dir, volume)?;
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
        stage.write(&target, &content)?;
    }
    Ok(folders.iter().flatten().count())
}

/// Create the folder of a volume when its first chapter is written.
fn volume_folder(
    stage: &mut Stage,
    folders: &mut [Option<String>],
    index: usize,
    content_dir: &Path,
    title: &str,
) -> Result<String, VaultError> {
    if let Some(folder) = &folders[index] {
        return Ok(folder.clone());
    }
    let stem = sanitize_stem(title, "未命名卷");
    let path = unique_child(content_dir, &stem, "");
    stage.directory(&path)?;
    let folder = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or(stem);
    folders[index] = Some(folder.clone());
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::book::split_txt;
    use crate::test_support::temp_vault;
    use std::fs;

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
            write_book(&crate::test_support::writer(&root), &parsed, "长夜"),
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
