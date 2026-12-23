use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

use serde::Serialize;
use tauri::Manager;

use super::{CommandError, join_error};

include!(concat!(env!("OUT_DIR"), "/embedded_mods.rs"));

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModEntry {
    id: String,
    version: String,
    official: bool,
    package_json: serde_json::Value,
}

fn safe_relative_path(rel: &str) -> Result<PathBuf, CommandError> {
    let invalid = || CommandError::new("invalid-path", format!("invalid relative path: {rel}"));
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

fn safe_mod_parts(mod_id: &str, version: &str) -> Result<(PathBuf, PathBuf), CommandError> {
    let id_path = safe_relative_path(mod_id)?;
    let version_path = safe_relative_path(version)?;
    if version_path.components().count() != 1 {
        return Err(CommandError::new(
            "invalid-path",
            format!("invalid Mod version: {version}"),
        ));
    }
    Ok((id_path, version_path))
}

fn app_mods_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))?;
    Ok(base.join("mods"))
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), CommandError> {
    if let Ok(existing) = std::fs::read(path)
        && existing == bytes
    {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| {
            CommandError::new("io", format!("failed to create Mod directory: {err}"))
        })?;
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("mod");
    let counter = TEMP_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
    let temp = path.with_file_name(format!(".{file_name}.tmp-{}-{counter}", std::process::id()));
    std::fs::write(&temp, bytes)
        .map_err(|err| CommandError::new("io", format!("failed to write Mod file: {err}")))?;
    if let Err(err) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(CommandError::new(
            "io",
            format!("failed to replace Mod file: {err}"),
        ));
    }
    Ok(())
}

/// Official Mod resources bundled with the app. In debug builds the synced
/// source-tree copy wins so `tauri dev` hot reload reads fresh artifacts without
/// waiting for a rebuild; release builds only use packaged resources.
fn bundled_mods_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(debug_assertions)]
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("bundled-mods")
            .to_path_buf(),
    );
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("bundled-mods"));
        candidates.push(resource_dir.join("resources").join("bundled-mods"));
    }
    candidates.into_iter().find(|path| path.is_dir())
}

fn copy_dir_contents(src: &Path, dst: &Path) -> Result<(), CommandError> {
    std::fs::create_dir_all(dst)
        .map_err(|err| CommandError::new("io", format!("failed to create Mod directory: {err}")))?;
    let entries = std::fs::read_dir(src)
        .map_err(|err| CommandError::new("io", format!("failed to read Mod directory: {err}")))?;
    for entry in entries {
        let entry = entry
            .map_err(|err| CommandError::new("io", format!("failed to read Mod entry: {err}")))?;
        let source = entry.path();
        let target = dst.join(entry.file_name());
        let file_type = entry.file_type().map_err(|err| {
            CommandError::new("io", format!("failed to inspect Mod entry: {err}"))
        })?;
        if file_type.is_dir() {
            copy_dir_contents(&source, &target)?;
        } else if file_type.is_file() {
            let bytes = std::fs::read(&source).map_err(|err| {
                CommandError::new("io", format!("failed to read Mod file: {err}"))
            })?;
            write_bytes_atomic(&target, &bytes)?;
        }
    }
    Ok(())
}

fn official_registry_path(mods_root: &Path) -> PathBuf {
    mods_root.join(".official.json")
}

fn read_official_registry(mods_root: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(official_registry_path(mods_root))
        .ok()
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
        .unwrap_or_default()
}

fn package_identity(package: &serde_json::Value) -> Result<(String, String), CommandError> {
    let id = package
        .get("name")
        .and_then(|value| value.as_str())
        .ok_or_else(|| CommandError::new("invalid-mod", "bundled Mod has no name"))?;
    let version = package
        .get("version")
        .and_then(|value| value.as_str())
        .ok_or_else(|| CommandError::new("invalid-mod", "bundled Mod has no version"))?;
    Ok((id.to_string(), version.to_string()))
}

/// Remove superseded official versions / dropped official Mods and record the
/// current bundle in `.official.json` (outside package directories so a
/// third-party package cannot self-declare as official).
fn finalize_official_mods(
    mods_root: &Path,
    bundled: &BTreeMap<String, String>,
) -> Result<(), CommandError> {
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
                    CommandError::new("io", format!("failed to prune old Mod version: {err}"))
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
                    CommandError::new("io", format!("failed to prune retired official Mod: {err}"))
                })?;
            }
        }
    }
    let bytes = serde_json::to_vec_pretty(bundled).map_err(|err| {
        CommandError::new(
            "io",
            format!("failed to serialize official Mod registry: {err}"),
        )
    })?;
    write_bytes_atomic(&official_registry_path(mods_root), &bytes)
}

fn sync_bundled_mods(bundled_root: &Path, mods_root: &Path) -> Result<(), CommandError> {
    if !bundled_root.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(mods_root).map_err(|err| {
        CommandError::new("io", format!("failed to create Mods directory: {err}"))
    })?;
    let entries = std::fs::read_dir(bundled_root)
        .map_err(|err| CommandError::new("io", format!("failed to read bundled Mods: {err}")))?;
    let mut bundled = BTreeMap::new();
    for entry in entries {
        let entry = entry
            .map_err(|err| CommandError::new("io", format!("failed to read bundled Mod: {err}")))?;
        let package_dir = entry.path();
        if !package_dir.is_dir() {
            continue;
        }
        let package_json_path = package_dir.join("package.json");
        if !package_json_path.is_file() {
            continue;
        }
        let raw = std::fs::read_to_string(&package_json_path).map_err(|err| {
            CommandError::new("io", format!("failed to read bundled package.json: {err}"))
        })?;
        let package: serde_json::Value = serde_json::from_str(&raw).map_err(|err| {
            CommandError::new(
                "invalid-mod",
                format!("invalid bundled package.json: {err}"),
            )
        })?;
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

fn sync_embedded_bundled_mods(
    mods_root: &Path,
    packages: &[EmbeddedModPackage<'_>],
) -> Result<(), CommandError> {
    std::fs::create_dir_all(mods_root).map_err(|err| {
        CommandError::new("io", format!("failed to create Mods directory: {err}"))
    })?;
    let mut bundled = BTreeMap::new();
    for (_package_dir, files) in packages {
        let Some(package_json) = files
            .iter()
            .find(|(rel, _)| *rel == "package.json")
            .map(|(_, bytes)| *bytes)
        else {
            continue;
        };
        let package: serde_json::Value = serde_json::from_slice(package_json).map_err(|err| {
            CommandError::new(
                "invalid-mod",
                format!("invalid bundled package.json: {err}"),
            )
        })?;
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

fn refresh_bundled_mods(bundled: Option<&Path>, mods_root: &Path) -> Result<(), CommandError> {
    match bundled {
        Some(bundled) => sync_bundled_mods(bundled, mods_root),
        None => sync_embedded_bundled_mods(mods_root, EMBEDDED_BUNDLED_MODS),
    }
}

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

fn compare_semver(left: &str, right: &str) -> Ordering {
    match (split_semver(left), split_semver(right)) {
        (Some((lmaj, lmin, lpat, lpre)), Some((rmaj, rmin, rpat, rpre))) => (lmaj, lmin, lpat)
            .cmp(&(rmaj, rmin, rpat))
            .then_with(|| compare_prerelease(lpre, rpre)),
        _ => left.cmp(right),
    }
}

fn collect_mods(mods_root: &Path) -> Result<Vec<ModEntry>, CommandError> {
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

fn read_mod_file_in(
    mods_root: &Path,
    mod_id: &str,
    version: &str,
    relative_path: &str,
) -> Result<String, CommandError> {
    let (id_path, version_path) = safe_mod_parts(mod_id, version)?;
    let rel_path = safe_relative_path(relative_path)?;
    let root = std::fs::canonicalize(mods_root)
        .map_err(|err| CommandError::new("io", format!("cannot open Mods directory: {err}")))?;
    let candidate = mods_root.join(&id_path).join(&version_path).join(&rel_path);
    let resolved = std::fs::canonicalize(&candidate)
        .map_err(|err| CommandError::new("io", format!("cannot read Mod file: {err}")))?;
    if !resolved.starts_with(&root) {
        return Err(CommandError::new(
            "invalid-path",
            format!("Mod file escapes mods directory: {relative_path}"),
        ));
    }
    std::fs::read_to_string(&resolved)
        .map_err(|err| CommandError::new("io", format!("failed to read Mod file: {err}")))
}

#[tauri::command]
pub async fn list_mods(app: tauri::AppHandle) -> Result<Vec<ModEntry>, CommandError> {
    let mods_root = app_mods_dir(&app)?;
    let bundled = bundled_mods_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&mods_root).map_err(|err| {
            CommandError::new("io", format!("failed to create Mods directory: {err}"))
        })?;
        refresh_bundled_mods(bundled.as_deref(), &mods_root)?;
        collect_mods(&mods_root)
    })
    .await
    .map_err(join_error)?
}

#[tauri::command]
pub async fn read_mod_file(
    app: tauri::AppHandle,
    mod_id: String,
    version: String,
    relative_path: String,
) -> Result<String, CommandError> {
    let mods_root = app_mods_dir(&app)?;
    let bundled = bundled_mods_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&mods_root).map_err(|err| {
            CommandError::new("io", format!("failed to create Mods directory: {err}"))
        })?;
        // Refresh bundled official Mods before reading so dev hot reload sees the
        // latest script as soon as the watcher notifies the page.
        refresh_bundled_mods(bundled.as_deref(), &mods_root)?;
        read_mod_file_in(&mods_root, &mod_id, &version, &relative_path)
    })
    .await
    .map_err(join_error)?
}

#[cfg(test)]
mod tests;
