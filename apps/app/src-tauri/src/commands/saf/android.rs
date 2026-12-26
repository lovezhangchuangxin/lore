//! Opt-in Android spike. Use the normal HostBridge command names and response types.
use crate::commands::{self, CommandError};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin, mobile::PluginInvokeError},
};

use super::{journal, tree};
mod operations;
mod recovery;
use journal::{Journal, center, portable, rename};
use journal::{portable::Slot, record::SEGMENT};
use lore_core::{
    SaveResult,
    text::{decode_text, sha256_hex},
};
use lore_vault::{FileKind, RecoveryInfo, VaultRegistration, VaultTree, register_tree_uri};
pub use operations::*;
pub use recovery::*;
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::Response;

struct Saf {
    handle: PluginHandle<Wry>,
    kinds: Mutex<HashMap<(String, String), FileKind>>,
    saves: Mutex<()>,
    backup: Mutex<Option<(String, Backup)>>,
    preview: Mutex<portable::Preview>,
    // Serializes structural changes with opens and draft writes. Saves may still overlap edits.
    paths: std::sync::RwLock<()>,
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("saf")
        .js_init_script("window.__LORE_SAF_RECOVERY__ = true;")
        .setup(|app, api| {
            if let Err(e) = Slot::cleanup(&app.path().app_data_dir()?) {
                log::warn!("无法清理传输缓存，保留目录供检查 {}", e.message);
            }
            app.manage(Saf {
                backup: Mutex::default(),
                handle: api.register_android_plugin("app.lore.desktop", "SafPlugin")?,
                kinds: Mutex::default(),
                saves: Mutex::default(),
                preview: Mutex::default(),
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
            | "revoke"
            | "short"
            | "pause"
            | "lowSpace"
            | "pauseRename"
            | "pauseCreate"
            | "failQuery"
            | "bulk"
            | "stress"
            | "partialQuery"
            | "timeoutQuery"
            | "inspectExport"
            | "digest"
            | "lateQuery"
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
    #[serde(rename = "safPending")]
    pending: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    tree: Library,
    #[serde(skip_serializing_if = "Option::is_none")]
    rel_path: Option<String>,
}

fn scan(app: &AppHandle, uri: &str) -> Result<Library, CommandError> {
    // An unreadable intent blocks changes, but must not hide the inventory or the tree.
    let plan = rename::load(&data(app)?, uri);
    let pending = !matches!(plan, Ok(None));
    let blocked = match plan {
        Ok(Some(p)) => vec![p.from, p.to],
        _ => vec![],
    };
    let listing: Listing = access(app, json!({"tree":uri,"op":"scan","blocked":blocked}))?;
    Ok(Library {
        tree: tree::scan(listing.entries)?,
        actions: if pending {
            HashMap::new()
        } else {
            listing.actions
        },
        pending,
    })
}

#[tauri::command]
pub async fn scan_vault(app: AppHandle, vault_path: String) -> Result<Library, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        scan(&app, &vault_path)
    })
    .await
    .map_err(commands::join_error)?
}

#[derive(serde::Deserialize)]
struct ReadResult {
    hash: String,
    length: usize,
    book: bool,
    identity: String,
}
fn read(
    app: &AppHandle,
    uri: &str,
    rel: &str,
) -> Result<(Vec<u8>, FileKind, String), CommandError> {
    journal::validate(rel)?;
    let slot = Slot::new(&data(app)?, SEGMENT)?;
    let file: ReadResult = access(
        app,
        json!({"tree":uri,"op":"read","rel":rel,"limit":SEGMENT,"token":slot.token}),
    )?;
    let raw = slot.read(file.length, &file.hash)?;
    Ok((raw, tree::kind(rel, file.book), file.identity))
}
#[tauri::command]
pub async fn open_file(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<Response, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        rename::guard(&data(&app)?, &vault_path, &rel_path)?;
        let (raw, kind, identity) = read(&app, &vault_path, &rel_path)?;
        // SAF ignores mtime. Compare the provider identity and the original bytes on save.
        let mut file = decode_text(&raw, 0);
        file.hash = sha256_hex(&raw);
        app.state::<Saf>()
            .kinds
            .lock()
            .unwrap()
            .insert((vault_path, rel_path.clone()), kind);
        Ok(Response::new(commands::encode_frame(
            &rel_path,
            kind,
            file,
            Some(identity),
        )?))
    })
    .await
    .map_err(commands::join_error)?
}

fn opened_kind(app: &AppHandle, uri: &str, rel: &str) -> Result<FileKind, CommandError> {
    rename::guard(&data(app)?, uri, rel)?;
    app.state::<Saf>()
        .kinds
        .lock()
        .unwrap()
        .get(&(uri.to_string(), rel.to_string()))
        .copied()
        .ok_or_else(|| CommandError::new("invalid-path", "请先打开文档"))
}

fn journal(app: &AppHandle, uri: &str, rel: &str) -> Result<Journal, CommandError> {
    Journal::new(&data(app)?, uri, rel, opened_kind(app, uri, rel)?)
}

#[tauri::command]
pub async fn save_file(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
    content: String,
    overwrite: bool,
    expected_hash: Option<String>,
    expected_identity: String,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let current;
        let request = {
            let _paths = state.paths.read().unwrap();
            current = journal(&app, &vault_path, &rel_path)?;
            current.prepare_save()?
        };
        // Never hold the path lock while waiting for the provider queue. A
        // structural change in that queue may have invalidated this document.
        let _guard = state.saves.lock().unwrap();
        if opened_kind(&app, &vault_path, &rel_path)? != current.kind() {
            return Err(CommandError::new(
                "conflict",
                "文档类型已变化，请重新打开。",
            ));
        }
        let load = || {
            let (raw, kind, identity) =
                read(&app, &vault_path, &rel_path).map_err(|err| match err.code.as_str() {
                    "not-found" => CommandError::new("conflict", "原文已不存在"),
                    _ => err,
                })?;
            if identity != expected_identity || kind != current.kind() {
                return Err(CommandError::new(
                    "conflict",
                    "文件身份或文档类型已变化，请重新打开。",
                ));
            }
            Ok(raw)
        };
        if content.len() > SEGMENT {
            return Err(CommandError::new(
                "io",
                "超过验证版 16 MiB 回读限制，已停止写入。",
            ));
        }
        // Cheap lower bound. A positive result never replaces actual checkpoint I/O.
        access::<bool>(
            &app,
            json!({"tree":vault_path,"rel":rel_path,"op":"space","minimum":2*content.len()+65536}),
        )?;
        request.commit(
            &content,
            overwrite,
            expected_hash.as_deref(),
            load,
            |hash, text| {
                let slot = Slot::new(&data(&app)?, SEGMENT)?;
                slot.writer()?
                    .write_all(text.as_bytes())
                    .map_err(|e| CommandError::new("io", e.to_string()))?;
                let args = json!({
                    "tree": vault_path, "op": "replace", "rel": rel_path,
                    "expected": hash, "identity": expected_identity,
                    "token": slot.token, "length": text.len(), "hash": sha256_hex(text.as_bytes())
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
    preserve_previous: bool,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _paths = state.paths.write().unwrap();
        journal(&app, &vault_path, &rel_path)?.write_draft(&content, preserve_previous)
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
