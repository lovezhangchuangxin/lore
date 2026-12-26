//! One attempt per structural change. A failed callback leaves the intent for explicit review.
use super::*;
use lore_vault::{validate_entry_name, validate_rel};

fn observe(app: &AppHandle, plan: &rename::Plan) -> Result<rename::Observed, CommandError> {
    access(
        app,
        json!({"tree":plan.tree,"op":"observe","rel":plan.from,"target":plan.to}),
    )
    .map_err(|e| {
        CommandError::new(
            "operation-uncertain",
            format!("无法完整核对位置，已保留计划。{}", e.message),
        )
    })
}

// Drop old associations before touching the provider or retiring the last
// replica. Either step can succeed on disk but fail to return confirmation.
fn invalidate(state: &Saf, plan: &rename::Plan) {
    state
        .kinds
        .lock()
        .unwrap()
        .retain(|(tree, path), _| tree != &plan.tree || !plan.affects(path));
}

fn reconcile(app: &AppHandle, mut plan: rename::Plan) -> Result<bool, CommandError> {
    let actual = observe(app, &plan)?;
    if actual != observe(app, &plan)? {
        return Err(CommandError::new(
            "operation-uncertain",
            "两次查询结果不同，请稍后再核对。",
        ));
    }
    let state = app.state::<Saf>();
    let _paths = state.paths.write().unwrap();
    invalidate(&state, &plan);
    plan.review(&data(app)?, &actual)
}

#[tauri::command]
pub async fn check_local_operation(app: AppHandle, id: String) -> Result<String, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        let plan = rename::selected(&data(&app)?, &id)?;
        let creating = plan.creating;
        let damaged = plan.damaged;
        let moved = reconcile(&app, plan)?;
        let result = match (creating, moved) {
            (true, true) => "目标位置有符合计划的空条目。请核对后自行打开。",
            (true, false) => "目标位置未找到条目。未再次新建，请先核对目录。",
            (false, true) => "原位置已空，目标指纹吻合。已核对并完成本机记录迁移。",
            (false, false) => "原位置内容未变，目标位置为空。已结束计划，未再次改名。",
        };
        Ok(if damaged {
            format!("已按可验证的独立副本核对，未丢弃损坏原件。{result}")
        } else {
            result.to_string()
        })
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

#[derive(serde::Deserialize)]
struct Initial {
    identity: String,
    snapshot: rename::Snapshot,
}

async fn change(
    app: AppHandle,
    uri: String,
    op: &'static str,
    rel: String,
    mut name: String,
) -> Result<Changed, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Saf>();
        // Serialize provider changes with saves, but let private drafts for known,
        // unaffected documents proceed while the provider is busy or unreachable.
        let _guard = state.saves.lock().unwrap();
        let root = data(&app)?;
        if !matches!(rename::load(&root, &uri), Ok(None)) {
            return Err(rename::uncertain());
        }
        let renaming = op == "rename";
        if !rel.is_empty() || renaming {
            validate_rel(&rel)?;
        }
        let (from, parent, snapshot, identity) = if renaming {
            let Initial { identity, snapshot }: Initial =
                access(&app, json!({"tree":uri,"op":"snapshot","rel":rel}))?;
            name = if snapshot.get("").is_some_and(|t| t == "dir") {
                validate_entry_name(&name)?
            } else {
                let stem = lore_core::md_stem(&name).unwrap_or(name);
                format!("{}.md", validate_entry_name(&stem)?)
            };
            (
                rel.as_str(),
                rel.rsplit_once('/').map_or("", |(dir, _)| dir),
                Some(snapshot),
                Some(identity),
            )
        } else {
            ("", rel.as_str(), None, None)
        };
        let target = sibling(parent, &name);
        let check: rename::Observed = access(
            &app,
            json!({
                "tree":uri,"op":"observe","rel":from,"target":target,"preflight":true,"action":op
            }),
        )?;
        if check.new.is_some() || check.names.contains(&name) {
            return Err(CommandError::new("already-exists", "同名条目已存在"));
        }
        if check.old != snapshot || identity.is_some_and(|id| id != check.identity) {
            return Err(CommandError::new("conflict", "操作前原位置已变化"));
        }
        let args = json!({"tree":uri,"op":op,"rel":rel,"name":name,"snapshot":snapshot,
            "identity":check.identity,"parentIdentity":check.parent_identity,"names":check.names});
        let mut plan = {
            let _paths = state.paths.write().unwrap();
            if op == "document" {
                Journal::new(&root, &uri, &target, FileKind::Document)?.ensure_no_draft()?;
            }
            let plan = rename::Plan::prepare(&root, &uri, from, &target, op == "directory", check)?;
            invalidate(&state, &plan);
            plan
        };
        let identity: String = access(&app, args).map_err(|err| {
            CommandError::new(
                "operation-uncertain",
                format!("{} 请到本机恢复中心核对结果，勿重复操作。", err.message),
            )
        })?;
        {
            let _paths = state.paths.write().unwrap();
            plan.confirm(&root, identity).map_err(|err| {
                CommandError::new(
                    "operation-uncertain",
                    format!(
                        "操作已返回，尚未确认目标身份。请到恢复中心核对。{}",
                        err.message
                    ),
                )
            })?;
        }
        if !reconcile(&app, plan)? {
            return Err(rename::uncertain());
        }
        let tree = scan(&app, &uri).map_err(|_| {
            CommandError::new(
                "operation-uncertain",
                "文件操作已执行，书库刷新失败。请重新扫描，勿重复操作。",
            )
        })?;
        Ok(Changed {
            tree,
            rel_path: Some(target),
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
