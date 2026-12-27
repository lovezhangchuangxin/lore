//! Reading and writing text files in the vault's encodings, and the
//! information the editor keeps about one text file.

mod decode;
mod head;
mod write;

#[cfg(test)]
mod tests;

use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use decode::{decode_bytes, normalize_newlines};

pub use head::read_title;
pub use write::{write_bytes_atomic, write_bytes_new, write_text_atomic, write_text_new};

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
    pub file_key: Option<String>,
}

/// A disk version, also returned by a successful save. The hash covers raw bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(rename_all = "camelCase")]
pub struct SaveResult {
    #[ts(type = "number")]
    pub mtime_ms: i64,
    pub hash: String,
    // Changes on a local atomic replacement. Never used as a permanent ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file_key: Option<String>,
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
    pub fn version(&self) -> SaveResult {
        SaveResult {
            mtime_ms: self.mtime_ms,
            hash: self.hash.clone(),
            file_key: self.file_key.clone(),
        }
    }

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

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    digest_hex(&hasher.finalize())
}

fn digest_hex(digest: &[u8]) -> String {
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// A conservative continuity check alongside mtime and raw bytes. Rename
/// within one volume preserves this key. A copy or atomic replacement need
/// not. Opaque outside the host, and not an authentication mechanism.
pub fn file_key(metadata: &fs::Metadata) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Birth time changes with `utimes` on some filesystems (including
        // macOS), while dev/inode still identifies the same object. A copy or
        // atomic replacement receives a different inode.
        Some(sha256_hex(
            format!("{}:{}", metadata.dev(), metadata.ino()).as_bytes(),
        ))
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

/// Recheck a regular file across a bounded read. These metadata checks complement
/// a separate byte comparison and detect a directory-entry swap during the read.
pub fn same_file_snapshot(before: &fs::Metadata, after: &fs::Metadata) -> std::io::Result<bool> {
    if !before.is_file()
        || !after.is_file()
        || before.modified()? != after.modified()?
        || before.len() != after.len()
    {
        return Ok(false);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (
            before.dev(),
            before.ino(),
            before.ctime(),
            before.ctime_nsec(),
        ) != (after.dev(), after.ino(), after.ctime(), after.ctime_nsec())
        {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Check raw bytes without decoding or holding a second whole manuscript in
/// memory. Metadata and bytes must describe the same open file.
pub fn disk_version(path: &Path) -> std::io::Result<SaveResult> {
    let mut input = fs::File::open(path)?;
    let before = input.metadata()?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 32 * 1024];
    loop {
        let n = match input.read(&mut buffer) {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    let after = input.metadata()?;
    if !same_file_snapshot(&before, &after)? {
        return Err(std::io::Error::other("核对期间文件已变化"));
    }
    Ok(SaveResult {
        mtime_ms: system_time_ms(before.modified()?),
        hash: digest_hex(&digest.finalize()),
        file_key: file_key(&before),
    })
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
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(usize::try_from(metadata.len()).unwrap_or(usize::MAX))
        .map_err(|_| {
            crate::CoreError::Io(std::io::Error::other("文件过大，无法完整读取")).with_path(path)
        })?;
    file.read_to_end(&mut bytes)
        .map_err(|e| crate::CoreError::Io(e).with_path(path))?;
    if bytes.len() as u64 != metadata.len() || !same_file_snapshot(&metadata, &fs::metadata(path)?)?
    {
        return Err(
            crate::CoreError::Io(std::io::Error::other("读取期间文件已变化，请重新打开"))
                .with_path(path),
        );
    }
    let mut text = decode_text(&bytes, modified);
    text.file_key = file_key(&metadata);
    Ok(text)
}

/// Decode provider bytes with the same encoding and newline rules as local files.
pub fn decode_text(bytes: &[u8], modified: i64) -> TextFile {
    let decoded = decode_bytes(bytes);
    let (text, newline) = normalize_newlines(&decoded.text);
    let hash = sha256_hex(bytes);
    TextFile {
        text,
        encoding: decoded.encoding,
        newline,
        bom: decoded.bom,
        lossy: decoded.lossy,
        mtime_ms: modified,
        hash,
        file_key: None,
    }
}
