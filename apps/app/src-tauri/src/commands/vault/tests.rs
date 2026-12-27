use super::*;
use lore_core::OpenChapterMeta;
use lore_vault::content_kind;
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

fn make_book(vault: &Path) -> String {
    let book = vault.join("示例书");
    std::fs::create_dir_all(book.join("正文")).unwrap();
    std::fs::create_dir_all(book.join(".lore")).unwrap();
    std::fs::write(book.join(".lore/book.json"), "{}").unwrap();
    "示例书".to_string()
}

#[test]
fn open_frame_reports_chapter_and_document_kinds() {
    let vault = temp_dir("open");
    make_book(&vault);
    let rel = "示例书/正文/第1章 初入.md";
    std::fs::write(vault.join(rel), "# 初入\n\n正文").unwrap();
    let doc = "示例书/设定/人物.md";
    std::fs::create_dir_all(vault.join("示例书/设定")).unwrap();
    std::fs::write(vault.join(doc), "# 人物\n\n正文").unwrap();

    let frame = open_frame("test".into(), vault.to_str().unwrap(), rel).unwrap();
    let header_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
    let meta: OpenChapterMeta = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
    assert_eq!(meta.rel_path, rel);
    assert_eq!(meta.request_id, "test");
    let body = &frame[4 + header_len..];
    assert_eq!(meta.body_bytes, body.len());
    assert_eq!(meta.body_hash, lore_core::text::sha256_hex(body));
    assert_eq!(meta.kind, "chapter");
    assert_eq!(meta.encoding, "UTF-8");
    assert_eq!(&frame[4 + header_len..], "# 初入\n\n正文".as_bytes());

    let frame = open_frame("test".into(), vault.to_str().unwrap(), doc).unwrap();
    let header_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
    let meta: OpenChapterMeta = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
    assert_eq!(meta.kind, "document");

    std::fs::remove_dir_all(vault).unwrap();
}

#[test]
fn rejects_unsafe_paths_and_symlinked_content() {
    let vault = temp_dir("boundary");
    make_book(&vault);
    let rel = "示例书/正文/第1章 初入.md";
    std::fs::write(vault.join(rel), "# 初入").unwrap();
    assert!(content_kind(&vault, rel).is_ok());
    assert!(content_kind(&vault, "示例书/正文/../逃逸.md").is_err());
    assert!(content_kind(&vault, "/etc/passwd").is_err());
    assert!(content_kind(&vault, "示例书/正文/链接.md").is_err());

    #[cfg(unix)]
    {
        let outside = temp_dir("outside");
        let target = outside.join("outside.md");
        std::fs::write(&target, "outside").unwrap();
        std::os::unix::fs::symlink(&target, vault.join("示例书/正文/链接.md")).unwrap();
        let err = resolve_content_path(&vault, "示例书/正文/链接.md").unwrap_err();
        assert_eq!(err.code(), "invalid-path");
        std::fs::remove_dir_all(outside).unwrap();
    }
    std::fs::remove_dir_all(vault).unwrap();
}
