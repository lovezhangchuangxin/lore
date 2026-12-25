//! Reading a text file's title from its head, without reading it whole.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;

use crate::CoreError;
use crate::path::title_from_content;

use super::read_text_file;

/// How much of a file is read before it counts as long.
const HEAD: usize = 64 * 1024;

/// The title of a text file whose stem is `stem`: its first line when that is
/// `# 标题`, the stem otherwise. It is the title taken from [`read_text_file`],
/// without reading most files whole.
///
/// A file that ends before filling the head and is UTF-8 is decoded by
/// `read_text_file` as exactly the bytes read here, so its first line is taken
/// from them. Any other file — longer, in another encoding or with damaged
/// bytes — is read whole.
pub fn read_title(path: &Path, stem: &str) -> Result<String, CoreError> {
    match utf8_head(path)? {
        Some(line) => Ok(title_from_content(&line, stem)),
        None => {
            let file = read_text_file(path)?;
            Ok(title_from_content(&file.text, stem))
        }
    }
}

/// The first line of a UTF-8 file that ends before the head is full, without
/// its line ending; `None` for any other file.
fn utf8_head(path: &Path) -> Result<Option<String>, CoreError> {
    let mut file = fs::File::open(path).map_err(|e| CoreError::Io(e).with_path(path))?;
    let mut bytes = [0u8; HEAD];
    let mut filled = 0;
    while filled < bytes.len() {
        let read = loop {
            match file.read(&mut bytes[filled..]) {
                // The whole read waits out an interrupted read and succeeds;
                // giving up here would make the two titles differ.
                Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                read => break read,
            }
        }
        .map_err(|e| CoreError::Io(e).with_path(path))?;
        if read == 0 {
            break;
        }
        filled += read;
    }
    if filled == bytes.len() {
        // The file may be longer, so it is not known to be UTF-8 as a whole.
        return Ok(None);
    }
    let Ok(text) = std::str::from_utf8(&bytes[..filled]) else {
        return Ok(None);
    };
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // The full reader normalizes line endings to LF, so either kind ends the
    // first line.
    let end = text.find(['\n', '\r']).unwrap_or(text.len());
    Ok(Some(text[..end].to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lore-core-test-title-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The title `read_text_file` gives a file, which `read_title` must match.
    fn title_of_full_read(path: &Path, stem: &str) -> String {
        title_from_content(&read_text_file(path).unwrap().text, stem)
    }

    /// The first line `utf8_head` settles a file from; `""` for an empty one,
    /// `None` when the file is to be read whole.
    fn settled(dir: &Path, name: &str, bytes: &[u8]) -> Option<String> {
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        utf8_head(&path).unwrap()
    }

    #[test]
    fn takes_the_title_from_the_first_line() {
        let dir = temp_dir("first-line");
        for (content, expected) in [
            ("# 标题\n\n正文\n", "标题"),
            ("# 标题", "标题"),
            ("#  两侧留白  \r\n\r\n正文", "两侧留白"),
            ("\u{feff}# 带BOM\n正文", "带BOM"),
            ("没有标题行\n\n正文", "章节"),
            ("#\n正文", "章节"),
            ("# \n正文", "章节"),
            ("", "章节"),
            // The full reader normalizes line endings first, so a line break of
            // either kind ends the first line.
            ("# 标题\r第二段\n正文", "标题"),
            ("正文\r\n# 晚来的标题\n", "章节"),
            // A NUL is valid UTF-8; the full reader keeps it and so is the title.
            ("# a\0b\n", "a\0b"),
        ] {
            let path = dir.join("章节.md");
            fs::write(&path, content).unwrap();
            assert_eq!(read_title(&path, "章节").unwrap(), expected, "{content:?}");
            assert_eq!(title_of_full_read(&path, "章节"), expected, "{content:?}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    /// Which files are settled from their head. Without this, a head that
    /// never settles anything would still give the right titles, only slowly.
    #[test]
    fn settles_a_short_utf8_file_from_its_head_and_no_other() {
        let dir = temp_dir("settled");
        assert_eq!(
            settled(&dir, "标题.md", "# 标题\n正文".as_bytes()),
            Some("# 标题".to_string())
        );
        assert_eq!(settled(&dir, "空.md", b""), Some(String::new()));
        assert_eq!(
            settled(&dir, "只有BOM.md", b"\xEF\xBB\xBF"),
            Some(String::new())
        );
        assert_eq!(
            settled(
                &dir,
                "差一字节.md",
                format!("# 标题\n{}", "x".repeat(HEAD - "# 标题\n".len() - 1)).as_bytes()
            ),
            Some("# 标题".to_string())
        );
        // A file as long as the head may have more to it; the others are not
        // UTF-8.
        for (name, bytes) in [
            ("刚好一个头.md", vec![b'x'; HEAD]),
            (
                "长文.md",
                format!("# 长文\n{}", "x".repeat(HEAD)).into_bytes(),
            ),
            ("坏字节.md", b"# \xFF\n".to_vec()),
            ("GBK.md", vec![0x23, 0x20, 0xD6, 0xD0, 0x0A]),
        ] {
            assert_eq!(settled(&dir, name, &bytes), None, "{name}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_whole_the_files_its_head_cannot_settle() {
        let dir = temp_dir("whole");
        let stem = "章节";
        // A GBK title whose bytes also happen to be valid UTF-8, as one title in
        // fifty two-character ones does: only the whole file can tell the two apart.
        let mut gbk = vec![0x23, 0x20, 0xC2, 0xA1, 0xC2, 0xA1, 0x0A];
        gbk.extend(std::iter::repeat_n([0xD5, 0xFD, 0xCE, 0xC4], 2000).flatten());
        let mut bomless_utf16 = Vec::new();
        for unit in "# 标题\n正文".encode_utf16() {
            bomless_utf16.extend_from_slice(&unit.to_be_bytes());
        }
        let mut bom_then_damaged = vec![0xEF, 0xBB, 0xBF];
        bom_then_damaged.extend_from_slice("# 标题\n".as_bytes());
        bom_then_damaged.extend(std::iter::repeat_n(0xFE, 300));
        for (name, bytes) in [
            (
                "长文.md",
                format!("# 长文\n{}", "x".repeat(HEAD + 1)).into_bytes(),
            ),
            (
                "刚好一个头.md",
                format!("# 标题\n{}", "x".repeat(HEAD - "# 标题\n".len())).into_bytes(),
            ),
            (
                "长标题行.md",
                format!("# {}\n正文", "长".repeat(HEAD / 3 + 1)).into_bytes(),
            ),
            ("GBK.md", {
                // `# 中文` and a body of `正文`, in GBK.
                let mut bytes = vec![0x23, 0x20, 0xD6, 0xD0, 0xCE, 0xC4, 0x0A];
                bytes.extend(std::iter::repeat_n([0xD5, 0xFD, 0xCE, 0xC4], 2000).flatten());
                bytes
            }),
            ("GBK标题像UTF8.md", gbk),
            ("UTF16.md", {
                let mut bytes = vec![0xFF, 0xFE];
                for unit in "# 标题\r\n正文".encode_utf16() {
                    bytes.extend_from_slice(&unit.to_le_bytes());
                }
                bytes
            }),
            ("无BOM的UTF16.md", bomless_utf16),
            ("BOM后损坏.md", bom_then_damaged),
            ("坏字节.md", b"# \xFF\xFE\n\xFD".to_vec()),
        ] {
            let path = dir.join(name);
            fs::write(&path, &bytes).unwrap();
            assert_eq!(
                read_title(&path, stem).unwrap(),
                title_of_full_read(&path, stem),
                "{name}"
            );
        }
        // The whole read gives each of these the title it has a right to.
        for (name, expected) in [
            ("长文.md", "长文"),
            ("刚好一个头.md", "标题"),
            ("GBK.md", "中文"),
            ("UTF16.md", "标题"),
            ("GBK标题像UTF8.md", "隆隆"),
        ] {
            assert_eq!(
                read_title(&dir.join(name), stem).unwrap(),
                expected,
                "{name}"
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_missing_file_and_a_folder_are_errors() {
        let dir = temp_dir("missing");
        assert!(matches!(
            read_title(Path::new("/nonexistent/章节.md"), "章节"),
            Err(CoreError::Io(_))
        ));
        assert!(matches!(read_title(&dir, "章节"), Err(CoreError::Io(_))));
        fs::remove_dir_all(dir).unwrap();
    }
}
