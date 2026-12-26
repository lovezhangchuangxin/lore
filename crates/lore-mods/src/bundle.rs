//! The build and desktop hot reload read the same inputs. No part of a
//! user's installation participates in building or updating this table.
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path};

use crate::path::{check, io};
use crate::{ModEntry, ModError};

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct OfficialMods(pub(crate) BTreeMap<String, (ModEntry, String)>);

impl OfficialMods {
    pub fn from_workspace(root: &Path) -> Result<Self, ModError> {
        check(root, true)?;
        let mut mods = Self::default();
        for child in fs::read_dir(root).map_err(|e| io(root, e))? {
            let child = child.map_err(|e| io(root, e))?;
            let dir = child.path();
            let kind = child.file_type().map_err(|e| io(&dir, e))?;
            if kind.is_file() || child.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            check(&dir, true)?;
            // Git can remove a package while leaving ignored dist/ or node_modules/.
            // A broken link or unreadable manifest is still a declared input.
            if let Err(e) = fs::symlink_metadata(dir.join("package.json"))
                && e.kind() == std::io::ErrorKind::NotFound
            {
                continue;
            }
            let entry = ModEntry::open(&dir, true)?;
            let script = entry.script(&dir)?;
            let id = entry.id.clone();
            if mods.0.insert(id.clone(), (entry, script)).is_some() {
                return Err(ModError::invalid_mod(format!("官方 Mod ID 重复：{id}")));
            }
        }
        Ok(mods)
    }
}
