//! Keep blocking SQLite and filesystem work off the WebView thread. At most
//! one connection is retained, even across book and vault switches.
use super::{CommandError, join_error};
#[cfg(not(saf_spike))]
use lore_index::{SearchBatch, SearchText};
use lore_index::{SearchIndex, SearchPage, SearchRequest};
use std::{path::Path, sync::Mutex};
use tauri::Manager;

struct Attached {
    root: String,
    id: String,
    index: SearchIndex,
}
#[derive(Default)]
pub struct SearchState(Mutex<Option<Attached>>);

fn failed(error: impl std::fmt::Display) -> CommandError {
    CommandError::new("search", format!("搜索缓存不可用：{error}"))
}

fn with_index<T>(
    app: tauri::AppHandle,
    root: String,
    id: String,
    run: impl FnOnce(&mut SearchIndex, &Path) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let state = app.state::<SearchState>();
    let mut current = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if current
        .as_ref()
        .is_none_or(|v| v.root != root || v.id != id)
    {
        #[cfg(not(saf_spike))]
        let path = super::data::app_data_dir(&app)
            .ok()
            .and_then(|data| lore_vault::registered_search_path(&data, Path::new(&root), &id).ok());
        // The independent SAF build only supplies already-authorized, transient text.
        #[cfg(saf_spike)]
        let path: Option<std::path::PathBuf> = None;
        let index = SearchIndex::open(path.as_deref()).map_err(failed)?;
        *current = Some(Attached { root, id, index });
    }
    let vault = current.as_mut().expect("installed search state");
    run(&mut vault.index, Path::new(&vault.root))
}

#[cfg(not(saf_spike))]
#[tauri::command]
pub async fn search_index(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    paths: Vec<String>,
    projected: Vec<SearchText>,
    retain: Option<Vec<String>>,
) -> Result<SearchBatch, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        with_index(app, vault_path, vault_id, |index, root| {
            index.update(root, paths, projected, retain).map_err(failed)
        })
    })
    .await
    .map_err(join_error)?
}

#[tauri::command]
pub async fn search_query(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    query: SearchRequest,
) -> Result<SearchPage, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        with_index(app, vault_path, vault_id, |index, _| {
            index.search(&query).map_err(failed)
        })
    })
    .await
    .map_err(join_error)?
}
