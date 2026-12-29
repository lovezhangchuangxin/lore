use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Version is the digest of the normalized editor source, before projection.
#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchVersion {
    pub path: String,
    pub version: String,
}

/// Only uncached ordinary Markdown needs the editor's GFM parser in a worker.
#[derive(Debug, Deserialize, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchText {
    pub path: String,
    pub version: String,
    pub text: String,
}

#[derive(Default, Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchBatch {
    pub ready: Vec<SearchVersion>,
    pub pending: Vec<SearchText>,
    pub failed: Vec<String>,
    pub warning: Option<String>,
}

/// Overlays are projected, confirmed edits. They are never put into SQLite.
#[derive(Debug, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchSource {
    pub path: String,
    pub version: String,
    #[ts(optional)]
    pub overlay: Option<String>,
    #[ts(optional)]
    pub until: Option<usize>,
}

#[derive(Debug, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SearchRequest {
    pub files: Vec<SearchSource>,
    pub query: String,
    pub match_case: bool,
    pub reverse: bool,
    pub skip_files: usize,
    pub file_limit: usize,
    pub skip_hits: usize,
    pub hit_limit: usize,
    pub expanded: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchHit {
    // Display text, UTF-16. Never a UTF-8 byte offset.
    pub offset: usize,
    pub paragraph: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
pub struct SearchGroup {
    pub path: String,
    pub version: String,
    pub count: usize,
    pub hits: Vec<SearchHit>,
}

#[derive(Debug, Default, Serialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SearchPage {
    pub total: usize,
    pub file_count: usize,
    pub groups: Vec<SearchGroup>,
    pub missing: Vec<String>,
}
