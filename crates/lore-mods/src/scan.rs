use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::Path;

use crate::path::{safe_mod_parts, safe_relative_path};
use crate::sync::read_official_registry;
use crate::{ModEntry, ModError};

fn split_semver(version: &str) -> Option<(u64, u64, u64, Option<&str>)> {
    let core = version.split('+').next().unwrap_or(version);
    let (core, prerelease) = match core.split_once('-') {
        Some((core, prerelease)) => (core, Some(prerelease)),
        None => (core, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, prerelease))
}

fn compare_prerelease(left: Option<&str>, right: Option<&str>) -> Ordering {
    match (left, right) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(left), Some(right)) => {
            let mut left_parts = left.split('.');
            let mut right_parts = right.split('.');
            loop {
                match (left_parts.next(), right_parts.next()) {
                    (None, None) => return Ordering::Equal,
                    (None, Some(_)) => return Ordering::Less,
                    (Some(_), None) => return Ordering::Greater,
                    (Some(left_part), Some(right_part)) => {
                        let ordering = match (left_part.parse::<u64>(), right_part.parse::<u64>()) {
                            (Ok(left_num), Ok(right_num)) => left_num.cmp(&right_num),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => left_part.cmp(right_part),
                        };
                        if ordering != Ordering::Equal {
                            return ordering;
                        }
                    }
                }
            }
        }
    }
}

pub(crate) fn compare_semver(left: &str, right: &str) -> Ordering {
    match (split_semver(left), split_semver(right)) {
        (Some((lmaj, lmin, lpat, lpre)), Some((rmaj, rmin, rpat, rpre))) => (lmaj, lmin, lpat)
            .cmp(&(rmaj, rmin, rpat))
            .then_with(|| compare_prerelease(lpre, rpre)),
        _ => left.cmp(right),
    }
}

pub fn collect_mods(mods_root: &Path) -> Result<Vec<ModEntry>, ModError> {
    if !mods_root.is_dir() {
        return Ok(Vec::new());
    }
    let official_versions = read_official_registry(mods_root);
    let mut mods: BTreeMap<String, ModEntry> = BTreeMap::new();
    let mut stack = vec![(mods_root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 4 {
            continue;
        }
        let package_json_path = dir.join("package.json");
        if package_json_path.is_file()
            && let Ok(raw) = std::fs::read_to_string(&package_json_path)
            && let Ok(package) = serde_json::from_str::<serde_json::Value>(&raw)
            && let (Some(id), Some(version)) = (
                package.get("name").and_then(|value| value.as_str()),
                package.get("version").and_then(|value| value.as_str()),
            )
        {
            let id = id.to_string();
            let version = version.to_string();
            let relative = dir.strip_prefix(mods_root).unwrap_or(&dir);
            if relative == Path::new(&id).join(&version) {
                let official = official_versions
                    .get(&id)
                    .is_some_and(|expected| expected == &version);
                let entry = ModEntry {
                    id: id.clone(),
                    version: version.clone(),
                    official,
                    package_json: package,
                };
                let replace = mods.get(&id).is_none_or(|existing| {
                    compare_semver(existing.version.as_str(), version.as_str()) == Ordering::Less
                });
                if replace {
                    mods.insert(id, entry);
                }
                continue;
            }
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                stack.push((entry.path(), depth + 1));
            }
        }
    }
    Ok(mods.into_values().collect())
}

pub fn read_mod_file(
    mods_root: &Path,
    mod_id: &str,
    version: &str,
    relative_path: &str,
) -> Result<String, ModError> {
    let (id_path, version_path) = safe_mod_parts(mod_id, version)?;
    let rel_path = safe_relative_path(relative_path)?;
    let root = std::fs::canonicalize(mods_root)
        .map_err(|err| ModError::io(format!("cannot open Mods directory: {err}")))?;
    let candidate = mods_root.join(&id_path).join(&version_path).join(&rel_path);
    let resolved = std::fs::canonicalize(&candidate)
        .map_err(|err| ModError::io(format!("cannot read Mod file: {err}")))?;
    if !resolved.starts_with(&root) {
        return Err(ModError::invalid_path(format!(
            "Mod file escapes mods directory: {relative_path}"
        )));
    }
    std::fs::read_to_string(&resolved)
        .map_err(|err| ModError::io(format!("failed to read Mod file: {err}")))
}
