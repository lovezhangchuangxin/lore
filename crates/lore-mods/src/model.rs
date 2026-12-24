use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModEntry {
    pub id: String,
    pub version: String,
    pub official: bool,
    pub package_json: serde_json::Value,
}
