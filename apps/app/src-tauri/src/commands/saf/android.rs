//! Opt-in Android spike. Use the normal HostBridge command names and response types.
use crate::commands::{self, CommandError};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin, mobile::PluginInvokeError},
};

use super::{journal, tree};
use base64::prelude::*;
use journal::{Journal, center};
use lore_core::{
    SaveResult,
    text::{decode_text, sha256_hex},
};
use lore_vault::{
    CreateResult, FileKind, RecoveryInfo, RecoveryLog, RenameResult, TreeResult, VaultRegistration,
    VaultTree, register_tree_uri, validate_entry_name, validate_rel,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::Response;

struct Saf {
    handle: PluginHandle<Wry>,
    kinds: Mutex<HashMap<(String, String), FileKind>>,
    saves: Mutex<()>,
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("saf")
        .js_init_script("window.__LORE_SAF_RECOVERY__ = true;")
        .setup(|app, api| {
            app.manage(Saf {
                handle: api.register_android_plugin("app.lore.desktop", "SafPlugin")?,
                kinds: Mutex::default(),
                saves: Mutex::default(),
            });
            Ok(())
        })
        .build()
}

fn plugin_error(err: PluginInvokeError) -> CommandError {
    if let PluginInvokeError::InvokeRejected(response) = err {
        CommandError::new(
            response.code.as_deref().unwrap_or("io"),
            response.message.unwrap_or_default(),
        )
    } else {
        CommandError::new("io", err.to_string())
    }
}

fn access<T: DeserializeOwned>(app: &AppHandle, args: Value) -> Result<T, CommandError> {
    app.state::<Saf>()
        .handle
        .run_mobile_plugin("access", args)
        .map_err(plugin_error)
}

#[tauri::command]
pub async fn pick_mobile_vault(app: AppHandle) -> Result<Option<String>, CommandError> {
    app.state::<Saf>()
        .handle
        .run_mobile_plugin_async("pick", json!({}))
        .await
        .map_err(plugin_error)
}

#[tauri::command]
pub async fn saf_probe(
    app: AppHandle,
    vault_path: String,
    op: String,
    rel_path: Option<String>,
    text: Option<String>,
) -> Result<Value, CommandError> {
    if !matches!(
        op.as_str(),
        "seed" | "inspect" | "external" | "crud" | "revoke" | "short" | "pause"
    ) {
        return Err(CommandError::new("invalid-path", "未知验证操作"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        access(
            &app,
            json!({"tree":vault_path,"op":op,"rel":rel_path,"text":text}),
        )
    })
    .await
    .map_err(commands::join_error)?
}

fn data(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_data_dir()
        .map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
pub async fn list_local_recovery(app: AppHandle) -> Result<center::Inventory, CommandError> {
    tauri::async_runtime::spawn_blocking(move || center::list(&data(&app)?))
        .await
        .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn inspect_local_recovery(
    app: AppHandle,
    id: String,
) -> Result<Vec<center::CopyInfo>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || center::read(&data(&app)?, &id))
        .await
        .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn export_local_recovery(
    app: AppHandle,
    id: String,
    version: center::Version,
) -> Result<Option<String>, CommandError> {
    let root = data(&app)?;
    // Freeze the selected bytes before opening the picker. Do not hold the save lock across it.
    let args = tauri::async_runtime::spawn_blocking(move || {
        let (stem, bytes) = center::export(&root, &id, version)?;
        Ok::<_, CommandError>(json!({"stem":stem, "data":BASE64_STANDARD.encode(bytes)}))
    })
    .await
    .map_err(commands::join_error)??;
    app.state::<Saf>()
        .handle
        .run_mobile_plugin_async("exportCopy", args)
        .await
        .map_err(plugin_error)
}

#[tauri::command]
pub async fn register_vault(
    app: AppHandle,
    vault_path: String,
) -> Result<VaultRegistration, CommandError> {
    tauri::async_runtime::spawn_blocking(move || Ok(register_tree_uri(&data(&app)?, &vault_path)?))
        .await
        .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn scan_vault(app: AppHandle, vault_path: String) -> Result<VaultTree, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        tree::scan(access(&app, json!({"tree":vault_path,"op":"scan"}))?)
    })
    .await
    .map_err(commands::join_error)?
}

#[derive(serde::Deserialize)]
struct ReadResult {
    data: String,
    book: bool,
}
fn read(app: &AppHandle, uri: &str, rel: &str) -> Result<(Vec<u8>, FileKind), CommandError> {
    journal::validate(rel)?;
    let file: ReadResult = access(app, json!({"tree":uri,"op":"read","rel":rel}))?;
    let raw = BASE64_STANDARD
        .decode(file.data)
        .map_err(|e| CommandError::internal(e.to_string()))?;
    Ok((raw, tree::kind(rel, file.book)))
}

#[tauri::command]
pub async fn open_file(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<Response, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (raw, kind) = read(&app, &vault_path, &rel_path)?;
        // mtime may be missing, delayed or unchanged. Use a non-null sentinel for guarded saves.
        let mut file = decode_text(&raw, 0);
        file.hash = sha256_hex(&raw);
        app.state::<Saf>()
            .kinds
            .lock()
            .unwrap()
            .insert((vault_path, rel_path.clone()), kind);
        Ok(Response::new(commands::encode_frame(
            &rel_path, kind, file,
        )?))
    })
    .await
    .map_err(commands::join_error)?
}

fn journal(app: &AppHandle, uri: &str, rel: &str) -> Result<Journal, CommandError> {
    let kind = app
        .state::<Saf>()
        .kinds
        .lock()
        .unwrap()
        .get(&(uri.to_string(), rel.to_string()))
        .copied()
        .ok_or_else(|| CommandError::new("invalid-path", "请先打开文档"))?;
    Journal::new(&data(app)?, uri, rel, kind)
}

#[tauri::command]
pub async fn save_file(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
    content: String,
    expected_mtime_ms: Option<i64>,
    expected_hash: Option<String>,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let journal = journal(&app, &vault_path, &rel_path)?;
        let load = || {
            read(&app, &vault_path, &rel_path)
                .map(|(raw, _)| raw)
                .map_err(|err| match err.code.as_str() {
                    "not-found" => CommandError::new("conflict", "原文已不存在"),
                    _ => err,
                })
        };
        journal.save(
            &content,
            expected_mtime_ms,
            expected_hash.as_deref(),
            load,
            |hash, text| {
                let args = json!({
                    "tree": vault_path, "op": "replace", "rel": rel_path,
                    "expected": hash, "text": text
                });
                access::<bool>(&app, args)?;
                Ok(())
            },
        )
    })
    .await
    .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn read_recovery(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<Option<RecoveryInfo>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || journal(&app, &vault_path, &rel_path)?.read())
        .await
        .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn write_recovery(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
    content: String,
) -> Result<RecoveryLog, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        journal(&app, &vault_path, &rel_path)?.write(&content)
    })
    .await
    .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn clear_recovery(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<bool, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        journal(&app, &vault_path, &rel_path)?.clear()
    })
    .await
    .map_err(commands::join_error)?
}

// Ordinary entries only. A provider rename cannot atomically migrate a draft.
async fn change(
    app: AppHandle,
    uri: String,
    op: &'static str,
    rel: String,
    name: String,
) -> Result<CreateResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let base = if matches!(op, "rename" | "delete") {
            journal::validate(&rel)?;
            Journal::new(&data(&app)?, &uri, &rel, FileKind::Document)?.ensure_no_draft()?;
            rel.rsplit_once('/').map_or("", |(dir, _)| dir)
        } else {
            if !rel.is_empty() {
                validate_rel(&rel)?;
            }
            rel.as_str()
        };
        let target = if base.is_empty() {
            name.clone()
        } else {
            format!("{base}/{name}")
        };
        if matches!(op, "rename" | "document") {
            Journal::new(&data(&app)?, &uri, &target, FileKind::Document)?.ensure_no_draft()?;
        }
        access::<bool>(&app, json!({"tree":uri,"op":op,"rel":rel,"name":name}))?;
        let entries = access(&app, json!({"tree":uri,"op":"scan"}))?;
        Ok(CreateResult {
            tree: tree::scan(entries)?,
            rel_path: target,
        })
    })
    .await
    .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn create_directory(
    app: AppHandle,
    vault_path: String,
    parent_rel_path: Option<String>,
    name: String,
) -> Result<CreateResult, CommandError> {
    change(
        app,
        vault_path,
        "directory",
        parent_rel_path.unwrap_or_default(),
        validate_entry_name(&name)?,
    )
    .await
}

#[tauri::command]
pub async fn create_document(
    app: AppHandle,
    vault_path: String,
    parent_rel_path: Option<String>,
    title: String,
) -> Result<CreateResult, CommandError> {
    let name = format!("{}.md", validate_entry_name(&title)?);
    change(
        app,
        vault_path,
        "document",
        parent_rel_path.unwrap_or_default(),
        name,
    )
    .await
}

#[tauri::command]
pub async fn rename_entry(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
    new_name: String,
) -> Result<RenameResult, CommandError> {
    let stem = lore_core::md_stem(&new_name).unwrap_or(new_name);
    let name = format!("{}.md", validate_entry_name(&stem)?);
    let result = change(app, vault_path, "rename", rel_path, name).await?;
    Ok(RenameResult {
        rel_path: result.rel_path,
        tree: result.tree,
    })
}

#[tauri::command]
pub async fn delete_entry(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<TreeResult, CommandError> {
    let result = change(app, vault_path, "delete", rel_path, String::new()).await?;
    Ok(TreeResult { tree: result.tree })
}
