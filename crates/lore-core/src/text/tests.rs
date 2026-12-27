//! Tests of decoding and of the atomic writers.

use super::*;
use std::path::PathBuf;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "lore-core-test-{name}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn reads_utf8_lf_and_detects_crlf() {
    let dir = temp_dir("utf8");
    let path = dir.join("a.md");
    fs::write(&path, "# 标题\r\n\r\n正文").unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.encoding, "UTF-8");
    assert_eq!(file.newline, NewlineKind::Crlf);
    assert!(!file.bom);
    assert_eq!(file.text, "# 标题\n\n正文");
    assert!(file.needs_notice());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_utf8_bom() {
    let dir = temp_dir("bom");
    let path = dir.join("a.md");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice("你好".as_bytes());
    fs::write(&path, bytes).unwrap();
    let file = read_text_file(&path).unwrap();
    assert!(file.bom);
    assert_eq!(file.text, "你好");
    assert_eq!(file.encoding, "UTF-8");
    assert!(file.needs_notice());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_utf16le_with_bom() {
    let dir = temp_dir("utf16");
    let path = dir.join("a.md");
    let text = "第一章 初入";
    let mut bytes = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    fs::write(&path, bytes).unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.encoding, "UTF-16LE");
    assert_eq!(file.text, text);
    assert!(file.bom);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_gb18030() {
    let dir = temp_dir("gb");
    let path = dir.join("a.md");
    let (encoded, _, _) = encoding_rs::GB18030.encode("中文测试内容");
    fs::write(&path, &encoded[..]).unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.text, "中文测试内容");
    assert_ne!(file.encoding, "UTF-8");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn atomic_write_checks_mtime_and_normalizes() {
    let dir = temp_dir("write");
    let path = dir.join("a.md");
    fs::write(&path, "old").unwrap();
    let opened = read_text_file(&path).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    let saved = write_text_atomic(&path, "新内容\r\n第二行", &opened.version()).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "新内容\n第二行");
    assert_eq!(saved.mtime_ms, mtime_ms(&path).unwrap());
    // A second write with the stale mtime is a conflict.
    let conflict = write_text_atomic(&path, "x", &opened.version()).unwrap_err();
    assert!(matches!(conflict, crate::CoreError::Conflict { .. }));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_bomless_utf16le_and_be() {
    let text = "第一章 初入\n第二行内容\n第三行";
    for (little_endian, expected_encoding) in [(true, "UTF-16LE"), (false, "UTF-16BE")] {
        let dir = temp_dir(if little_endian {
            "utf16le-nobom"
        } else {
            "utf16be-nobom"
        });
        let path = dir.join("a.md");
        let mut bytes = Vec::new();
        for unit in text.encode_utf16() {
            let raw = if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            };
            bytes.extend_from_slice(&raw);
        }
        fs::write(&path, bytes).unwrap();
        let file = read_text_file(&path).unwrap();
        assert_eq!(file.encoding, expected_encoding);
        assert_eq!(file.text, text);
        assert!(!file.bom);
        assert!(!file.lossy);
        assert!(!file.text.contains('\0'));
        fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn reads_utf32_bom() {
    let dir = temp_dir("utf32");
    let path = dir.join("a.md");
    let text = "标题\n正文";
    let mut bytes = vec![0xFF, 0xFE, 0x00, 0x00];
    for ch in text.chars() {
        bytes.extend_from_slice(&(ch as u32).to_le_bytes());
    }
    fs::write(&path, bytes).unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.encoding, "UTF-32LE");
    assert_eq!(file.text, text);
    assert!(file.bom);
    assert!(!file.lossy);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn marks_lossy_utf8_and_nul_as_needing_notice() {
    let dir = temp_dir("lossy");
    let bad_utf8 = dir.join("bad.md");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(&[0xE4, 0xBD]);
    fs::write(&bad_utf8, bytes).unwrap();
    let file = read_text_file(&bad_utf8).unwrap();
    assert_eq!(file.encoding, "UTF-8");
    assert!(file.lossy);
    assert!(file.text.contains('\u{FFFD}'));
    assert!(file.needs_notice());

    let with_nul = dir.join("nul.md");
    fs::write(&with_nul, b"hello\0world").unwrap();
    let file = read_text_file(&with_nul).unwrap();
    assert_eq!(file.encoding, "UTF-8");
    assert!(file.lossy);
    assert!(file.needs_notice());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_utf8_with_a_few_damaged_bytes() {
    let dir = temp_dir("damaged-utf8");
    let line = "第一章 开始\n正文。\n";
    let mut bytes = Vec::new();
    let mut expected = String::new();
    // A stray byte every two hundred lines, as a file broken in transfer shows.
    for index in 0..600 {
        bytes.extend_from_slice(line.as_bytes());
        expected.push_str(line);
        if index % 200 == 100 {
            bytes.push(0xFF);
            expected.push('\u{FFFD}');
        }
    }
    let path = dir.join("damaged.txt");
    fs::write(&path, &bytes).unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.encoding, "UTF-8");
    assert!(file.lossy);
    assert!(file.needs_notice());
    assert_eq!(file.text, expected);

    // Text in a single-byte or double-byte encoding is not mistaken for it.
    for text in ["中文测试内容", &line.repeat(600)] {
        let (encoded, _, had_errors) = encoding_rs::GBK.encode(text);
        assert!(!had_errors);
        let path = dir.join("gbk.txt");
        fs::write(&path, &encoded[..]).unwrap();
        let file = read_text_file(&path).unwrap();
        assert_ne!(file.encoding, "UTF-8");
        assert_eq!(&file.text, text);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reads_utf8_with_a_damaged_block_near_the_start() {
    let dir = temp_dir("damaged-block");
    let line = "第一章 开始\n正文。\n";
    // A block of another encoding near the start of a long file: more than a
    // tenth of the first 64 KiB, a small part of the whole.
    let mut bytes = line.repeat(4000).into_bytes();
    let (encoded, _, _) = encoding_rs::GBK.encode(line);
    let block = &encoded.repeat(8_000 / encoded.len() + 1)[..8_000];
    bytes.splice(20_000..28_000, block.iter().copied());
    let path = dir.join("block.txt");
    fs::write(&path, &bytes).unwrap();
    let file = read_text_file(&path).unwrap();
    assert_eq!(file.encoding, "UTF-8");
    assert!(file.lossy);
    assert_eq!(file.text, String::from_utf8_lossy(&bytes));
    assert!(file.text.ends_with(line));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn hash_catches_same_mtime_content_changes_and_allows_matching_hash() {
    let dir = temp_dir("hash-conflict");
    let path = dir.join("a.md");
    fs::write(&path, "原始内容").unwrap();
    let opened = read_text_file(&path).unwrap();

    // Same mtime, different content: mtime-only checks would miss this.
    fs::write(&path, "外部修改").unwrap();
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(UNIX_EPOCH + std::time::Duration::from_millis(opened.mtime_ms as u64))
        .unwrap();
    drop(file);
    assert_eq!(mtime_ms(&path).unwrap(), opened.mtime_ms);
    let conflict = write_text_atomic(&path, "本地修改", &opened.version()).unwrap_err();
    assert!(matches!(conflict, crate::CoreError::Conflict { .. }));
    assert_eq!(fs::read_to_string(&path).unwrap(), "外部修改");

    // Matching hash and mtime succeeds.
    let saved = write_text_atomic(
        &path,
        "本地修改\r\n第二行",
        &read_text_file(&path).unwrap().version(),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "本地修改\n第二行");
    assert_eq!(saved.hash, read_text_file(&path).unwrap().hash);

    // Explicit overwrites also require a newly checked baseline.
    let overwrite = write_text_atomic(&path, "覆盖", &saved).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "覆盖");
    assert_eq!(overwrite.hash, read_text_file(&path).unwrap().hash);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn missing_file_on_save_is_a_conflict() {
    let dir = temp_dir("missing");
    let path = dir.join("a.md");
    fs::write(&path, "old").unwrap();
    let opened = read_text_file(&path).unwrap();
    fs::remove_file(&path).unwrap();
    let conflict = write_text_atomic(&path, "x", &opened.version()).unwrap_err();
    assert!(matches!(
        conflict,
        crate::CoreError::Conflict { actual_ms: 0, .. }
    ));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn concurrent_atomic_writes_do_not_collide_or_leave_temp_files() {
    use std::sync::{Arc, Barrier};

    let dir = temp_dir("concurrent");
    let path = dir.join("a.md");
    fs::write(&path, "seed").unwrap();
    let baseline = read_text_file(&path).unwrap().version();
    let barrier = Arc::new(Barrier::new(8));
    let handles: Vec<_> = (0..8)
        .map(|index| {
            let path = path.clone();
            let barrier = Arc::clone(&barrier);
            let version = baseline.clone();
            std::thread::spawn(move || {
                barrier.wait();
                write_text_atomic(&path, &format!("内容 {index}"), &version)
            })
        })
        .collect();
    let mut winners = Vec::new();
    for handle in handles {
        match handle.join().unwrap() {
            Ok(receipt) => winners.push(receipt),
            Err(crate::CoreError::Conflict { .. }) => {}
            Err(other) => panic!("unexpected failure: {other}"),
        }
    }
    assert_eq!(winners, [disk_version(&path).unwrap()]);
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.starts_with("内容 "));
    let leftovers = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".lore-"))
        .count();
    assert_eq!(leftovers, 0);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn write_text_new_refuses_to_replace_an_existing_file() {
    let dir = temp_dir("write-new");
    let path = dir.join("new.md");
    write_text_new(&path, "新内容\r\n第二行").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "新内容\n第二行");
    assert!(matches!(
        write_text_new(&path, "覆盖"),
        Err(crate::CoreError::AlreadyExists(_))
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "新内容\n第二行");
    let leftovers: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".lore-"))
        .collect();
    assert!(leftovers.is_empty());
    fs::remove_dir_all(dir).unwrap();
}
