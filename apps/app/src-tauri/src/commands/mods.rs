use super::{CommandError, join_error};
use lore_mods::{ModCatalog, OfficialMods};
use tauri::Manager;

#[cfg(workspace_mods)]
fn official_mods() -> Result<OfficialMods, CommandError> {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../mods");
    Ok(OfficialMods::from_workspace(&root)?)
}

#[cfg(not(workspace_mods))]
fn official_mods() -> Result<OfficialMods, CommandError> {
    serde_json::from_slice(include_bytes!(concat!(
        env!("OUT_DIR"),
        "/official-mods.json"
    )))
    .map_err(|err| CommandError::internal(format!("无法读取内嵌官方 Mod：{err}")))
}

#[tauri::command]
pub async fn list_mods(app: tauri::AppHandle) -> Result<ModCatalog, CommandError> {
    let data = app.path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(lore_mods::collect_mods(data.as_deref(), &official_mods()?))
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
    official: bool,
) -> Result<String, CommandError> {
    let data = if official {
        None
    } else {
        app.path().app_data_dir().ok()
    };
    tauri::async_runtime::spawn_blocking(move || {
        Ok(lore_mods::read_mod_file(
            data.as_deref(),
            &official_mods()?,
            &mod_id,
            &version,
            &relative_path,
            official,
        )?)
    })
    .await
    .map_err(join_error)?
}
