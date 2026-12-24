use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::ModError;
use crate::path::{safe_mod_parts, safe_relative_path};

pub type EmbeddedModFile<'a> = (&'a str, &'a [u8]);
pub type EmbeddedModPackage<'a> = (&'a str, &'a [EmbeddedModFile<'a>]);

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), ModError> {
    if let Ok(existing) = std::fs::read(path)
        && existing == bytes
    {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|err| ModError::io(format!("failed to create Mod directory: {err}")))?;
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("mod");
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_file_name(format!(".{file_name}.tmp-{}-{counter}", std::process::id()));
    std::fs::write(&temp, bytes)
        .map_err(|err| ModError::io(format!("failed to write Mod file: {err}")))?;
    if let Err(err) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(ModError::io(format!("failed to replace Mod file: {err}")));
    }
    Ok(())
}

fn copy_dir_contents(src: &Path, dst: &Path) -> Result<(), ModError> {
    std::fs::create_dir_all(dst)
        .map_err(|err| ModError::io(format!("failed to create Mod directory: {err}")))?;
    let entries = std::fs::read_dir(src)
        .map_err(|err| ModError::io(format!("failed to read Mod directory: {err}")))?;
    for entry in entries {
        let entry =
            entry.map_err(|err| ModError::io(format!("failed to read Mod entry: {err}")))?;
        let source = entry.path();
        let target = dst.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|err| ModError::io(format!("failed to inspect Mod entry: {err}")))?;
        if file_type.is_dir() {
            copy_dir_contents(&source, &target)?;
        } else if file_type.is_file() {
            let bytes = std::fs::read(&source)
                .map_err(|err| ModError::io(format!("failed to read Mod file: {err}")))?;
            write_bytes_atomic(&target, &bytes)?;
        }
    }
    Ok(())
}

fn official_registry_path(mods_root: &Path) -> PathBuf {
    mods_root.join(".official.json")
}

pub(crate) fn read_official_registry(mods_root: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(official_registry_path(mods_root))
        .ok()
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
        .unwrap_or_default()
}

fn package_identity(package: &serde_json::Value) -> Result<(String, String), ModError> {
    let id = package
        .get("name")
        .and_then(|value| value.as_str())
        .ok_or_else(|| ModError::invalid_mod("bundled Mod has no name"))?;
    let version = package
        .get("version")
        .and_then(|value| value.as_str())
        .ok_or_else(|| ModError::invalid_mod("bundled Mod has no version"))?;
    Ok((id.to_string(), version.to_string()))
}

/// Remove superseded official versions / dropped official Mods and record the
/// current bundle in `.official.json` (outside package directories so a
/// third-party package cannot self-declare as official).
fn finalize_official_mods(
    mods_root: &Path,
    bundled: &BTreeMap<String, String>,
) -> Result<(), ModError> {
    let previous = read_official_registry(mods_root);
    for (id, version) in bundled {
        let (id_path, version_path) = safe_mod_parts(id, version)?;
        let id_root = mods_root.join(&id_path);
        if let Ok(entries) = std::fs::read_dir(&id_root) {
            for entry in entries.flatten() {
                let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
                if !is_dir || entry.file_name().as_os_str() == version_path.as_os_str() {
                    continue;
                }
                let path = entry.path();
                std::fs::remove_dir_all(&path).map_err(|err| {
                    ModError::io(format!("failed to prune old Mod version: {err}"))
                })?;
            }
        }
    }
    for (old_id, old_version) in &previous {
        if bundled.get(old_id) == Some(old_version) {
            continue;
        }
        if let Ok((id_path, version_path)) = safe_mod_parts(old_id, old_version) {
            let stale = mods_root.join(id_path).join(version_path);
            if stale.exists() {
                std::fs::remove_dir_all(&stale).map_err(|err| {
                    ModError::io(format!("failed to prune retired official Mod: {err}"))
                })?;
            }
        }
    }
    let bytes = serde_json::to_vec_pretty(bundled)
        .map_err(|err| ModError::io(format!("failed to serialize official Mod registry: {err}")))?;
    write_bytes_atomic(&official_registry_path(mods_root), &bytes)
}

pub fn sync_bundled_mods(bundled_root: &Path, mods_root: &Path) -> Result<(), ModError> {
    if !bundled_root.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(mods_root)
        .map_err(|err| ModError::io(format!("failed to create Mods directory: {err}")))?;
    let entries = std::fs::read_dir(bundled_root)
        .map_err(|err| ModError::io(format!("failed to read bundled Mods: {err}")))?;
    let mut bundled = BTreeMap::new();
    for entry in entries {
        let entry =
            entry.map_err(|err| ModError::io(format!("failed to read bundled Mod: {err}")))?;
        let package_dir = entry.path();
        if !package_dir.is_dir() {
            continue;
        }
        let package_json_path = package_dir.join("package.json");
        if !package_json_path.is_file() {
            continue;
        }
        let raw = std::fs::read_to_string(&package_json_path)
            .map_err(|err| ModError::io(format!("failed to read bundled package.json: {err}")))?;
        let package: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|err| ModError::invalid_mod(format!("invalid bundled package.json: {err}")))?;
        let (id, version) = package_identity(&package)?;
        let (id_path, version_path) = safe_mod_parts(&id, &version)?;
        let target = mods_root.join(&id_path).join(&version_path);
        copy_dir_contents(&package_dir, &target)?;
        let legacy_marker = target.join(".official");
        if legacy_marker.exists() {
            let _ = std::fs::remove_file(legacy_marker);
        }
        bundled.insert(id, version);
    }
    finalize_official_mods(mods_root, &bundled)
}

pub fn sync_embedded_bundled_mods(
    mods_root: &Path,
    packages: &[EmbeddedModPackage<'_>],
) -> Result<(), ModError> {
    std::fs::create_dir_all(mods_root)
        .map_err(|err| ModError::io(format!("failed to create Mods directory: {err}")))?;
    let mut bundled = BTreeMap::new();
    for (_package_dir, files) in packages {
        let Some(package_json) = files
            .iter()
            .find(|(rel, _)| *rel == "package.json")
            .map(|(_, bytes)| *bytes)
        else {
            continue;
        };
        let package: serde_json::Value = serde_json::from_slice(package_json)
            .map_err(|err| ModError::invalid_mod(format!("invalid bundled package.json: {err}")))?;
        let (id, version) = package_identity(&package)?;
        let (id_path, version_path) = safe_mod_parts(&id, &version)?;
        let target_root = mods_root.join(&id_path).join(&version_path);
        for (rel, bytes) in files.iter() {
            let rel_path = safe_relative_path(rel)?;
            let target = target_root.join(&rel_path);
            write_bytes_atomic(&target, bytes)?;
        }
        let legacy_marker = target_root.join(".official");
        if legacy_marker.exists() {
            let _ = std::fs::remove_file(legacy_marker);
        }
        bundled.insert(id, version);
    }
    finalize_official_mods(mods_root, &bundled)
}

pub fn refresh_bundled_mods(
    bundled: Option<&Path>,
    mods_root: &Path,
    embedded: &[EmbeddedModPackage<'_>],
) -> Result<(), ModError> {
    match bundled {
        Some(bundled) if bundled.is_dir() => sync_bundled_mods(bundled, mods_root),
        _ => sync_embedded_bundled_mods(mods_root, embedded),
    }
}
