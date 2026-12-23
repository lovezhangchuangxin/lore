use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "lowercase")]
#[ts(rename_all = "lowercase")]
pub enum NewlineKind {
    Lf,
    Crlf,
    Cr,
}

impl NewlineKind {
    pub fn label(self) -> &'static str {
        match self {
            NewlineKind::Lf => "LF",
            NewlineKind::Crlf => "CRLF",
            NewlineKind::Cr => "CR",
        }
    }
}

/// A text file as read from disk. `text` is always normalized to LF.
#[derive(Debug, Clone)]
pub struct TextFile {
    pub text: String,
    pub encoding: String,
    pub newline: NewlineKind,
    pub bom: bool,
    /// True when decoding lost bytes or produced NUL/replacement characters.
    pub lossy: bool,
    pub mtime_ms: i64,
    pub hash: String,
}

/// The result of an atomic save.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SaveResult {
    #[ts(type = "number")]
    pub mtime_ms: i64,
    pub hash: String,
}

/// Whether saving this file requires normalizing encoding or newlines.
#[derive(Debug, Clone, Copy)]
pub struct Normalization {
    pub encoding_changed: bool,
    pub newline_changed: bool,
    pub bom_removed: bool,
    pub lossy: bool,
}

impl TextFile {
    pub fn normalization(&self) -> Normalization {
        Normalization {
            encoding_changed: self.encoding != "UTF-8",
            newline_changed: self.newline != NewlineKind::Lf,
            bom_removed: self.bom,
            lossy: self.lossy,
        }
    }

    pub fn needs_notice(&self) -> bool {
        let n = self.normalization();
        n.encoding_changed || n.newline_changed || n.bom_removed || n.lossy
    }
}

fn system_time_ms(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn mtime_ms(path: &Path) -> Result<i64, std::io::Error> {
    let modified = fs::metadata(path)?.modified()?;
    Ok(system_time_ms(modified))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

struct DecodedText {
    text: String,
    encoding: String,
    bom: bool,
    lossy: bool,
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut lossy = !bytes.len().is_multiple_of(2);
    let usable = bytes.len() - bytes.len() % 2;
    let units = bytes[..usable].as_chunks::<2>().0.iter().map(|pair| {
        if little_endian {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        }
    });
    let mut text = String::new();
    for decoded in char::decode_utf16(units) {
        match decoded {
            Ok(ch) => text.push(ch),
            Err(_) => {
                lossy = true;
                text.push('\u{FFFD}');
            }
        }
    }
    if text.contains('\0') {
        lossy = true;
    }
    (text, lossy)
}

fn decode_utf32(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut lossy = !bytes.len().is_multiple_of(4);
    let usable = bytes.len() - bytes.len() % 4;
    let mut text = String::new();
    for chunk in bytes[..usable].as_chunks::<4>().0 {
        let value = if little_endian {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        };
        match char::from_u32(value) {
            Some(ch) => text.push(ch),
            None => {
                lossy = true;
                text.push('\u{FFFD}');
            }
        }
    }
    if text.contains('\0') {
        lossy = true;
    }
    (text, lossy)
}

/// Detect BOM-less UTF-16 by where NUL bytes fall: ASCII and newlines in
/// UTF-16LE have their zero high byte at odd offsets, and vice versa for BE.
fn guess_bomless_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let sample_len = bytes.len().min(4096) & !1;
    let mut even_zeros = 0usize;
    let mut odd_zeros = 0usize;
    for (index, &byte) in bytes[..sample_len].iter().enumerate() {
        if byte == 0 {
            if index % 2 == 0 {
                even_zeros += 1;
            } else {
                odd_zeros += 1;
            }
        }
    }
    if odd_zeros > even_zeros {
        Some(UTF_16LE)
    } else if even_zeros > odd_zeros {
        Some(UTF_16BE)
    } else {
        None
    }
}

fn decode_bytes(bytes: &[u8]) -> DecodedText {
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        let (text, lossy) = decode_utf32(&bytes[4..], true);
        return DecodedText {
            text,
            encoding: "UTF-32LE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        let (text, lossy) = decode_utf32(&bytes[4..], false);
        return DecodedText {
            text,
            encoding: "UTF-32BE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (text, lossy) = match std::str::from_utf8(&bytes[3..]) {
            Ok(text) => (text.to_string(), text.contains('\0')),
            Err(_) => (String::from_utf8_lossy(&bytes[3..]).into_owned(), true),
        };
        return DecodedText {
            text,
            encoding: "UTF-8".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, lossy) = decode_utf16(&bytes[2..], true);
        return DecodedText {
            text,
            encoding: "UTF-16LE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, lossy) = decode_utf16(&bytes[2..], false);
        return DecodedText {
            text,
            encoding: "UTF-16BE".to_string(),
            bom: true,
            lossy,
        };
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return DecodedText {
            text: text.to_string(),
            encoding: "UTF-8".to_string(),
            bom: false,
            lossy: text.contains('\0'),
        };
    }
    if let Some(encoding) = guess_bomless_utf16(bytes) {
        let (text, lossy) = if encoding == UTF_16LE {
            decode_utf16(bytes, true)
        } else {
            decode_utf16(bytes, false)
        };
        return DecodedText {
            text,
            encoding: encoding.name().to_string(),
            bom: false,
            lossy,
        };
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    let encoding = detector.guess(None, chardetng::Utf8Detection::Allow);
    let (decoded, had_errors) = encoding.decode_without_bom_handling(bytes);
    let lossy = had_errors || decoded.contains('\0');
    DecodedText {
        text: decoded.into_owned(),
        encoding: encoding.name().to_string(),
        bom: false,
        lossy,
    }
}

fn normalize_newlines(text: &str) -> (String, NewlineKind) {
    let has_crlf = text.contains("\r\n");
    let without_crlf = text.replace("\r\n", "\n");
    if without_crlf.contains('\r') {
        (without_crlf.replace('\r', "\n"), NewlineKind::Cr)
    } else if has_crlf {
        (without_crlf, NewlineKind::Crlf)
    } else {
        (without_crlf, NewlineKind::Lf)
    }
}

/// Read a text file, probing its encoding and normalizing to LF.
pub fn read_text_file(path: &Path) -> Result<TextFile, crate::CoreError> {
    let mut file = fs::File::open(path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    let metadata = file
        .metadata()
        .map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    let modified = metadata
        .modified()
        .map(system_time_ms)
        .map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.read_to_end(&mut bytes)
        .map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    let decoded = decode_bytes(&bytes);
    let (text, newline) = normalize_newlines(&decoded.text);
    let hash = sha256_hex(text.as_bytes());
    Ok(TextFile {
        text,
        encoding: decoded.encoding,
        newline,
        bom: decoded.bom,
        lossy: decoded.lossy,
        mtime_ms: modified,
        hash,
    })
}

fn temp_sibling(path: &Path) -> Result<std::path::PathBuf, crate::CoreError> {
    let parent = path
        .parent()
        .ok_or_else(|| crate::CoreError::InvalidPath(path.display().to_string()))?;
    if path.file_name().is_none() {
        return Err(crate::CoreError::InvalidPath(path.display().to_string()));
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Ok(parent.join(format!(".lore-{}-{nanos}.tmp", std::process::id())))
}

/// Publish `text` as UTF-8 without BOM and LF line endings, failing with
/// `CoreError::AlreadyExists` when `path` already exists.
///
/// The normal path writes and syncs a sibling temporary file, then hard-links
/// it under the final name (an atomic create-if-absent operation). Filesystems
/// without hard-link support fall back to exclusive creation of the final
/// path, cleaning up a partial file if writing fails.
pub fn write_text_new(path: &Path, text: &str) -> Result<SaveResult, crate::CoreError> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let tmp_path = temp_sibling(path)?;
    let write_result = (|| -> Result<bool, std::io::Error> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match fs::hard_link(&tmp_path, path) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                Err(std::io::Error::new(err.kind(), "target already exists"))
            }
            // FAT/exFAT and some FUSE-backed Android storage reject hard links.
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::Unsupported | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                Ok(false)
            }
            Err(err) => Err(err),
        }
    })();
    let _ = fs::remove_file(&tmp_path);
    match write_result {
        Ok(true) => {}
        Ok(false) => {
            let fallback = (|| -> Result<(), std::io::Error> {
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(path)?;
                file.write_all(bytes)?;
                file.sync_all()
            })();
            if let Err(err) = fallback {
                if err.kind() == std::io::ErrorKind::AlreadyExists {
                    return Err(crate::CoreError::AlreadyExists(path.display().to_string()));
                }
                let _ = fs::remove_file(path);
                return Err(crate::CoreError::Io(err).with_path(path));
            }
        }
        Err(err) => {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(crate::CoreError::AlreadyExists(path.display().to_string()));
            }
            return Err(crate::CoreError::Io(err).with_path(path));
        }
    }
    if let Some(parent) = path.parent()
        && let Ok(dir) = fs::File::open(parent)
    {
        let _ = dir.sync_all();
    }
    let mtime = mtime_ms(path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    Ok(SaveResult {
        mtime_ms: mtime,
        hash: sha256_hex(bytes),
    })
}

/// Atomically write `text` as UTF-8 without BOM, with LF line endings.
///
/// If `expected_mtime_ms` is given, the write fails with `CoreError::Conflict`
/// when the file on disk has changed since it was opened.
pub fn write_text_atomic(
    path: &Path,
    text: &str,
    expected_mtime_ms: Option<i64>,
) -> Result<SaveResult, crate::CoreError> {
    if let Some(expected) = expected_mtime_ms {
        let actual = match mtime_ms(path) {
            Ok(actual) => actual,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(crate::CoreError::Conflict {
                    expected_ms: expected,
                    actual_ms: 0,
                });
            }
            Err(err) => return Err(crate::CoreError::Io(err).with_path(path)),
        };
        if actual != expected {
            return Err(crate::CoreError::Conflict {
                expected_ms: expected,
                actual_ms: actual,
            });
        }
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let bytes = normalized.as_bytes();
    let parent = path
        .parent()
        .ok_or_else(|| crate::CoreError::InvalidPath(path.display().to_string()))?;
    if path.file_name().is_none() {
        return Err(crate::CoreError::InvalidPath(path.display().to_string()));
    }
    let existing_permissions = fs::metadata(path).ok().map(|meta| meta.permissions());

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".lore-{}-{nanos}.tmp", std::process::id());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), std::io::Error> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        if let Some(permissions) = existing_permissions {
            fs::set_permissions(&tmp_path, permissions)?;
        }
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        // Best-effort directory fsync so the rename survives a crash.
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(crate::CoreError::Io(err).with_path(path));
    }

    let mtime = mtime_ms(path).map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    Ok(SaveResult {
        mtime_ms: mtime,
        hash: sha256_hex(bytes),
    })
}

#[cfg(test)]
mod tests {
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
        let saved = write_text_atomic(&path, "新内容\r\n第二行", Some(opened.mtime_ms)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "新内容\n第二行");
        assert_eq!(saved.mtime_ms, mtime_ms(&path).unwrap());
        // A second write with the stale mtime is a conflict.
        let conflict = write_text_atomic(&path, "x", Some(opened.mtime_ms)).unwrap_err();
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
    fn missing_file_on_save_is_a_conflict() {
        let dir = temp_dir("missing");
        let path = dir.join("a.md");
        fs::write(&path, "old").unwrap();
        let opened = read_text_file(&path).unwrap();
        fs::remove_file(&path).unwrap();
        let conflict = write_text_atomic(&path, "x", Some(opened.mtime_ms)).unwrap_err();
        assert!(matches!(
            conflict,
            crate::CoreError::Conflict { actual_ms: 0, .. }
        ));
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
}
