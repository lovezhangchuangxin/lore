use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::ModError;
use crate::path::{io, package_file, valid_id};

#[derive(Debug, Default, Serialize)]
pub struct ModCatalog {
    pub entries: Vec<ModEntry>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModEntry {
    pub id: String,
    pub version: String,
    pub official: bool,
    pub package_json: serde_json::Value,
}

impl ModEntry {
    pub(crate) fn open(dir: &Path, official: bool) -> Result<Self, ModError> {
        let path = package_file(dir, "package.json")?;
        let invalid = || ModError::invalid_mod(format!("Mod 清单无效：{}", path.display()));
        let bytes = fs::read(&path).map_err(|e| io(&path, e))?;
        let package: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        let id = package["name"]
            .as_str()
            .filter(|id| valid_id(id))
            .ok_or_else(invalid)?;
        let version = package["version"]
            .as_str()
            .filter(|v| semver::Version::parse(v).is_ok())
            .ok_or_else(invalid)?;
        if !package["lore"]["mod"].is_object() {
            return Err(invalid());
        }
        Ok(Self {
            id: id.into(),
            version: version.into(),
            official,
            package_json: package,
        })
    }

    pub(crate) fn entry(&self) -> Result<&str, ModError> {
        match self.package_json["lore"]["mod"].get("entry") {
            None => Ok("dist/index.js"),
            Some(serde_json::Value::String(rel)) => Ok(rel.strip_prefix("./").unwrap_or(rel)),
            _ => Err(ModError::invalid_mod(format!("Mod {} 入口无效", self.id))),
        }
    }

    pub(crate) fn script(&self, dir: &Path) -> Result<String, ModError> {
        let path = package_file(dir, self.entry()?)?;
        let script = fs::read_to_string(&path).map_err(|e| io(&path, e))?;
        if script.trim().is_empty() {
            return Err(ModError::invalid_mod(format!(
                "空的 Mod 入口：{}",
                path.display()
            )));
        }
        Ok(script)
    }
}
