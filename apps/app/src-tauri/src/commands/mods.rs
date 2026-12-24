use std::path::{Path, PathBuf};

use lore_mods::ModEntry;
use tauri::Manager;

use super::{CommandError, join_error};

include!(concat!(env!("OUT_DIR"), "/embedded_mods.rs"));

fn app_mods_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))?;
    Ok(base.join("mods"))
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

#[tauri::command]
pub async fn list_mods(app: tauri::AppHandle) -> Result<Vec<ModEntry>, CommandError> {
    let mods_root = app_mods_dir(&app)?;
    let bundled = bundled_mods_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        lore_mods::refresh_bundled_mods(bundled.as_deref(), &mods_root, EMBEDDED_BUNDLED_MODS)?;
        lore_mods::collect_mods(&mods_root)
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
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
        // Refresh bundled official Mods before reading so dev hot reload sees the
        // latest script as soon as the watcher notifies the page.
        lore_mods::refresh_bundled_mods(bundled.as_deref(), &mods_root, EMBEDDED_BUNDLED_MODS)?;
        lore_mods::read_mod_file(&mods_root, &mod_id, &version, &relative_path)
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}
