//! File selection is asynchronous. Keep the frozen slot alive across the picker,
//! never a journal lock. A receipt is valid only for the backup that produced it.
use super::*;
use journal::{
    portable::Slot,
    record::{LIMIT, RAW_LIMIT, Record, SEGMENT},
};
use std::sync::Arc;

#[derive(serde::Deserialize)]
struct Received {
    length: usize,
    hash: String,
}
impl Received {
    fn check(self, slot: &Slot) -> Result<(), CommandError> {
        if slot.fingerprint()? != (self.length, self.hash) {
            return Err(CommandError::new("io", "传输字节不完整"));
        }
        Ok(())
    }
}
#[tauri::command]
pub async fn pick_local_archive(app: AppHandle) -> Result<Option<center::Entry>, CommandError> {
    let slot = Slot::new(&data(&app)?, LIMIT)?;
    let received: Option<Received> = app
        .state::<Saf>()
        .handle
        .run_mobile_plugin_async("pickArchive", json!({"limit":LIMIT,"token":slot.token}))
        .await
        .map_err(plugin_error)?;
    let Some(received) = received else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        received.check(&slot)?;
        app.state::<Saf>()
            .preview
            .lock()
            .unwrap()
            .pick(slot)
            .map(Some)
            .map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}
#[tauri::command]
pub async fn keep_local_archive(app: AppHandle, id: String) -> Result<bool, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        state
            .preview
            .lock()
            .unwrap()
            .store(&data(&app)?, &id, |minimum| {
                access::<bool>(&app, json!({"op":"importSpace","minimum":minimum}))?;
                Ok(())
            })
            .map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}
#[tauri::command]
pub async fn release_local_preview(app: AppHandle, id: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Saf>().preview.lock().unwrap().release(&id)
    })
    .await
    .map_err(commands::join_error)
}
#[tauri::command]
pub async fn list_local_recovery(
    app: AppHandle,
    offset: Option<usize>,
    query: Option<String>,
) -> Result<center::Inventory, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        center::list(
            &data(&app)?,
            offset.unwrap_or_default(),
            query.as_deref().unwrap_or_default(),
        )
        .map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}
fn selected(app: &AppHandle, id: &str) -> Result<(Record, Option<Arc<Slot>>), CommandError> {
    if id.starts_with("preview/") {
        let (r, slot) = app.state::<Saf>().preview.lock().unwrap().get(id)?;
        Ok((r, Some(slot)))
    } else {
        Ok((center::selected(&data(app)?, id)?, None))
    }
}
#[tauri::command]
pub async fn inspect_local_recovery(
    app: AppHandle,
    id: String,
    version: center::Version,
) -> Result<center::CopyInfo, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (r, _slot) = selected(&app, &id)?;
        center::inspect(&r, version).map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}
fn export_args(slot: &Slot, label: &str, extension: &str) -> Result<Value, CommandError> {
    let (length, hash) = slot.fingerprint()?;
    let stem = format!("恢复-{label}-{}", &hash[..12]);
    Ok(json!({"stem":stem,"extension":extension,"token":slot.token,"length":length,"hash":hash}))
}
#[tauri::command]
pub async fn export_local_recovery(
    app: AppHandle,
    id: String,
    version: center::Version,
) -> Result<Option<String>, CommandError> {
    let root = data(&app)?;
    let handle = app.clone();
    let (_slot, args) = tauri::async_runtime::spawn_blocking(move || {
        use center::Version::*;
        let (label, ext) = match version {
            Raw => ("异常记录", "bin"),
            Draft => ("草稿", "md"),
            Before => ("原稿", "md"),
            Prior => ("早期草稿", "md"),
        };
        let slot = Slot::new(&root, if version == Raw { RAW_LIMIT } else { SEGMENT })?;
        let out = slot.writer()?;
        if version == Raw {
            center::export_raw(&root, &id, out)?;
        } else {
            let (r, _preview) = selected(&handle, &id)?;
            r.copy(version, out)?;
        }
        let args = export_args(&slot, label, ext)?;
        Ok::<_, CommandError>((slot, args))
    })
    .await
    .map_err(commands::join_error)??;
    app.state::<Saf>()
        .handle
        .run_mobile_plugin_async("exportCopy", args)
        .await
        .map_err(plugin_error)
}
#[derive(serde::Serialize, serde::Deserialize, Clone, PartialEq)]
pub struct Backup {
    tree: String,
    name: String,
    identity: String,
}
#[tauri::command]
pub async fn backup_local_archive(
    app: AppHandle,
    id: String,
) -> Result<Option<Backup>, CommandError> {
    let root = data(&app)?;
    app.state::<Saf>().backup.lock().unwrap().take();
    let source = id.clone();
    let (_slot, args) = tauri::async_runtime::spawn_blocking(move || {
        let slot = Slot::new(&root, LIMIT)?;
        center::backup(&root, &source, &slot)?;
        let args = export_args(&slot, "完整归档", "lore")?;
        Ok::<_, CommandError>((slot, args))
    })
    .await
    .map_err(commands::join_error)??;
    let state = app.state::<Saf>();
    let backup: Option<Backup> = state
        .handle
        .run_mobile_plugin_async("exportCopy", args)
        .await
        .map_err(plugin_error)?;
    *state.backup.lock().unwrap() = backup.clone().map(|b| (id, b));
    Ok(backup)
}
#[tauri::command]
pub async fn remove_local_archive(
    app: AppHandle,
    id: String,
    backup: Backup,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        {
            let mut receipt = state.backup.lock().unwrap();
            if !receipt
                .as_ref()
                .is_some_and(|(key, b)| key == &id && b == &backup)
            {
                return Err(CommandError::new("stale", "备份选择已失效，请重新备份。"));
            }
            receipt.take();
        }
        let root = data(&app)?;
        let slot = Slot::new(&root, LIMIT)?;
        let args = json!({
            "op":"verifyBackup", "tree":backup.tree, "rel":backup.name,
            "identity":backup.identity, "token":slot.token, "limit":LIMIT
        });
        let received: Received = access(&app, args)?;
        received.check(&slot)?;
        center::remove_archive(&root, &id, &slot.path).map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}
