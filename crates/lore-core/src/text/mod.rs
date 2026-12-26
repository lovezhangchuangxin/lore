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
pub use write::{write_text_atomic, write_text_new};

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

/// A disk version, also returned by a successful save. The hash covers raw bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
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
    pub fn version(&self) -> SaveResult {
        SaveResult {
            mtime_ms: self.mtime_ms,
            hash: self.hash.clone(),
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
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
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
    Ok(decode_text(&bytes, modified))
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
    }
}
