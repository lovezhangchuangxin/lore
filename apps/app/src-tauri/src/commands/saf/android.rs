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
use journal::{Journal, center, rename};
use lore_core::{
    SaveResult,
    text::{decode_text, sha256_hex},
};
use lore_vault::{
    FileKind, RecoveryInfo, RecoveryLog, VaultRegistration, VaultTree, register_tree_uri,
    validate_entry_name, validate_rel,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::Response;

struct Saf {
    handle: PluginHandle<Wry>,
    kinds: Mutex<HashMap<(String, String), FileKind>>,
    saves: Mutex<()>,
    // Serializes structural changes with opens and draft writes. Saves may still overlap edits.
    paths: std::sync::RwLock<()>,
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("saf")
        .js_init_script("window.__LORE_SAF_RECOVERY__ = true;")
        .setup(|app, api| {
            app.manage(Saf {
                handle: api.register_android_plugin("app.lore.desktop", "SafPlugin")?,
                kinds: Mutex::default(),
                saves: Mutex::default(),
                paths: Default::default(),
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
        "seed"
            | "inspect"
            | "external"
            | "crud"
            | "revoke"
            | "short"
            | "pause"
            | "lowSpace"
            | "pauseRename"
            | "failQuery"
            | "bulk"
            | "inspectExport"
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
        let extension = if matches!(version, center::Version::Raw) {
            "bin"
        } else {
            "md"
        };
        let (stem, bytes) = center::export(&root, &id, version)?;
        Ok::<_, CommandError>(
            json!({"stem":stem, "extension":extension, "data":BASE64_STANDARD.encode(bytes)}),
        )
    })
    .await
    .map_err(commands::join_error)??;
    app.state::<Saf>()
        .handle
        .run_mobile_plugin_async("exportCopy", args)
        .await
        .map_err(plugin_error)
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Backup {
    tree: String,
    name: String,
}

#[tauri::command]
pub async fn backup_local_archive(
    app: AppHandle,
    id: String,
) -> Result<Option<Backup>, CommandError> {
    let root = data(&app)?;
    let args = tauri::async_runtime::spawn_blocking(move || {
        let bytes = center::backup(&root, &id)?;
        let stem = format!("恢复-完整归档-{}", &sha256_hex(&bytes)[..12]);
        Ok::<_, CommandError>(
            json!({"stem":stem, "extension":"json", "data":BASE64_STANDARD.encode(bytes)}),
        )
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
pub async fn remove_local_archive(
    app: AppHandle,
    id: String,
    backup: Backup,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        center::remove_archive(&data(&app)?, &id, || {
            let encoded: String = access(
                &app,
                json!({"op":"verifyBackup", "tree":backup.tree, "rel":backup.name}),
            )?;
            BASE64_STANDARD
                .decode(encoded)
                .map_err(|e| CommandError::internal(e.to_string()))
        })
    })
    .await
    .map_err(commands::join_error)?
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

#[derive(serde::Deserialize)]
struct Listing {
    entries: Vec<tree::Listing>,
    actions: HashMap<String, Vec<String>>,
}

#[derive(serde::Serialize)]
pub struct Library {
    #[serde(flatten)]
    tree: VaultTree,
    #[serde(rename = "safActions")]
    actions: HashMap<String, Vec<String>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    tree: Library,
    #[serde(skip_serializing_if = "Option::is_none")]
    rel_path: Option<String>,
}

fn scan(app: &AppHandle, uri: &str) -> Result<Library, CommandError> {
    let listing: Listing = access(app, json!({"tree":uri,"op":"scan"}))?;
    Ok(Library {
        tree: tree::scan(listing.entries)?,
        actions: listing.actions,
    })
}

#[derive(serde::Deserialize)]
struct Observed {
    old: Option<rename::Snapshot>,
    new: Option<rename::Snapshot>,
}

fn reconcile(app: &AppHandle, plan: rename::Plan, uri: &str) -> Result<bool, CommandError> {
    let observed: Observed = access(
        app,
        json!({"tree":uri,"op":"observe","rel":plan.from,"name":plan.to.rsplit('/').next()}),
    )
    .map_err(|_| rename::uncertain())?;
    let from = plan.from.clone();
    let moved = plan
        .reconcile(&data(app)?, observed.old.as_ref(), observed.new.as_ref())
        .map_err(|_| rename::uncertain())?;
    if moved {
        forget_path(app, uri, &from);
    }
    Ok(moved)
}

fn forget_path(app: &AppHandle, uri: &str, rel: &str) {
    let prefix = format!("{rel}/");
    app.state::<Saf>()
        .kinds
        .lock()
        .unwrap()
        .retain(|(tree, path), _| tree != uri || (path != rel && !path.starts_with(&prefix)));
}

#[tauri::command]
pub async fn scan_vault(app: AppHandle, vault_path: String) -> Result<Library, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        if let Some(plan) = rename::load(&data(&app)?, &vault_path)? {
            let _paths = state.paths.write().unwrap();
            reconcile(&app, plan, &vault_path)?;
        }
        scan(&app, &vault_path)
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
        let state = app.state::<Saf>();
        let _paths = state.paths.read().unwrap();
        rename::guard(&data(&app)?, &vault_path, &rel_path)?;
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
    rename::guard(&data(app)?, uri, rel)?;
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
        // Cheap lower bound. A positive result never replaces actual checkpoint I/O.
        access::<bool>(
            &app,
            json!({"tree":vault_path,"rel":rel_path,"op":"space","minimum":content.len()+4096}),
        )?;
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
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _paths = state.paths.read().unwrap();
        journal(&app, &vault_path, &rel_path)?.read()
    })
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
        let state = app.state::<Saf>();
        let _paths = state.paths.write().unwrap();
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
        let _paths = state.paths.write().unwrap();
        journal(&app, &vault_path, &rel_path)?.clear()
    })
    .await
    .map_err(commands::join_error)?
}

fn sibling(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    }
}

// Structural calls never retry a provider mutation, even if its callback was lost.
async fn change(
    app: AppHandle,
    uri: String,
    op: &'static str,
    rel: String,
    name: String,
) -> Result<Changed, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let _paths = state.paths.write().unwrap();
        let root = data(&app)?;
        if rename::load(&root, &uri)?.is_some() {
            return Err(rename::uncertain());
        }
        if !rel.is_empty() || matches!(op, "delete" | "rename") {
            validate_rel(&rel)?;
        }
        let target = if op == "rename" {
            let snapshot: rename::Snapshot =
                access(&app, json!({"tree":uri,"op":"snapshot","rel":rel}))?;
            let name = if snapshot.get("").is_some_and(|t| t == "dir") {
                validate_entry_name(&name)?
            } else {
                let stem = lore_core::md_stem(&name).unwrap_or(name);
                format!("{}.md", validate_entry_name(&stem)?)
            };
            let target = sibling(rel.rsplit_once('/').map_or("", |(dir, _)| dir), &name);
            let check: Observed = access(
                &app,
                json!({"tree":uri,"op":"observe","rel":rel,"name":name}),
            )?;
            if check.new.is_some() {
                return Err(CommandError::new("already-exists", "同名条目已存在"));
            }
            if check.old.as_ref() != Some(&snapshot) {
                return Err(CommandError::new("conflict", "改名前内容已变化"));
            }
            let plan = rename::Plan::prepare(&root, &uri, &rel, &target, snapshot.clone())?;
            let result = access::<bool>(
                &app,
                json!({"tree":uri,"op":op,"rel":rel,"name":name,"snapshot":snapshot}),
            );
            if !reconcile(&app, plan, &uri)? {
                result?;
                return Err(CommandError::new("io", "提供方未完成改名，原位置仍在"));
            }
            Some(target)
        } else {
            let target = sibling(&rel, &name);
            if op == "delete" || op == "document" {
                let file = if op == "delete" { &rel } else { &target };
                Journal::new(&root, &uri, file, FileKind::Document)?.ensure_no_draft()?;
            }
            access::<bool>(&app, json!({"tree":uri,"op":op,"rel":rel,"name":name}))?;
            (op != "delete").then_some(target)
        };
        if op == "delete" {
            forget_path(&app, &uri, &rel);
        }
        let tree = scan(&app, &uri).map_err(|_| {
            CommandError::new(
                "operation-uncertain",
                "文件操作已执行，书库刷新失败。请重新扫描，勿重复操作。",
            )
        })?;
        Ok(Changed {
            tree,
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
) -> Result<Changed, CommandError> {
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
) -> Result<Changed, CommandError> {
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
) -> Result<Changed, CommandError> {
    change(app, vault_path, "rename", rel_path, new_name).await
}

#[tauri::command]
pub async fn delete_entry(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<Changed, CommandError> {
    change(app, vault_path, "delete", rel_path, String::new()).await
}
