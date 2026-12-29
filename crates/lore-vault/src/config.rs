use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use lore_core::{SaveResult, mtime_ms, text::sha256_hex, write_text_atomic, write_text_new};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::VaultError;
use crate::paths::{canonical_root, is_real_dir, overlaps};

pub const CONFIG_FILE: &str = "config.json";
pub const CONFIG_VERSION: u32 = 1;
const PLACEHOLDER_DEVICE_NAME: &str = "未知设备";

static CONFIG_LOCK: Mutex<()> = Mutex::new(());

fn config_lock() -> MutexGuard<'static, ()> {
    CONFIG_LOCK.lock().unwrap_or_else(|err| err.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VaultRegistration {
    pub vault_id: String,
    pub device_id: String,
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VaultEntry {
    pub id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppConfig {
    pub version: u32,
    pub device_id: String,
    pub device_name: String,
    pub vaults: Vec<VaultEntry>,
}

pub(crate) fn timestamp_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn forbidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}')
}

fn valid_label(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 256 && !value.chars().any(forbidden)
}

fn usable_device_name(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if !valid_label(trimmed) || trimmed == PLACEHOLDER_DEVICE_NAME || trimmed.chars().count() > 80 {
        return None;
    }
    Some(trimmed.to_string())
}

fn env_device_name() -> Option<String> {
    for key in ["HOSTNAME", "COMPUTERNAME"] {
        if let Ok(value) = std::env::var(key)
            && let Some(name) = usable_device_name(&value)
        {
            return Some(name);
        }
    }
    None
}

#[cfg(all(unix, not(target_os = "android")))]
fn os_device_name() -> Option<String> {
    use std::os::raw::{c_char, c_int};

    unsafe extern "C" {
        fn gethostname(name: *mut c_char, len: usize) -> c_int;
    }
    let mut buf = [0u8; 256];
    let result = unsafe { gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if result != 0 {
        return None;
    }
    let len = buf.iter().position(|&byte| byte == 0).unwrap_or(buf.len());
    let name = std::str::from_utf8(&buf[..len]).ok()?;
    usable_device_name(name)
}

#[cfg(target_os = "android")]
fn os_device_name() -> Option<String> {
    use std::ffi::CStr;
    use std::os::raw::{c_char, c_int};

    unsafe extern "C" {
        fn __system_property_get(name: *const c_char, value: *mut c_char) -> c_int;
    }
    let mut buf = [0 as c_char; 128];
    let len = unsafe { __system_property_get(c"ro.product.model".as_ptr(), buf.as_mut_ptr()) };
    if len <= 0 {
        return None;
    }
    let name = unsafe { CStr::from_ptr(buf.as_ptr()) }.to_str().ok()?;
    usable_device_name(name)
}

#[cfg(not(unix))]
fn os_device_name() -> Option<String> {
    None
}

fn default_device_name() -> String {
    env_device_name()
        .or_else(os_device_name)
        .unwrap_or_else(|| PLACEHOLDER_DEVICE_NAME.to_string())
}

impl AppConfig {
    fn new() -> Self {
        Self {
            version: CONFIG_VERSION,
            device_id: format!("device-{}", uuid::Uuid::new_v4()),
            device_name: default_device_name(),
            vaults: Vec::new(),
        }
    }
}

fn config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(CONFIG_FILE)
}

fn invalid(path: &Path, reason: impl std::fmt::Display) -> VaultError {
    VaultError::UnsupportedFormat(format!(
        "无法确认设备和书库注册关系（{reason}）。请核对或从备份恢复配置后重新打开书库，未重建配置：{}",
        path.display()
    ))
}

/// Preserve the encoded document ID exactly, including percent-escape case.
pub fn valid_tree_uri(tree: &str) -> bool {
    let Some((authority, id)) = tree
        .strip_prefix("content://")
        .and_then(|s| s.split_once("/tree/"))
    else {
        return false;
    };
    tree.len() <= 4096
        && !tree.chars().any(forbidden)
        && !authority.is_empty()
        && authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !id.is_empty()
        && !id.contains(['/', '?', '#', '\\', ' '])
        && !matches!(id, "." | "..")
        && id.match_indices('%').all(|(i, _)| {
            id.as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|b| b.iter().all(u8::is_ascii_hexdigit))
        })
}

fn valid_key(value: &str) -> bool {
    let path = Path::new(value);
    valid_tree_uri(value)
        || (path.is_absolute()
        && !value.chars().any(char::is_control)
        && !path.components().any(|c| matches!(c, std::path::Component::ParentDir))
        // Path equality itself ignores trailing separators and dot components.
        && path.components().collect::<PathBuf>().as_os_str() == path.as_os_str())
}

fn decode(path: &Path, bytes: &[u8]) -> Result<AppConfig, VaultError> {
    // Deserialize directly so duplicate fields are rejected. Serde also accepts
    // positional arrays for structs, so require JSON objects at both levels.
    let config: AppConfig = serde_json::from_slice(bytes).map_err(|e| invalid(path, e))?;
    let raw: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| invalid(path, e))?;
    if !raw["vaults"]
        .as_array()
        .is_some_and(|entries| entries.iter().all(|e| e.is_object()))
    {
        return Err(invalid(path, "配置和注册项必须是对象"));
    }
    if config.version != CONFIG_VERSION {
        return Err(invalid(path, format!("不支持配置版本 {}", config.version)));
    }
    if !valid_label(&config.device_id)
        || config.device_id.trim() != config.device_id
        || !valid_label(&config.device_name)
        || config.device_name.chars().count() > 80
    {
        return Err(invalid(path, "设备标识或名称无效"));
    }
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for entry in &config.vaults {
        if crate::migration::validate_vault_id(&entry.id).is_err()
            || !valid_key(&entry.path)
            || !ids.insert(entry.id.to_ascii_lowercase())
            || !paths.insert(&entry.path)
        {
            return Err(invalid(path, "书库标识或路径无效、重复"));
        }
    }
    Ok(config)
}

fn load(path: &Path) -> Result<Option<(AppConfig, SaveResult)>, VaultError> {
    if !path.parent().is_some_and(is_real_dir) {
        return Err(invalid(path, "应用数据目录异常或为符号链接"));
    }
    match fs::symlink_metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(invalid(path, err)),
        Ok(meta) if !meta.is_file() => return Err(invalid(path, "配置不是普通文件")),
        Ok(_) => {}
    }
    let mtime_ms = mtime_ms(path).map_err(|e| invalid(path, e))?;
    let bytes = fs::read(path).map_err(|e| invalid(path, e))?;
    let config = decode(path, &bytes)?;
    Ok(Some((
        config,
        SaveResult {
            file_key: lore_core::text::file_key(&fs::symlink_metadata(path)?),
            mtime_ms,
            hash: sha256_hex(&bytes),
        },
    )))
}

fn publish(
    path: &Path,
    config: &AppConfig,
    previous: Option<&SaveResult>,
) -> Result<(), VaultError> {
    let mut json = serde_json::to_string_pretty(config).map_err(std::io::Error::other)?;
    json.push('\n');
    match previous {
        Some(version) => {
            if fs::symlink_metadata(path)?.permissions().readonly() {
                return Err(invalid(path, "配置为只读，无法注册新书库"));
            }
            write_text_atomic(path, &json, version)?
        }
        None => write_text_new(path, &json)?,
    };
    Ok(())
}

pub fn register_vault(
    app_data_dir: &Path,
    vault_root: &Path,
) -> Result<VaultRegistration, VaultError> {
    let root = canonical_root(vault_root)?;
    let key = root
        .to_str()
        .ok_or_else(|| VaultError::InvalidPath("书库路径不是 UTF-8".into()))?;
    register_vault_key(app_data_dir, key)
}

/// A tree URI is an opaque identity. Never canonicalize or decode its document ID.
pub fn register_tree_uri(app_data_dir: &Path, uri: &str) -> Result<VaultRegistration, VaultError> {
    if !valid_tree_uri(uri) {
        return Err(VaultError::InvalidPath(uri.into()));
    }
    register_vault_key(app_data_dir, uri)
}

/// Look up the existing binding without creating a registry or re-registering
/// a lost tree. Draft and save commands must compare the attachment ID as well.
pub fn registered_tree_uri(
    app_data_dir: &Path,
    uri: &str,
) -> Result<VaultRegistration, VaultError> {
    if !valid_tree_uri(uri) {
        return Err(VaultError::InvalidPath(uri.into()));
    }
    let _guard = config_lock();
    let path = config_path(app_data_dir);
    let (config, _) = load(&path)?.ok_or_else(|| invalid(&path, "配置缺失"))?;
    let entry = config
        .vaults
        .into_iter()
        .find(|entry| entry.path == uri)
        .ok_or_else(|| invalid(&path, "找不到已注册的目录授权，请核对书库。"))?;
    Ok(VaultRegistration {
        vault_id: entry.id,
        device_id: config.device_id,
        device_name: config.device_name,
    })
}

// Resolve known names through the filesystem so case and normalization follow
// the volume. Also retain numbered or otherwise suffixed backup copies.
fn check_first_registration(data: &Path, path: &Path) -> Result<(), VaultError> {
    for name in [
        "recovery",
        "rename",
        "rename-abandoned",
        "saf",
        "saf-rename",
    ] {
        match fs::symlink_metadata(data.join(name)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(invalid(path, e)),
            Ok(_) => return Err(invalid(path, format!("配置缺失，发现 {name}"))),
        }
    }
    for item in fs::read_dir(data)? {
        let name = item?.file_name();
        let name = name.to_string_lossy();
        if name.to_ascii_lowercase().starts_with("config.json.bak") {
            return Err(invalid(path, format!("配置缺失，发现 {name}")));
        }
    }
    Ok(())
}

// Compare components, not string prefixes. Keep the recorded spelling in the
// check even if the folder is offline, and resolve aliases again on every use.
fn overlaps_root(root: &str, entry: &VaultEntry) -> bool {
    Path::new(&entry.path).is_absolute()
        && (overlaps(root, &entry.path)
            || fs::canonicalize(&entry.path)
                .is_ok_and(|real| real.to_str().is_some_and(|name| overlaps(root, name))))
}

fn check_local_root(
    data: &Path,
    path: &Path,
    config: &AppConfig,
    key: &str,
) -> Result<(), VaultError> {
    let own = config.vaults.iter().find(|entry| entry.path == key);
    for entry in &config.vaults {
        if entry.path == key || !overlaps_root(key, entry) {
            continue;
        }
        // A registry from an older build can already contain overlapping roots.
        // Preserve the sole owner's ability to reconcile its outstanding plan.
        if let Some(own) = own
            && crate::journal::has_plan(data, Path::new(key), &own.id)?
            && !crate::journal::has_plan(data, Path::new(&entry.path), &entry.id)?
        {
            continue;
        }
        return Err(invalid(
            path,
            format!("书库与另一条路径记录重叠，请核对 {}", entry.path),
        ));
    }
    Ok(())
}

fn local_roots(config: &AppConfig) -> HashMap<&str, &Path> {
    config
        .vaults
        .iter()
        .filter(|v| Path::new(&v.path).is_absolute())
        .map(|v| (v.id.as_str(), Path::new(&v.path)))
        .collect()
}

// Unassigned drafts must not disappear from the operator's view. They can
// prevent a new registration but are not a write barrier for a known vault.
pub(crate) fn check_draft_roots(data: &Path) -> Result<(), VaultError> {
    let _guard = config_lock();
    let path = config_path(data);
    let (config, _) = load(&path)?.ok_or_else(|| invalid(&path, "配置缺失"))?;
    check_association_root(data, &path, &local_roots(&config), "recovery", None)
}

fn check_association_root(
    data: &Path,
    path: &Path,
    roots: &HashMap<&str, &Path>,
    name: &str,
    current: Option<&str>,
) -> Result<(), VaultError> {
    let root = data.join(name);
    match fs::symlink_metadata(&root) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(invalid(path, e)),
        Ok(meta) if !meta.is_dir() => return Err(invalid(path, "恢复目录异常")),
        Ok(_) => (),
    }
    for item in fs::read_dir(&root).map_err(|e| invalid(path, e))? {
        let item = item.map_err(|e| invalid(path, e))?;
        let kind = item.file_type().map_err(|e| invalid(path, e))?;
        let file_name = item.file_name();
        let id = file_name.to_str().unwrap_or("");
        let Some(owner) = roots.get(id).filter(|_| kind.is_dir()) else {
            return Err(invalid(
                path,
                format!(
                    "发现无法归属的恢复目录，请保留并核对 {}",
                    item.path().display()
                ),
            ));
        };
        // A restored registry can reassign a valid ID to a different path.
        // A foreign slot must match its registered root before we can exclude
        // it. The current slot is verified by guard / pending_rename itself.
        if name == "rename" && current != Some(id) {
            crate::journal::has_plan(data, owner, id).map_err(|e| invalid(path, e))?;
        }
    }
    Ok(())
}

fn register_vault_key(data: &Path, key: &str) -> Result<VaultRegistration, VaultError> {
    let _guard = config_lock();
    if !valid_key(key) {
        return Err(VaultError::InvalidPath(key.into()));
    }
    fs::create_dir_all(data)?;
    let path = config_path(data);
    let (mut config, previous) = match load(&path)? {
        Some((config, version)) => (config, Some(version)),
        None => {
            check_first_registration(data, &path)?;
            (AppConfig::new(), None)
        }
    };
    if Path::new(key).is_absolute() {
        check_local_root(data, &path, &config, key)?;
    }
    let vault_id = if let Some(entry) = config.vaults.iter().find(|entry| entry.path == key) {
        entry.id.clone()
    } else {
        if previous.is_some() && Path::new(key).is_absolute() {
            let roots = local_roots(&config);
            check_association_root(data, &path, &roots, "recovery", None)?;
            check_association_root(data, &path, &roots, "rename", None)?;
        }
        let id = format!("vault-{}", uuid::Uuid::new_v4());
        config.vaults.push(VaultEntry {
            id: id.clone(),
            path: key.into(),
        });
        publish(&path, &config, previous.as_ref())?;
        id
    };
    Ok(VaultRegistration {
        vault_id,
        device_id: config.device_id,
        device_name: config.device_name,
    })
}

/// If registration is unavailable, a checked save can only modify the
/// already opened object. A stale session may not bypass a valid registration.
pub(crate) fn registration_unavailable(data: &Path, root: &Path) -> bool {
    let _guard = config_lock();
    match load(&config_path(data)) {
        Ok(Some((config, _))) => root
            .to_str()
            .is_some_and(|key| !config.vaults.iter().any(|entry| overlaps_root(key, entry))),
        _ => true,
    }
}

/// Recovery and rename must never initialize a registry or trust a stale UI id.
pub(crate) fn registered_device(
    data: &Path,
    root: &Path,
    vault_id: &str,
) -> Result<(String, String), VaultError> {
    let _guard = config_lock();
    let path = config_path(data);
    let (config, _) = load(&path)?.ok_or_else(|| invalid(&path, "配置缺失"))?;
    if !config
        .vaults
        .iter()
        .any(|v| v.id == vault_id && Some(v.path.as_str()) == root.to_str())
    {
        return Err(invalid(&path, "书库注册信息已变化"));
    }
    check_local_root(
        data,
        &path,
        &config,
        root.to_str().expect("registered path"),
    )?;
    // A lost registration can hide an unfinished move of this very tree.
    // Check only journal slots here. Draft discovery belongs to the catalog.
    check_association_root(data, &path, &local_roots(&config), "rename", Some(vault_id))?;
    Ok((config.device_id, config.device_name))
}

#[cfg(test)]
mod tests;

/// Keep derived search data outside the manuscript and recovery namespaces.
/// Missing registration still permits a transient, in-memory search.
pub fn registered_search_path(
    data: &Path,
    root: &Path,
    id: &str,
) -> Result<std::path::PathBuf, VaultError> {
    crate::migration::validate_vault_id(id)?;
    let root = canonical_root(root)?;
    registered_device(data, &root, id)?;
    let dir = data.join("search");
    if std::fs::canonicalize(data)?.starts_with(&root) {
        return Err(VaultError::InvalidPath(dir.display().to_string()));
    }
    match std::fs::create_dir(&dir) {
        Ok(()) => (),
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists && crate::paths::is_real_dir(&dir) => {
        }
        Err(e) => return Err(e.into()),
    }
    if root.starts_with(std::fs::canonicalize(&dir)?) {
        return Err(VaultError::InvalidPath(dir.display().to_string()));
    }
    Ok(dir.join(format!("{id}.sqlite")))
}
