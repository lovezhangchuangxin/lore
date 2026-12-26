use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::NewlineKind;

/// Metadata that precedes the raw UTF-8 chapter text in the binary response
/// of `open_chapter`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct OpenChapterMeta {
    pub rel_path: String,
    /// "chapter" or "document", classified from the file path by the vault.
    pub kind: String,
    pub encoding: String,
    pub newline: NewlineKind,
    pub bom: bool,
    /// True when decoding lost bytes or produced NUL/replacement characters.
    pub lossy: bool,
    #[ts(type = "number")]
    pub mtime_ms: i64,
    pub hash: String,
    // Opaque provider document identity for guarded SAF saves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provider_identity: Option<String>,
}
