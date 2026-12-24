use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use lore_vault::{
    DEFAULT_DEBOUNCE, RecoveryInfo, RecoveryLog, VaultChangedEvent, VaultRegistration, VaultWatcher,
};
use tauri::{Emitter, Manager};

use super::{CommandError, join_error};

#[derive(Default)]
pub struct WatchState {
    watcher: Mutex<Option<VaultWatcher>>,
    generation: AtomicU64,
}

impl WatchState {
    fn begin_start(&self) -> u64 {
        // Serialize stop + generation reservation so a concurrent stop cannot
        // be overtaken by a start that had not claimed its generation yet.
        let mut guard = self
            .watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = None;
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn install_if_current(&self, generation: u64, watcher: VaultWatcher) {
        let mut guard = self
            .watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.generation.load(Ordering::SeqCst) == generation {
            *guard = Some(watcher);
        }
        // Otherwise a newer start / stop happened while this watcher was being
        // built; dropping it here closes its OS watch without installing it.
    }

    fn stop(&self) {
        let mut guard = self
            .watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = None;
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    pub(crate) fn note_self_write(&self, path: &Path, hash: &str) {
        let guard = self
            .watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(watcher) = guard.as_ref() {
            watcher.note_self_write(path, hash);
        }
    }
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_data_dir()
        .map_err(|err| CommandError::internal(format!("failed to resolve app data dir: {err}")))
}

#[tauri::command]
pub async fn register_vault(
    app: tauri::AppHandle,
    vault_path: String,
) -> Result<VaultRegistration, CommandError> {
    let data = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::register_vault(&data, Path::new(&vault_path))
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn read_recovery(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
) -> Result<Option<RecoveryInfo>, CommandError> {
    let data = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::read_recovery(&data, Path::new(&vault_path), &vault_id, &rel_path)
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn write_recovery(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
    content: String,
) -> Result<RecoveryLog, CommandError> {
    let data = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::write_recovery(
            &data,
            Path::new(&vault_path),
            &vault_id,
            &rel_path,
            &content,
        )
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn clear_recovery(
    app: tauri::AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
) -> Result<bool, CommandError> {
    let data = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::clear_recovery(&data, Path::new(&vault_path), &vault_id, &rel_path)
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn start_watching(app: tauri::AppHandle, vault_path: String) -> Result<(), CommandError> {
    // Drop any watcher for the previous vault and mark this start as current.
    // A concurrent start / stop bumps the generation; when this build finishes
    // it is dropped instead of replacing the newer state.
    let state = app.state::<WatchState>();
    let generation = state.begin_start();
    let root = PathBuf::from(&vault_path);
    let emit_app = app.clone();
    let emit_vault = vault_path;
    let watcher = tauri::async_runtime::spawn_blocking(move || {
        VaultWatcher::start(&root, DEFAULT_DEBOUNCE, move |changes| {
            let _ = emit_app.emit(
                "lore://vault-changed",
                VaultChangedEvent {
                    vault_path: emit_vault.clone(),
                    changes,
                },
            );
        })
    })
    .await
    .map_err(join_error)?
    .map_err(CommandError::from)?;
    app.state::<WatchState>()
        .install_if_current(generation, watcher);
    Ok(())
}

#[tauri::command]
pub async fn stop_watching(app: tauri::AppHandle) -> Result<(), CommandError> {
    app.state::<WatchState>().stop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lore-watch-state-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn watcher(root: &Path) -> VaultWatcher {
        VaultWatcher::start(root, Duration::from_millis(20), |_| {}).unwrap()
    }

    #[test]
    fn stop_during_start_prevents_a_stale_watcher_from_installing() {
        let dir = temp_dir("stop");
        let state = WatchState::default();
        let generation = state.begin_start();
        state.stop();
        state.install_if_current(generation, watcher(&dir));
        assert!(state.watcher.lock().unwrap().is_none());

        let current = state.begin_start();
        state.install_if_current(current, watcher(&dir));
        assert!(state.watcher.lock().unwrap().is_some());
        state.stop();
        assert!(state.watcher.lock().unwrap().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn overlapping_starts_keep_only_the_latest_generation() {
        let dir = temp_dir("overlap");
        let state = WatchState::default();
        let older = state.begin_start();
        let newer = state.begin_start();
        state.install_if_current(older, watcher(&dir));
        assert!(state.watcher.lock().unwrap().is_none());
        state.install_if_current(newer, watcher(&dir));
        assert!(state.watcher.lock().unwrap().is_some());
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
