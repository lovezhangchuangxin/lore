use super::*;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "lore-app-cmd-test-{tag}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn open_chapter_returns_binary_frame() {
    let vault = temp_dir("open");
    let chapter_dir = vault.join("示例书/正文");
    std::fs::create_dir_all(&chapter_dir).unwrap();
    std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
    std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
    let rel = "示例书/正文/第1章 初入.md";
    std::fs::write(vault.join(rel), "# 初入\n\n正文").unwrap();

    let frame = open_frame(vault.to_str().unwrap(), rel).unwrap();
    let header_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
    let meta: OpenChapterMeta = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
    assert_eq!(meta.rel_path, rel);
    assert_eq!(meta.encoding, "UTF-8");
    assert_eq!(meta.newline, lore_core::NewlineKind::Lf);
    assert_eq!(&frame[4 + header_len..], "# 初入\n\n正文".as_bytes());

    std::fs::remove_dir_all(vault).unwrap();
}

#[test]
fn save_chapter_skips_the_change_check_without_an_expected_mtime() {
    let vault = temp_dir("save");
    let chapter_dir = vault.join("示例书/正文");
    std::fs::create_dir_all(&chapter_dir).unwrap();
    std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
    std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
    let rel = "示例书/正文/第1章 初入.md";
    let file = vault.join(rel);
    std::fs::write(&file, "旧内容").unwrap();
    let vault_path = vault.to_str().unwrap().to_string();

    // A stale mtime is refused so local edits never silently replace newer disk content.
    let stale = tauri::async_runtime::block_on(save_chapter(
        vault_path.clone(),
        rel.to_string(),
        "本地修改".to_string(),
        Some(1),
    ))
    .unwrap_err();
    assert_eq!(stale.code, "conflict");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "旧内容");

    // `None` is the explicit "keep mine" choice: write without the check.
    let saved = tauri::async_runtime::block_on(save_chapter(
        vault_path,
        rel.to_string(),
        "本地修改".to_string(),
        None,
    ))
    .unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "本地修改");
    assert_eq!(saved.mtime_ms, lore_core::mtime_ms(&file).unwrap());

    std::fs::remove_dir_all(vault).unwrap();
}

#[test]
fn rejects_paths_outside_chapter_rules() {
    assert!(validate_chapter_rel_path("示例书/正文/第1章.md").is_ok());
    assert!(validate_chapter_rel_path("示例书/设定/人物.md").is_err());
    assert!(validate_chapter_rel_path("示例书/正文/../逃逸.md").is_err());
    assert!(validate_chapter_rel_path("示例书/正文/卷/深层/第1章.md").is_err());
    assert!(validate_chapter_rel_path("/etc/passwd").is_err());
}

#[test]
fn rejects_unmarked_books_and_symlinked_chapters() {
    let vault = temp_dir("boundary");
    let chapter_dir = vault.join("示例书/正文");
    std::fs::create_dir_all(&chapter_dir).unwrap();
    let rel = "示例书/正文/第1章 初入.md";
    std::fs::write(vault.join(rel), "# 初入").unwrap();
    assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_err());

    std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
    std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
    assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_ok());

    #[cfg(unix)]
    {
        let outside = temp_dir("outside");
        let target = outside.join("outside.md");
        std::fs::write(&target, "outside").unwrap();
        let link_rel = "示例书/正文/链接.md";
        std::os::unix::fs::symlink(&target, vault.join(link_rel)).unwrap();
        let err = resolve_chapter_path(vault.to_str().unwrap(), link_rel).unwrap_err();
        assert_eq!(err.code, "invalid-path");
        std::fs::remove_dir_all(outside).unwrap();
    }
    std::fs::remove_dir_all(vault).unwrap();
}
