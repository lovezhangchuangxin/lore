//! Font files the user imported, kept as copies under the app data directory.
//!
//! The copy is deliberate: the picked file can move, and an Android
//! `content://` permission does not survive a restart. Only files named by one
//! of our UUIDs are read or removed; anything else in the directory is left
//! alone.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::Serialize;
use ts_rs::TS;
use uuid::Uuid;

/// Largest font the WebView is asked to parse. Source Han Serif, one weight,
/// is about 23 MB.
pub const MAX_FONT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum FontError {
    #[error("不是支持的字体文件，仅支持 TTF、OTF、WOFF 和 WOFF2。")]
    UnsupportedFormat,
    #[error("字体文件超过大小上限，无法导入。")]
    TooLarge,
    #[error("找不到已导入的字体文件。")]
    NotFound,
    #[error("读写字体文件失败：{0}")]
    Io(#[from] io::Error),
}

impl FontError {
    pub fn code(&self) -> &'static str {
        match self {
            FontError::UnsupportedFormat => "unsupported-format",
            FontError::TooLarge => "too-large",
            FontError::NotFound => "not-found",
            FontError::Io(_) => "io",
        }
    }
}

/// A font copied into `<app data>/fonts/`. `id` is the stem of its file name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct StoredFont {
    pub id: String,
    /// Name the user picked, shown in the font list.
    pub file_name: String,
    #[ts(type = "number")]
    pub bytes: usize,
}

/// The container recognized from the leading bytes. It decides the stored
/// extension, so a misnamed file is stored under what it really is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontFormat {
    Ttf,
    Otf,
    Woff,
    Woff2,
}

impl FontFormat {
    const ALL: [FontFormat; 4] = [
        FontFormat::Ttf,
        FontFormat::Otf,
        FontFormat::Woff,
        FontFormat::Woff2,
    ];

    /// Lower-case extension without the dot.
    pub fn extension(self) -> &'static str {
        match self {
            FontFormat::Ttf => "ttf",
            FontFormat::Otf => "otf",
            FontFormat::Woff => "woff",
            FontFormat::Woff2 => "woff2",
        }
    }
}

/// Recognize an sfnt, WOFF or WOFF2 font from its first four bytes.
pub fn sniff_format(bytes: &[u8]) -> Option<FontFormat> {
    match bytes.get(..4)? {
        [0x00, 0x01, 0x00, 0x00] | b"true" => Some(FontFormat::Ttf),
        b"OTTO" => Some(FontFormat::Otf),
        b"wOFF" => Some(FontFormat::Woff),
        b"wOF2" => Some(FontFormat::Woff2),
        _ => None,
    }
}

/// What to call the font in lists: the picked file's name, or a short tag when
/// the picker only returned an opaque URI.
fn display_name(source_path: &str, id: &str) -> String {
    let path = source_path.strip_prefix("file://").unwrap_or(source_path);
    let name = Path::new(path).file_name().and_then(|name| name.to_str());
    match name {
        Some(name) if !name.is_empty() && !source_path.starts_with("content://") => name.to_owned(),
        _ => format!("字体-{}", id.get(..8).unwrap_or(id)),
    }
}

fn from_core(error: crate::CoreError) -> FontError {
    match error {
        crate::CoreError::Io(err) => FontError::Io(err),
        other => FontError::Io(io::Error::other(other.to_string())),
    }
}

/// Validate `bytes` and copy them into `fonts_dir` under a fresh id. The
/// entry is named after the picked file, or after the id when the picker hid
/// the file name.
pub fn import(fonts_dir: &Path, source_path: &str, bytes: &[u8]) -> Result<StoredFont, FontError> {
    import_with_limit(fonts_dir, source_path, bytes, MAX_FONT_BYTES)
}

fn import_with_limit(
    fonts_dir: &Path,
    source_path: &str,
    bytes: &[u8],
    limit: usize,
) -> Result<StoredFont, FontError> {
    let format = sniff_format(bytes).ok_or(FontError::UnsupportedFormat)?;
    if bytes.len() > limit {
        return Err(FontError::TooLarge);
    }
    fs::create_dir_all(fonts_dir)?;
    let id = Uuid::new_v4().to_string();
    let path = path_for(fonts_dir, &id, format.extension());
    crate::text::write_bytes_new(&path, bytes).map_err(from_core)?;
    Ok(StoredFont {
        file_name: display_name(source_path, &id),
        id,
        bytes: bytes.len(),
    })
}

fn path_for(fonts_dir: &Path, id: &str, extension: &str) -> PathBuf {
    fonts_dir.join(format!("{id}.{extension}"))
}

/// The stored file for `id`, if it is a regular file. The id is reduced to its
/// canonical spelling first, so no other path can be named. A link or a
/// directory planted under our name is left in place and reported missing.
fn locate(fonts_dir: &Path, id: &str) -> Result<PathBuf, FontError> {
    let stem = Uuid::parse_str(id)
        .map_err(|_| FontError::NotFound)?
        .to_string();
    for format in FontFormat::ALL {
        let path = path_for(fonts_dir, &stem, format.extension());
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => return Ok(path),
            Ok(_) => return Err(FontError::NotFound),
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(FontError::Io(err)),
        }
    }
    Err(FontError::NotFound)
}

/// The bytes of a stored font, or `TooLarge` past `limit` without returning
/// a truncated file. The file is opened again after the name check, so it is
/// the same file object that was seen, not a link swapped in between.
pub fn read(fonts_dir: &Path, id: &str) -> Result<Vec<u8>, FontError> {
    read_with_limit(fonts_dir, id, MAX_FONT_BYTES)
}

fn read_with_limit(fonts_dir: &Path, id: &str, limit: usize) -> Result<Vec<u8>, FontError> {
    let path = locate(fonts_dir, id)?;
    let seen = fs::symlink_metadata(&path).map_err(vanished)?;
    let file = fs::File::open(&path).map_err(vanished)?;
    if !crate::text::same_file_snapshot(&seen, &file.metadata()?)? {
        return Err(FontError::NotFound);
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(FontError::TooLarge);
    }
    Ok(bytes)
}

/// A file that was there a moment ago and is gone now (another caller may
/// have removed it) is reported as missing, not as an error.
fn vanished(error: io::Error) -> FontError {
    if error.kind() == io::ErrorKind::NotFound {
        FontError::NotFound
    } else {
        FontError::Io(error)
    }
}

/// Remove the stored copy. Returns whether a file was removed.
pub fn remove(fonts_dir: &Path, id: &str) -> Result<bool, FontError> {
    let path = match locate(fonts_dir, id) {
        Ok(path) => path,
        Err(FontError::NotFound) => return Ok(false),
        Err(error) => return Err(error),
    };
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        // Gone between the name check and the removal: nothing was removed.
        Err(error) => match vanished(error) {
            FontError::NotFound => Ok(false),
            error => Err(error),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lore-core-test-font-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn woff2(len: usize) -> Vec<u8> {
        let mut bytes = b"wOF2".to_vec();
        bytes.extend(std::iter::repeat_n(0x5a, len));
        bytes
    }

    #[test]
    fn recognizes_every_container_from_its_first_bytes() {
        assert_eq!(
            sniff_format(&[0x00, 0x01, 0x00, 0x00, 0]),
            Some(FontFormat::Ttf)
        );
        assert_eq!(sniff_format(b"true\x00"), Some(FontFormat::Ttf));
        assert_eq!(sniff_format(b"OTTO\x00"), Some(FontFormat::Otf));
        assert_eq!(sniff_format(b"wOFF\x00"), Some(FontFormat::Woff));
        assert_eq!(sniff_format(b"wOF2\x00"), Some(FontFormat::Woff2));
        assert_eq!(
            sniff_format(b"ttcf\x00"),
            None,
            "collections are not imported"
        );
        assert_eq!(sniff_format(b"\x89PNG"), None);
        assert_eq!(sniff_format(b"wO"), None);
        assert_eq!(sniff_format(&[]), None);
    }

    #[test]
    fn import_stores_under_the_format_the_bytes_show_and_read_returns_them() {
        let dir = temp_dir("roundtrip");
        let bytes = woff2(5000);
        let stored = import(&dir, "笔记.ttf", &bytes).unwrap();
        assert_eq!(stored.file_name, "笔记.ttf");
        assert_eq!(stored.bytes, bytes.len());
        assert_eq!(
            fs::read_dir(&dir).unwrap().count(),
            1,
            "no temporary file stays behind"
        );
        let path = dir.join(format!("{}.woff2", stored.id));
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(read(&dir, &stored.id).unwrap(), bytes);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_rejects_what_is_not_a_font_and_leaves_nothing_behind() {
        let dir = temp_dir("reject");
        let error = import(&dir, "photo.png", b"\x89PNG\r\n\x1a\n").unwrap_err();
        assert!(matches!(error, FontError::UnsupportedFormat));
        assert_eq!(error.code(), "unsupported-format");
        assert!(!dir.exists(), "a rejected file leaves no directory behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_refuses_what_exceeds_the_limit() {
        let dir = temp_dir("limit");
        let error = import_with_limit(&dir, "big.woff2", &woff2(101), 100).unwrap_err();
        assert!(matches!(error, FontError::TooLarge));
        assert!(
            !dir.exists(),
            "an oversized file leaves no directory behind"
        );
        assert!(import_with_limit(&dir, "ok.woff2", &woff2(96), 100).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_refuses_what_exceeds_the_limit_instead_of_truncating() {
        let dir = temp_dir("read-limit");
        let bytes = woff2(96);
        let stored = import(&dir, "a.woff2", &bytes).unwrap();
        assert_eq!(bytes.len(), 100);
        assert!(matches!(
            read_with_limit(&dir, &stored.id, 99),
            Err(FontError::TooLarge)
        ));
        assert_eq!(read_with_limit(&dir, &stored.id, 100).unwrap(), bytes);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_an_exact_stored_file_is_found() {
        let dir = temp_dir("locate");
        let stored = import(&dir, "a.woff2", &woff2(10)).unwrap();
        let other = import(&dir, "b.ttf", b"OTTO\x00").unwrap();
        for unknown in [
            "".to_string(),
            "../etc/passwd".to_string(),
            "not-a-uuid".to_string(),
            Uuid::new_v4().to_string(),
        ] {
            assert!(
                matches!(read(&dir, &unknown), Err(FontError::NotFound)),
                "{unknown}"
            );
            assert!(!remove(&dir, &unknown).unwrap(), "{unknown}");
        }
        // Other accepted spellings of the same UUID still name the file.
        assert!(read(&dir, &stored.id.replace('-', "")).is_ok());
        assert!(read(&dir, &stored.id.to_uppercase()).is_ok());
        assert_eq!(read(&dir, &other.id).unwrap(), b"OTTO\x00");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_deletes_only_the_named_copy() {
        let dir = temp_dir("remove");
        let stored = import(&dir, "mine.woff2", &woff2(10)).unwrap();
        fs::write(dir.join("notes.txt"), "keep").unwrap();
        fs::write(dir.join(".lore-1-2.tmp"), "leftover").unwrap();
        fs::write(dir.join("not-a-uuid.woff2"), "keep").unwrap();
        assert!(remove(&dir, &stored.id).unwrap());
        assert!(!dir.join(format!("{}.woff2", stored.id)).exists());
        assert!(
            !remove(&dir, &stored.id).unwrap(),
            "a second call is a no-op"
        );
        assert!(matches!(read(&dir, &stored.id), Err(FontError::NotFound)));
        assert_eq!(fs::read_to_string(dir.join("notes.txt")).unwrap(), "keep");
        assert_eq!(
            fs::read_to_string(dir.join(".lore-1-2.tmp")).unwrap(),
            "leftover"
        );
        assert_eq!(
            fs::read_to_string(dir.join("not-a-uuid.woff2")).unwrap(),
            "keep"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_planted_under_our_name_is_neither_read_nor_removed() {
        let dir = temp_dir("symlink");
        fs::create_dir_all(&dir).unwrap();
        let outside = dir.with_file_name("lore-core-test-font-target");
        fs::write(&outside, b"OTTO-secret").unwrap();
        let id = Uuid::new_v4().to_string();
        std::os::unix::fs::symlink(&outside, dir.join(format!("{id}.otf"))).unwrap();
        assert!(matches!(read(&dir, &id), Err(FontError::NotFound)));
        assert!(!remove(&dir, &id).unwrap());
        assert_eq!(fs::read(&outside).unwrap(), b"OTTO-secret");
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&outside);
    }

    #[test]
    fn display_name_falls_back_when_the_picker_hides_the_file_name() {
        assert_eq!(
            display_name("/Users/me/Fonts/思源宋体.otf", "x"),
            "思源宋体.otf"
        );
        assert_eq!(
            display_name("file:///storage/emulated/0/Kai.ttf", "x"),
            "Kai.ttf"
        );
        assert_eq!(
            display_name(
                "content://com.android.providers.downloads/document/42",
                "1a2b3c4d-5e6f"
            ),
            "字体-1a2b3c4d"
        );
        assert_eq!(display_name("", "1a2b3c4d-5e6f"), "字体-1a2b3c4d");
    }
}
