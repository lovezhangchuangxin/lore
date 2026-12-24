use std::path::{Path, PathBuf};

use crate::ModError;

pub(crate) fn safe_relative_path(rel: &str) -> Result<PathBuf, ModError> {
    let invalid = || ModError::invalid_path(format!("invalid relative path: {rel}"));
    if rel.is_empty() {
        return Err(invalid());
    }
    let mut out = PathBuf::new();
    for component in Path::new(rel).components() {
        match component {
            std::path::Component::Normal(os) => out.push(os),
            _ => return Err(invalid()),
        }
    }
    Ok(out)
}

pub(crate) fn safe_mod_parts(mod_id: &str, version: &str) -> Result<(PathBuf, PathBuf), ModError> {
    let id_path = safe_relative_path(mod_id)?;
    let version_path = safe_relative_path(version)?;
    if version_path.components().count() != 1 {
        return Err(ModError::invalid_path(format!(
            "invalid Mod version: {version}"
        )));
    }
    Ok((id_path, version_path))
}
