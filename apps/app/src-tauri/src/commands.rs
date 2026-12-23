use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

use lore_core::{
    CoreError, OpenChapterMeta, SaveResult, chapter_location, read_text_file, write_text_atomic,
};
use lore_vault::{VaultError, VaultTree, scan_vault as scan_vault_impl};
use serde::Serialize;
use tauri::Manager;
use tauri::ipc::Response;

include!(concat!(env!("OUT_DIR"), "/embedded_mods.rs"));

#[derive(Debug, Serialize)]
pub struct CommandError {
    code: String,
    message: String,
}

impl CommandError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message)
    }
}

impl From<CoreError> for CommandError {
    fn from(err: CoreError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

impl From<VaultError> for CommandError {
    fn from(err: VaultError) -> Self {
        Self::new(err.code(), err.to_string())
    }
}

fn join_error(err: tauri::Error) -> CommandError {
    CommandError::internal(format!("background task failed: {err}"))
}

fn validate_chapter_rel_path(rel_path: &str) -> Result<(), CommandError> {
    let invalid = || CommandError::new("not-a-chapter", format!("not a chapter path: {rel_path}"));
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(rel_path).components() {
        match component {
            std::path::Component::Normal(os) => parts.push(os.to_string_lossy().into_owned()),
            _ => return Err(invalid()),
        }
    }
    // `rel_path` is vault-relative: `<book>/正文/<章>.md` or
    // `<book>/正文/<卷>/<章>.md`.
    if parts.len() < 3 {
        return Err(invalid());
    }
    let book_relative: PathBuf = parts[1..].iter().collect();
    match chapter_location(&book_relative) {
        Some(_) => Ok(()),
        None => Err(invalid()),
    }
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_file())
        .unwrap_or(false)
}

fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_dir())
        .unwrap_or(false)
}

/// Resolve a chapter path inside the vault, rejecting path traversal, missing
/// book markers, and symlinked parents / chapter files.
fn resolve_chapter_path(vault_path: &str, rel_path: &str) -> Result<PathBuf, CommandError> {
    validate_chapter_rel_path(rel_path)?;
    let root = std::fs::canonicalize(vault_path)
        .map_err(|err| CommandError::new("io", format!("cannot open vault: {err}")))?;
    if !root.is_dir() {
        return Err(CommandError::new(
            "not-a-directory",
            format!("vault path is not a directory: {vault_path}"),
        ));
    }
    let book = rel_path
        .split('/')
        .next()
        .ok_or_else(|| CommandError::new("not-a-chapter", "missing book path"))?;
    let lore_dir = root.join(book).join(".lore");
    if !is_real_dir(&lore_dir) || !is_regular_file(&lore_dir.join("book.json")) {
        return Err(CommandError::new(
            "not-a-chapter",
            format!("not a book directory: {book}"),
        ));
    }
    let candidate = root.join(rel_path);
    let parent = candidate.parent().ok_or_else(|| {
        CommandError::new("not-a-chapter", format!("invalid chapter path: {rel_path}"))
    })?;
    let real_parent = std::fs::canonicalize(parent)
        .map_err(|err| CommandError::new("io", format!("cannot open chapter folder: {err}")))?;
    if !real_parent.starts_with(&root) {
        return Err(CommandError::new(
            "not-a-chapter",
            format!("path escapes vault: {rel_path}"),
        ));
    }
    let file_name = candidate.file_name().ok_or_else(|| {
        CommandError::new("not-a-chapter", format!("invalid chapter path: {rel_path}"))
    })?;
    let resolved = real_parent.join(file_name);
    match std::fs::symlink_metadata(&resolved) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(CommandError::new(
                "invalid-path",
                format!("symlinked chapters are not supported: {rel_path}"),
            ));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(CommandError::new(
                "io",
                format!("cannot inspect chapter file: {err}"),
            ));
        }
    }
    Ok(resolved)
}

fn open_frame(vault_path: &str, rel_path: &str) -> Result<Vec<u8>, CommandError> {
    let path = resolve_chapter_path(vault_path, rel_path)?;
    let file = read_text_file(&path)?;
    let meta = OpenChapterMeta {
        rel_path: rel_path.to_string(),
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtime_ms: file.mtime_ms,
        hash: file.hash,
    };
    let header = serde_json::to_vec(&meta)
        .map_err(|err| CommandError::internal(format!("failed to encode header: {err}")))?;
    let header_len = u32::try_from(header.len())
        .map_err(|_| CommandError::internal("chapter header is too large"))?;
    let mut frame = Vec::with_capacity(4 + header.len() + file.text.len());
    frame.extend_from_slice(&header_len.to_le_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(file.text.as_bytes());
    Ok(frame)
}

#[tauri::command]
pub async fn scan_vault(vault_path: String) -> Result<VaultTree, CommandError> {
    tauri::async_runtime::spawn_blocking(move || scan_vault_impl(Path::new(&vault_path)))
        .await
        .map_err(join_error)?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn open_chapter(vault_path: String, rel_path: String) -> Result<Response, CommandError> {
    let frame = tauri::async_runtime::spawn_blocking(move || open_frame(&vault_path, &rel_path))
        .await
        .map_err(join_error)??;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn save_chapter(
    vault_path: String,
    rel_path: String,
    content: String,
    expected_mtime_ms: i64,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_chapter_path(&vault_path, &rel_path)?;
        write_text_atomic(&path, &content, Some(expected_mtime_ms)).map_err(CommandError::from)
    })
    .await
    .map_err(join_error)?
}

/// Phase-0 fallback for Android, where `tauri-plugin-dialog` cannot pick folders.
///
/// Returns (and creates) an app-private `vault` directory. This is a temporary
/// development aid for real-device IME / performance verification; it will be
/// replaced by a proper SAF-backed vault picker (see `docs/architecture/mobile.md`).
#[tauri::command]
pub async fn dev_vault_dir(app: tauri::AppHandle) -> Result<String, CommandError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))?;
    let vault = base.join("vault");
    let display = vault.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || std::fs::create_dir_all(&vault))
        .await
        .map_err(join_error)?
        .map_err(|err| CommandError::new("io", format!("failed to create dev vault: {err}")))?;
    Ok(display)
}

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
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "lore-app-cmd-test-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn open_chapter_returns_binary_frame() {
        let vault = temp_dir("open");
        let chapter_dir = vault.join("示例书/正文");
        std::fs::create_dir_all(&chapter_dir).unwrap();
        std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
        std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
        let rel = "示例书/正文/第1章 初入.md";
        std::fs::write(vault.join(rel), "# 初入\n\n正文").unwrap();

        let frame = open_frame(vault.to_str().unwrap(), rel).unwrap();
        let header_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
        let meta: OpenChapterMeta = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
        assert_eq!(meta.rel_path, rel);
        assert_eq!(meta.encoding, "UTF-8");
        assert_eq!(meta.newline, lore_core::NewlineKind::Lf);
        assert_eq!(&frame[4 + header_len..], "# 初入\n\n正文".as_bytes());

        std::fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn rejects_paths_outside_chapter_rules() {
        assert!(validate_chapter_rel_path("示例书/正文/第1章.md").is_ok());
        assert!(validate_chapter_rel_path("示例书/设定/人物.md").is_err());
        assert!(validate_chapter_rel_path("示例书/正文/../逃逸.md").is_err());
        assert!(validate_chapter_rel_path("示例书/正文/卷/深层/第1章.md").is_err());
        assert!(validate_chapter_rel_path("/etc/passwd").is_err());
    }

    #[test]
    fn rejects_unmarked_books_and_symlinked_chapters() {
        let vault = temp_dir("boundary");
        let chapter_dir = vault.join("示例书/正文");
        std::fs::create_dir_all(&chapter_dir).unwrap();
        let rel = "示例书/正文/第1章 初入.md";
        std::fs::write(vault.join(rel), "# 初入").unwrap();
        assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_err());

        std::fs::create_dir_all(vault.join("示例书/.lore")).unwrap();
        std::fs::write(vault.join("示例书/.lore/book.json"), "{}").unwrap();
        assert!(resolve_chapter_path(vault.to_str().unwrap(), rel).is_ok());

        #[cfg(unix)]
        {
            let outside = temp_dir("outside");
            let target = outside.join("outside.md");
            std::fs::write(&target, "outside").unwrap();
            let link_rel = "示例书/正文/链接.md";
            std::os::unix::fs::symlink(&target, vault.join(link_rel)).unwrap();
            let err = resolve_chapter_path(vault.to_str().unwrap(), link_rel).unwrap_err();
            assert_eq!(err.code, "invalid-path");
            std::fs::remove_dir_all(outside).unwrap();
        }
        std::fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn syncs_bundled_mods_and_lists_them_from_app_data() {
        let bundled = temp_dir("bundled");
        let mods = temp_dir("mods");
        let package = bundled.join("word-count");
        std::fs::create_dir_all(package.join("dist")).unwrap();
        std::fs::write(
            package.join("package.json"),
            r#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
        )
        .unwrap();
        std::fs::write(package.join("dist/index.js"), "script v1").unwrap();

        sync_bundled_mods(&bundled, &mods).unwrap();
        let entries = collect_mods(&mods).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "@loreapp/mod-word-count");
        assert_eq!(entries[0].version, "0.1.0");
        assert!(entries[0].official);
        assert_eq!(
            read_mod_file_in(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
            "script v1"
        );

        // Re-sync overwrites changed bundled content and leaves installed Mods alone.
        std::fs::write(package.join("dist/index.js"), "script v2").unwrap();
        let installed = mods.join("community").join("1.0.0");
        std::fs::create_dir_all(&installed).unwrap();
        std::fs::write(
            installed.join("package.json"),
            r#"{"name":"community","version":"1.0.0"}"#,
        )
        .unwrap();
        sync_bundled_mods(&bundled, &mods).unwrap();
        let entries = collect_mods(&mods).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| (entry.id.as_str(), entry.official))
                .collect::<Vec<_>>(),
            vec![("@loreapp/mod-word-count", true), ("community", false)]
        );
        assert_eq!(
            read_mod_file_in(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
            "script v2"
        );

        std::fs::remove_dir_all(bundled).unwrap();
        std::fs::remove_dir_all(mods).unwrap();
    }

    #[test]
    fn syncs_embedded_bundled_mods_for_mobile_shells() {
        let mods = temp_dir("embedded");
        let packages: &[EmbeddedModPackage<'_>] = &[(
            "word-count",
            &[
                (
                    "package.json",
                    br#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
                ),
                ("dist/index.js", b"script embedded"),
            ],
        )];
        sync_embedded_bundled_mods(&mods, packages).unwrap();
        let entries = collect_mods(&mods).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(entries[0].official);
        assert_eq!(
            read_mod_file_in(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
            "script embedded"
        );
        // Re-syncing unchanged content is a no-op.
        sync_embedded_bundled_mods(&mods, packages).unwrap();
        std::fs::remove_dir_all(mods).unwrap();
    }

    #[test]
    fn rejects_mod_file_paths_outside_the_mods_directory() {
        let mods = temp_dir("mod-path");
        let mod_dir = mods.join("community").join("1.0.0");
        std::fs::create_dir_all(&mod_dir).unwrap();
        std::fs::write(mod_dir.join("index.js"), "ok").unwrap();
        assert!(read_mod_file_in(&mods, "community", "1.0.0", "index.js").is_ok());
        assert!(read_mod_file_in(&mods, "community", "1.0.0", "../1.0.0/index.js").is_err());
        assert!(read_mod_file_in(&mods, "community", "1.0.0", "/etc/passwd").is_err());
        assert!(read_mod_file_in(&mods, "../outside", "1.0.0", "index.js").is_err());

        #[cfg(unix)]
        {
            let outside = temp_dir("mod-outside");
            std::fs::write(outside.join("secret.js"), "outside").unwrap();
            std::os::unix::fs::symlink(&outside, mod_dir.join("linked")).unwrap();
            let err =
                read_mod_file_in(&mods, "community", "1.0.0", "linked/secret.js").unwrap_err();
            assert_eq!(err.code, "invalid-path");
            std::fs::remove_dir_all(outside).unwrap();
        }
        std::fs::remove_dir_all(mods).unwrap();
    }

    #[test]
    fn prunes_stale_official_versions_and_keeps_highest_semver() {
        let bundled = temp_dir("prune-bundled");
        let mods = temp_dir("prune-mods");
        let package = bundled.join("word-count");
        std::fs::create_dir_all(package.join("dist")).unwrap();
        std::fs::write(
            package.join("package.json"),
            r#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
        )
        .unwrap();
        std::fs::write(package.join("dist/index.js"), "v1").unwrap();
        sync_bundled_mods(&bundled, &mods).unwrap();
        assert!(
            !mods
                .join("@loreapp/mod-word-count/0.1.0/.official")
                .exists()
        );

        std::fs::write(
            package.join("package.json"),
            r#"{"name":"@loreapp/mod-word-count","version":"0.2.0"}"#,
        )
        .unwrap();
        sync_bundled_mods(&bundled, &mods).unwrap();
        let entries = collect_mods(&mods).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].version, "0.2.0");
        assert!(!mods.join("@loreapp/mod-word-count/0.1.0").exists());

        // Multiple installed versions under a third-party id: semver, not string order.
        for (version, body) in [("1.9.0", "old"), ("1.10.0", "new")] {
            let dir = mods.join("community").join(version);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("package.json"),
                format!(r#"{{"name":"community","version":"{version}"}}"#),
            )
            .unwrap();
            std::fs::write(dir.join("index.js"), body).unwrap();
        }
        let entries = collect_mods(&mods).unwrap();
        let community = entries
            .iter()
            .find(|entry| entry.id == "community")
            .unwrap();
        assert_eq!(community.version, "1.10.0");
        assert!(!community.official);
        assert_eq!(compare_semver("1.10.0", "1.9.0"), Ordering::Greater);
        assert_eq!(compare_semver("0.1.0", "0.1.0-beta.1"), Ordering::Greater);

        std::fs::remove_dir_all(bundled).unwrap();
        std::fs::remove_dir_all(mods).unwrap();
    }

    #[test]
    fn ignores_forged_official_markers_and_broken_entries() {
        let mods = temp_dir("spoof");
        let forged = mods.join("community").join("1.0.0");
        std::fs::create_dir_all(&forged).unwrap();
        std::fs::write(
            forged.join("package.json"),
            r#"{"name":"community","version":"1.0.0"}"#,
        )
        .unwrap();
        std::fs::write(forged.join(".official"), "1").unwrap();
        let broken = mods.join("broken").join("1.0.0");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(broken.join("package.json"), b"\xff\xfe").unwrap();

        let entries = collect_mods(&mods).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "community");
        assert!(!entries[0].official);
        std::fs::remove_dir_all(mods).unwrap();
    }
}
