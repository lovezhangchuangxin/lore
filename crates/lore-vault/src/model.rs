use lore_core::NewlineKind;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VaultTree {
    pub books: Vec<BookSummary>,
    pub directories: Vec<DirectorySummary>,
    pub documents: Vec<DocumentSummary>,
    pub notices: Vec<ScanNotice>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ScanNotice {
    pub code: String,
    pub rel_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BookSummary {
    pub name: String,
    /// Vault-relative path of the book directory.
    pub rel_path: String,
    /// Chapters directly under `正文/`.
    pub chapters: Vec<ChapterSummary>,
    /// Volume folders under `正文/`, in display order.
    pub volumes: Vec<VolumeSummary>,
    /// Ordinary directories outside `正文/`.
    pub directories: Vec<DirectorySummary>,
    /// Ordinary documents outside `正文/`, plus misplaced `.md` under `正文/`.
    pub documents: Vec<DocumentSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VolumeSummary {
    pub name: String,
    pub rel_path: String,
    pub chapters: Vec<ChapterSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ChapterSummary {
    pub title: String,
    /// Vault-relative path, always `/` separated.
    pub rel_path: String,
    /// File name as stored on disk, in case the UI needs to show it.
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct DirectorySummary {
    pub name: String,
    pub rel_path: String,
    pub directories: Vec<DirectorySummary>,
    pub documents: Vec<DocumentSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct DocumentSummary {
    pub title: String,
    pub rel_path: String,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct CreateResult {
    pub tree: VaultTree,
    pub rel_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RenameResult {
    pub tree: VaultTree,
    pub rel_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct TreeResult {
    pub tree: VaultTree,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ImportReport {
    pub source_encoding: String,
    pub source_newline: NewlineKind,
    pub source_bom: bool,
    pub lossy: bool,
    pub chapters: usize,
    pub volumes: usize,
    pub is_book: bool,
    pub used_fallback: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ImportBookResult {
    pub tree: VaultTree,
    pub rel_path: String,
    pub report: ImportReport,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ImportDocumentResult {
    pub tree: VaultTree,
    pub rel_path: String,
    pub report: ImportReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct BookMeta {
    pub version: u32,
    pub title: String,
}

impl BookMeta {
    pub(crate) fn new(title: impl Into<String>) -> Self {
        Self {
            version: 1,
            title: title.into(),
        }
    }
}
