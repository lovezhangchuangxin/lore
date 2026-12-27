//! Portable wire contracts shared by the Tauri adapters and the subprocess tests.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{NewlineKind, TextFile, text::sha256_hex};

/// A nonce distinguishes retries, even for identical text at the same path.
#[derive(Debug, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub id: String,
    pub content_hash: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct Reply<T> {
    request_id: String,
    rel_path: Option<String>,
    result: T,
}

impl Request {
    // This digest covers the exact input, before any newline conversion.
    pub fn accepts(&self, content: &str) -> bool {
        self.content_hash
            .as_ref()
            .is_some_and(|h| *h == sha256_hex(content.as_bytes()))
    }

    pub fn reply<T>(self, rel_path: Option<String>, result: T) -> Reply<T> {
        Reply {
            request_id: self.id,
            rel_path,
            result,
        }
    }
}

/// Metadata preceding the decoded UTF-8 body. The disk hash is over the
/// original bytes, which may use a different encoding or line endings.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
pub struct OpenChapterMeta {
    pub request_id: String,
    pub rel_path: String,
    pub kind: String,
    pub encoding: String,
    pub newline: NewlineKind,
    pub bom: bool,
    pub lossy: bool,
    #[ts(type = "number")]
    pub mtime_ms: i64,
    pub hash: String,
    pub body_bytes: usize,
    pub body_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provider_identity: Option<String>,
}

pub fn encode_frame(
    request_id: String,
    rel_path: &str,
    kind: &str,
    file: TextFile,
    provider_identity: Option<String>,
) -> std::io::Result<Vec<u8>> {
    let meta = OpenChapterMeta {
        request_id,
        rel_path: rel_path.to_string(),
        kind: kind.to_string(),
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtime_ms: file.mtime_ms,
        hash: file.hash,
        body_bytes: file.text.len(),
        body_hash: sha256_hex(file.text.as_bytes()),
        file_key: file.file_key,
        provider_identity,
    };
    let header = serde_json::to_vec(&meta)?;
    let header_len = u32::try_from(header.len())
        .map_err(|_| std::io::Error::other("document header is too large"))?;
    let mut frame = Vec::with_capacity(4 + header.len() + file.text.len());
    frame.extend_from_slice(&header_len.to_le_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(file.text.as_bytes());
    Ok(frame)
}
