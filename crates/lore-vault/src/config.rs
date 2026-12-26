use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use lore_core::write_text_atomic;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::VaultError;
use crate::paths::canonical_root;

pub const CONFIG_FILE: &str = "config.json";
pub const CONFIG_VERSION: u32 = 1;
const PLACEHOLDER_DEVICE_NAME: &str = "未知设备";

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);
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
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultEntry {
    pub id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppConfig {
    pub version: u32,
    pub device_id: String,
    pub device_name: String,
    pub vaults: Vec<VaultEntry>,
    /// Set in memory when a newer app version wrote the file; never persisted.
    #[serde(skip)]
    pub read_only: bool,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let counter = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{nanos:x}-{counter:x}")
}

fn usable_device_name(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed == PLACEHOLDER_DEVICE_NAME
        || trimmed.chars().count() > 80
        || trimmed.chars().any(char::is_control)
    {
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

#[cfg(all(not(unix), not(windows)))]
fn os_device_name() -> Option<String> {
    None
}

fn default_device_name() -> String {
    env_device_name()
        .or_else(os_device_name)
        .unwrap_or_else(|| PLACEHOLDER_DEVICE_NAME.to_string())
}

impl AppConfig {
    pub(crate) fn new() -> Self {
        Self {
            version: CONFIG_VERSION,
            device_id: new_id("device"),
            device_name: default_device_name(),
            vaults: Vec::new(),
            read_only: false,
        }
    }
}

pub fn config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(CONFIG_FILE)
}

fn backup_corrupt_config(app_data_dir: &Path, path: &Path) {
    // Keep the first backup intact; further corrupt files get suffixes.
    for index in 0..10 {
        let backup = if index == 0 {
            app_data_dir.join("config.json.bak")
        } else {
            app_data_dir.join(format!("config.json.bak.{index}"))
        };
        if !backup.exists() && fs::copy(path, &backup).is_ok() {
            return;
        }
    }
}

fn value_version(value: &serde_json::Value) -> Option<u32> {
    value.as_u64().and_then(|n| u32::try_from(n).ok())
}

/// Salvage a recognizable config object (fields may be missing, an old
/// version, or a future version) instead of discarding its vault registry and
/// device identity. Returns `None` only when nothing recognizable is present.
fn salvage_config(value: &serde_json::Value) -> Option<AppConfig> {
    let object = value.as_object()?;
    if !["version", "deviceId", "deviceName", "vaults"]
        .iter()
        .any(|key| object.contains_key(*key))
    {
        return None;
    }
    let original_version = object
        .get("version")
        .and_then(value_version)
        .unwrap_or(CONFIG_VERSION);
    let device_id = object
        .get("deviceId")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| new_id("device"));
    let device_name = object
        .get("deviceName")
        .and_then(|value| value.as_str())
        .and_then(usable_device_name)
        .unwrap_or_else(default_device_name);
    let mut vaults = Vec::new();
    if let Some(entries) = object.get("vaults").and_then(|value| value.as_array()) {
        for entry in entries {
            let Some(entry) = entry.as_object() else {
                continue;
            };
            let Some(id) = entry
                .get("id")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
            else {
                continue;
            };
            let Some(path) = entry
                .get("path")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
            else {
                continue;
            };
            vaults.push(VaultEntry {
                id: id.to_string(),
                path: path.to_string(),
            });
        }
    }
    Some(AppConfig {
        version: CONFIG_VERSION,
        device_id,
        device_name,
        vaults,
        read_only: original_version > CONFIG_VERSION,
    })
}

fn load_or_create_config_locked(app_data_dir: &Path) -> Result<AppConfig, VaultError> {
    let path = config_path(app_data_dir);
    match fs::read_to_string(&path) {
        Ok(raw) => {
            if let Ok(config) = serde_json::from_str::<AppConfig>(&raw)
                && config.version == CONFIG_VERSION
                && !config.device_id.is_empty()
                && usable_device_name(&config.device_name).is_some()
            {
                return Ok(config);
            }
            let parsed = serde_json::from_str::<serde_json::Value>(&raw).ok();
            let needs_backup = parsed
                .as_ref()
                .is_some_and(|value| value.get("vaults").is_some_and(|vaults| !vaults.is_array()));
            match parsed.as_ref().and_then(salvage_config) {
                Some(config) => {
                    if config.read_only {
                        // A newer app version owns this file: use its identity and
                        // registry in memory but never overwrite it.
                        return Ok(config);
                    }
                    if needs_backup {
                        backup_corrupt_config(app_data_dir, &path);
                    }
                    save_config(app_data_dir, &config)?;
                    Ok(config)
                }
                None => {
                    backup_corrupt_config(app_data_dir, &path);
                    let config = AppConfig::new();
                    save_config(app_data_dir, &config)?;
                    Ok(config)
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let config = AppConfig::new();
            save_config(app_data_dir, &config)?;
            Ok(config)
        }
        Err(err) => Err(VaultError::Io(err)),
    }
}

pub(crate) fn load_or_create_config(app_data_dir: &Path) -> Result<AppConfig, VaultError> {
    let _guard = config_lock();
    load_or_create_config_locked(app_data_dir)
}

pub(crate) fn save_config(app_data_dir: &Path, config: &AppConfig) -> Result<(), VaultError> {
    fs::create_dir_all(app_data_dir)?;
    let json = serde_json::to_string_pretty(config)
        .map_err(|err| VaultError::Io(std::io::Error::other(err)))?;
    write_text_atomic(&config_path(app_data_dir), &format!("{json}\n"), None)?;
    Ok(())
}

pub fn register_vault(
    app_data_dir: &Path,
    vault_root: &Path,
) -> Result<VaultRegistration, VaultError> {
    let root = canonical_root(vault_root)?;
    register_vault_key(app_data_dir, root.to_string_lossy().into_owned())
}

/// A tree URI is an opaque identity. Never canonicalize or decode its document ID.
pub fn register_tree_uri(app_data_dir: &Path, uri: &str) -> Result<VaultRegistration, VaultError> {
    if !uri.starts_with("content://") || !uri.contains("/tree/") {
        return Err(VaultError::InvalidPath(uri.into()));
    }
    register_vault_key(app_data_dir, uri.to_owned())
}

fn register_vault_key(
    app_data_dir: &Path,
    path_key: String,
) -> Result<VaultRegistration, VaultError> {
    let _guard = config_lock();
    let mut config = load_or_create_config_locked(app_data_dir)?;
    let entry = match config.vaults.iter().find(|entry| entry.path == path_key) {
        Some(entry) => entry.clone(),
        None if config.read_only => {
            return Err(VaultError::UnsupportedFormat(
                "配置文件由更高版本创建，未注册新书库也不覆盖原文件".to_string(),
            ));
        }
        None => {
            let entry = VaultEntry {
                id: new_id("vault"),
                path: path_key,
            };
            config.vaults.push(entry.clone());
            save_config(app_data_dir, &config)?;
            entry
        }
    };
    Ok(VaultRegistration {
        vault_id: entry.id,
        device_id: config.device_id,
        device_name: config.device_name,
    })
}

pub(crate) fn device_identity(app_data_dir: &Path) -> Result<(String, String), VaultError> {
    let _guard = config_lock();
    let config = load_or_create_config_locked(app_data_dir)?;
    Ok((config.device_id, config.device_name))
}

pub(crate) fn timestamp_ms() -> i64 {
    now_ms()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lore-config-test-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn registers_stable_vault_ids_and_device_identity() {
        let data = temp_dir("data");
        let vault_a = temp_dir("vault-a");
        let vault_b = temp_dir("vault-b");

        let first = register_vault(&data, &vault_a).unwrap();
        let again = register_vault(&data, &vault_a).unwrap();
        let second = register_vault(&data, &vault_b).unwrap();
        assert_eq!(first.vault_id, again.vault_id);
        assert_ne!(first.vault_id, second.vault_id);
        assert_eq!(first.device_id, second.device_id);
        assert_eq!(first.device_name, second.device_name);
        assert!(!first.device_id.is_empty());
        assert!(!first.device_name.is_empty());

        // The registration survives a fresh load of config.json.
        let reopened = register_vault(&data, &vault_a).unwrap();
        assert_eq!(reopened.vault_id, first.vault_id);
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
        assert_eq!(saved["version"], 1);
        assert_eq!(saved["vaults"].as_array().unwrap().len(), 2);

        // A malformed config is backed up instead of crashing vault opening.
        fs::write(config_path(&data), "{not json").unwrap();
        let recovered = register_vault(&data, &vault_a).unwrap();
        assert!(!recovered.vault_id.is_empty());
        assert!(data.join("config.json.bak").is_file());

        std::thread::sleep(Duration::from_millis(1));
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault_a).unwrap();
        fs::remove_dir_all(vault_b).unwrap();
    }

    #[test]
    fn migrates_older_config_and_preserves_vault_registry_and_identity() {
        let data = temp_dir("migrate");
        let vault = temp_dir("migrate-vault");
        let canonical = canonical_root(&vault)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        fs::write(
            config_path(&data),
            serde_json::json!({
                "deviceId": "legacy-device",
                "deviceName": "旧设备",
                "vaults": [{ "id": "legacy-vault", "path": canonical }],
            })
            .to_string(),
        )
        .unwrap();

        let registration = register_vault(&data, &vault).unwrap();
        assert_eq!(registration.vault_id, "legacy-vault");
        assert_eq!(registration.device_id, "legacy-device");
        assert_eq!(registration.device_name, "旧设备");
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
        assert_eq!(saved["version"], CONFIG_VERSION);
        assert_eq!(saved["vaults"][0]["id"], "legacy-vault");
        // A later new vault keeps the migrated device identity.
        let other = temp_dir("migrate-other");
        let other_reg = register_vault(&data, &other).unwrap();
        assert_eq!(other_reg.device_id, "legacy-device");
        assert_ne!(other_reg.vault_id, "legacy-vault");
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
        fs::remove_dir_all(other).unwrap();
    }

    #[test]
    fn does_not_overwrite_a_future_config_version() {
        let data = temp_dir("future");
        let vault_existing = temp_dir("future-existing");
        let vault_new = temp_dir("future-new");
        let canonical = canonical_root(&vault_existing)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let original = serde_json::json!({
            "version": CONFIG_VERSION + 1,
            "deviceId": "future-device",
            "deviceName": "新版本设备",
            "vaults": [{ "id": "future-vault", "path": canonical }],
            "unknownField": { "kept": true },
        })
        .to_string();
        fs::write(config_path(&data), &original).unwrap();

        let existing = register_vault(&data, &vault_existing).unwrap();
        assert_eq!(existing.vault_id, "future-vault");
        assert_eq!(existing.device_id, "future-device");
        // New registrations are refused instead of downgrading the file.
        assert!(register_vault(&data, &vault_new).is_err());
        assert_eq!(fs::read_to_string(config_path(&data)).unwrap(), original);
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault_existing).unwrap();
        fs::remove_dir_all(vault_new).unwrap();
    }

    #[test]
    fn replaces_legacy_placeholder_device_name_and_keeps_identity_and_vaults() {
        let data = temp_dir("placeholder-name");
        let vault = temp_dir("placeholder-vault");
        let canonical = canonical_root(&vault)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        fs::write(
            config_path(&data),
            serde_json::json!({
                "version": CONFIG_VERSION,
                "deviceId": "legacy-device",
                "deviceName": PLACEHOLDER_DEVICE_NAME,
                "vaults": [{ "id": "legacy-vault", "path": canonical }],
            })
            .to_string(),
        )
        .unwrap();
        let loaded = load_or_create_config(&data).unwrap();
        assert_eq!(loaded.device_id, "legacy-device");
        assert_eq!(loaded.device_name, default_device_name());
        assert_ne!(loaded.device_name, PLACEHOLDER_DEVICE_NAME);
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
        assert_eq!(saved["deviceId"], "legacy-device");
        assert_eq!(saved["deviceName"], loaded.device_name);
        assert_eq!(saved["vaults"][0]["id"], "legacy-vault");
        fs::remove_dir_all(data).unwrap();
        fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn preserves_each_corrupt_config_backup_without_overwriting_the_first() {
        let data = temp_dir("corrupt-backup");
        let path = config_path(&data);
        fs::write(&path, "{broken one").unwrap();
        let first = load_or_create_config(&data).unwrap();
        assert!(!first.device_id.is_empty());
        assert_eq!(
            fs::read_to_string(data.join("config.json.bak")).unwrap(),
            "{broken one"
        );

        fs::write(&path, "{broken two").unwrap();
        let second = load_or_create_config(&data).unwrap();
        assert!(!second.device_id.is_empty());
        assert_eq!(
            fs::read_to_string(data.join("config.json.bak")).unwrap(),
            "{broken one"
        );
        assert_eq!(
            fs::read_to_string(data.join("config.json.bak.1")).unwrap(),
            "{broken two"
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn resolves_a_readable_device_name() {
        let name = default_device_name();
        assert!(!name.trim().is_empty());
        assert_ne!(name, "未知设备");
        assert!(name.chars().count() <= 80);
    }

    #[test]
    fn serializes_concurrent_registrations_without_losing_entries() {
        let data = temp_dir("concurrent");
        let vaults: Vec<PathBuf> = (0..8)
            .map(|index| temp_dir(&format!("concurrent-vault-{index}")))
            .collect();
        let handles: Vec<_> = vaults
            .iter()
            .cloned()
            .map(|vault| {
                let data = data.clone();
                std::thread::spawn(move || register_vault(&data, &vault).unwrap())
            })
            .collect();
        let results: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        let mut ids: Vec<_> = results
            .iter()
            .map(|result| result.vault_id.clone())
            .collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), vaults.len());

        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
        assert_eq!(saved["vaults"].as_array().unwrap().len(), vaults.len());
        for vault in vaults {
            let canonical = canonical_root(&vault)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            assert!(
                saved["vaults"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["path"] == canonical)
            );
            fs::remove_dir_all(vault).unwrap();
        }
        fs::remove_dir_all(data).unwrap();
    }
}
