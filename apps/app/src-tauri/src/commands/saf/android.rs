//! Opt-in Android spike. Use the normal HostBridge command names and response types.
use crate::commands::{self, CommandError};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin, mobile::PluginInvokeError},
};

use lore_vault::saf::{journal, tree};
mod operations;
mod recovery;
use journal::checkpoint::{CheckpointRead, CheckpointRevision, Opened};
use journal::{Journal, center, portable, rename};
use journal::{portable::Slot, record::SEGMENT};
use lore_core::{
    SaveResult,
    text::{decode_text, sha256_hex},
};
use lore_vault::{
    FileKind, SaveMode, SaveReceipt, VaultRegistration, VaultTree, WriteOutcome, register_tree_uri,
    registered_tree_uri,
};
pub use operations::*;
pub use recovery::*;
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::Response;

struct Saf {
    handle: PluginHandle<Wry>,
    opened: Mutex<HashMap<(String, String), Opened>>,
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
                opened: Mutex::default(),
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
pub async fn read_document_image(
    app: AppHandle,
    vault_path: String,
    rel_path: String,
) -> Result<Response, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        lore_vault::validate_image_path(&rel_path)?;
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let root = data(&app)?;
        rename::guard(&root, &vault_path, &rel_path)?;
        let limit = lore_vault::MAX_IMAGE_BYTES;
        let slot = Slot::new(&root, limit)?;
        let file: ReadResult = access(
            &app,
            json!({"tree":vault_path,"op":"read","rel":rel_path,"limit":limit,"token":slot.token}),
        )?;
        Ok(Response::new(slot.read(file.length, &file.hash)?))
    })
    .await
    .map_err(commands::join_error)?
}

#[tauri::command]
pub async fn open_file(
    request_id: String,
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
        let file = decode_text(&raw, 0);
        let _paths = state.paths.write().unwrap();
        let version = file.version();
        let mut opened = state.opened.lock().unwrap();
        let key = (vault_path, rel_path.clone());
        if let Some(previous) = opened.get_mut(&key) {
            previous.refresh(kind, identity.clone(), version);
        } else {
            opened.insert(key, Opened::new(kind, identity.clone(), version));
        }
        drop(opened);
        drop(_paths);
        Ok(Response::new(commands::encode_frame(
            request_id,
            &rel_path,
            kind,
            file,
            Some(identity),
        )?))
    })
    .await
    .map_err(commands::join_error)?
}

fn opened(app: &AppHandle, uri: &str, rel: &str) -> Result<Opened, CommandError> {
    rename::guard(&data(app)?, uri, rel)?;
    app.state::<Saf>()
        .opened
        .lock()
        .unwrap()
        .get(&(uri.to_string(), rel.to_string()))
        .cloned()
        .ok_or_else(|| CommandError::new("conflict", "文档尚未打开或身份已变化，请重新打开。"))
}

fn observe_revision(
    state: &Saf,
    uri: String,
    rel: String,
    source: &Journal,
    revision: &CheckpointRevision,
    baseline: &SaveResult,
) {
    // Callers own paths.write() from the lookup until the receipt is installed.
    state
        .opened
        .lock()
        .unwrap()
        .get_mut(&(uri, rel))
        .expect("opened path is locked")
        .observe(source, revision.clone(), baseline);
}

fn outcome<T>(result: Result<T, CommandError>) -> WriteOutcome<T> {
    match result {
        Ok(value) => WriteOutcome::Committed { value },
        Err(e)
            if matches!(
                e.code.as_str(),
                "operation-uncertain" | "write-uncertain" | "internal" | "unconfirmed"
            ) =>
        {
            WriteOutcome::Unconfirmed { message: e.message }
        }
        Err(e) => e.rejected(),
    }
}

fn verify_registration(app: &AppHandle, uri: &str, id: &str) -> Result<(), CommandError> {
    if registered_tree_uri(&data(app)?, uri)?.vault_id != id {
        return Err(CommandError::new(
            "conflict",
            "书库身份已变化，请重新选择书库。",
        ));
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri injects app and receives a flat IPC payload.
pub async fn save_file(
    request: lore_core::ipc::Request,
    app: AppHandle,
    vault_path: String,
    rel_path: String,
    content: String,
    vault_id: String,
    mode: SaveMode,
    expected_identity: String,
) -> lore_core::ipc::Reply<WriteOutcome<SaveReceipt>> {
    let target = Some(rel_path.clone());
    if let Err(error) = crate::commands::check_content(&request, &content) {
        return request.reply(target, error.rejected());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (overwrite, baseline) = match mode {
            SaveMode::Overwrite(version) => (true, version),
            SaveMode::Checked(version) => (false, version),
        };
        let state = app.state::<Saf>();
        let current;
        let request = {
            let _paths = state.paths.read().unwrap();
            let file = opened(&app, &vault_path, &rel_path)?;
            current = Journal::bind(
                &data(&app)?,
                &vault_path,
                &rel_path,
                file.current_kind(&expected_identity)?,
                &vault_id,
                &expected_identity,
                &baseline,
            )?;
            let request = current.prepare_save()?;
            file.authorize_save(&request, overwrite)?;
            request
        };
        // Never hold the path lock while waiting for the provider queue. A
        // structural change in that queue may have invalidated this document.
        let _guard = state.saves.lock().unwrap();
        verify_registration(&app, &vault_path, &vault_id)?;
        opened(&app, &vault_path, &rel_path)?.authorize_save(&request, overwrite)?;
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
        let receipt = request.commit(
            &content,
            overwrite,
            (!overwrite).then_some(baseline.hash.as_str()),
            || load().map_err(Into::into),
            |hash, text| {
                let not_started = |message: String| {
                    CommandError::new("write-not-started", format!("尚未开始写入：{message}"))
                };
                let slot = Slot::new(&data(&app)?, SEGMENT).map_err(|e| not_started(e.message))?;
                slot.writer()?
                    .write_all(text.as_bytes())
                    .map_err(|e| not_started(format!("本机暂存写入失败：{e}")))?;
                verify_registration(&app, &vault_path, &vault_id)
                    .map_err(|e| not_started(e.message))?;
                let args = json!({
                    "tree": vault_path, "op": "replace", "rel": rel_path,
                    "expected": hash, "identity": expected_identity,
                    "token": slot.token, "length": text.len(), "hash": sha256_hex(text.as_bytes())
                });
                access::<bool>(&app, args)?;
                Ok(())
            },
        )?;
        let _paths = state.paths.write().unwrap();
        if let Some(file) = state
            .opened
            .lock()
            .unwrap()
            .get_mut(&(vault_path, rel_path))
        {
            file.committed(&receipt.version);
        }
        Ok(receipt)
    })
    .await
    .unwrap_or_else(|error| Err(commands::join_error(error)));
    request.reply(target, outcome(result))
}

#[tauri::command]
pub async fn read_recovery(
    request: lore_core::ipc::Request,
    app: AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
    provider_identity: String,
    baseline: SaveResult,
) -> Result<lore_core::ipc::Reply<CheckpointRead>, CommandError> {
    let target = Some(rel_path.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let _paths = state.paths.write().unwrap();
        let file = opened(&app, &vault_path, &rel_path)?;
        if file.current_version() != &baseline {
            return Err(journal::checkpoint::conflict().into());
        }
        let current = Journal::bind(
            &data(&app)?,
            &vault_path,
            &rel_path,
            file.current_kind(&provider_identity)?,
            &vault_id,
            &provider_identity,
            &baseline,
        )?;
        let result = current.read_checkpoint()?;
        observe_revision(
            &state,
            vault_path,
            rel_path,
            &current,
            &result.revision,
            &baseline,
        );
        Ok(result)
    })
    .await
    .map_err(commands::join_error)?
    .map(|value| request.reply(target, value))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // The public Tauri checkpoint contract is flat.
pub async fn write_recovery(
    request: lore_core::ipc::Request,
    app: AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
    content: String,
    preserve_previous: bool,
    provider_identity: String,
    baseline: SaveResult,
    revision: CheckpointRevision,
) -> Result<lore_core::ipc::Reply<CheckpointRevision>, CommandError> {
    let target = Some(rel_path.clone());
    crate::commands::check_content(&request, &content)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _paths = state.paths.write().unwrap();
        let file = opened(&app, &vault_path, &rel_path)?;
        let current = Journal::bind(
            &data(&app)?,
            &vault_path,
            &rel_path,
            file.draft_kind(&vault_id, &provider_identity, &revision, &baseline)?,
            &vault_id,
            &provider_identity,
            &baseline,
        )?;
        let next = current.write_checkpoint(&revision, &content, preserve_previous)?;
        observe_revision(&state, vault_path, rel_path, &current, &next, &baseline);
        Ok(next)
    })
    .await
    .map_err(commands::join_error)?
    .map(|value| request.reply(target, value))
}

#[tauri::command]
pub async fn clear_recovery(
    request: lore_core::ipc::Request,
    app: AppHandle,
    vault_path: String,
    vault_id: String,
    rel_path: String,
    provider_identity: String,
    revision: CheckpointRevision,
) -> Result<lore_core::ipc::Reply<bool>, CommandError> {
    let target = Some(rel_path.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let _paths = state.paths.write().unwrap();
        let file = opened(&app, &vault_path, &rel_path)?;
        let (kind, baseline) = file.clear_source(&vault_id, &provider_identity, &revision)?;
        let current = Journal::bind(
            &data(&app)?,
            &vault_path,
            &rel_path,
            kind,
            &vault_id,
            &provider_identity,
            baseline,
        )?;
        let cleared = current.clear_checkpoint(&revision)?;
        observe_revision(
            &state,
            vault_path,
            rel_path,
            &current,
            &CheckpointRevision::default(),
            file.current_version(),
        );
        Ok(cleared)
    })
    .await
    .map_err(commands::join_error)?
    .map(|value| request.reply(target, value))
}
