//! One attempt per structural change. A failed callback leaves the intent for explicit review.
use super::*;
use lore_vault::saf::source::Initial;
use lore_vault::{
    MutationEffect, MutationReceipt, VaultMutation, require_closed, validate_entry_name,
    validate_rel,
};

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
        .opened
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
    plan.review(&data(app)?, &actual).map_err(Into::into)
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

#[tauri::command]
pub async fn source_token(
    app: AppHandle,
    vault_path: String,
    vault_id: String,
    selection: lore_vault::SourceSelection,
    accepted: Vec<lore_vault::SourceVersion>,
) -> Result<String, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let rel_path = &selection.rel_path;
        validate_rel(rel_path)?;
        let state = app.state::<Saf>();
        let _guard = state.saves.lock().unwrap();
        verify_registration(&app, &vault_path, &vault_id)?;
        let initial: Initial = access(
            &app,
            json!({"tree":vault_path,"op":"snapshot","rel":rel_path}),
        )?;
        initial.verify(&selection)?;
        initial
            .token(&vault_path, &vault_id, rel_path, &accepted)
            .map_err(Into::into)
    })
    .await
    .map_err(commands::join_error)?
}

fn change(
    app: &AppHandle,
    uri: &str,
    vault_id: &str,
    change: VaultMutation,
    open_paths: &[String],
) -> Result<MutationReceipt, CommandError> {
    let (op, rel, mut name, expected) = match change {
        VaultMutation::CreateDirectory {
            parent_rel_path,
            name,
        } => (
            "directory",
            parent_rel_path.unwrap_or_default(),
            validate_entry_name(&name)?,
            None,
        ),
        VaultMutation::CreateDocument {
            parent_rel_path,
            title,
        } => (
            "document",
            parent_rel_path.unwrap_or_default(),
            format!("{}.md", validate_entry_name(&title)?),
            None,
        ),
        VaultMutation::Rename {
            rel_path,
            new_name,
            expected,
        } => ("rename", rel_path, new_name, Some(expected)),
        _ => {
            return Err(CommandError::new(
                "unsupported-format",
                "当前提供方不支持这项操作",
            ));
        }
    };
    let state = app.state::<Saf>();
    // Serialize provider changes with saves, but let private drafts for known,
    // unaffected documents proceed while the provider is busy or unreachable.
    let _guard = state.saves.lock().unwrap();
    let root = data(app)?;
    verify_registration(app, uri, vault_id)?;
    if !matches!(rename::load(&root, uri), Ok(None)) {
        return Err(rename::uncertain().into());
    }
    let renaming = op == "rename";
    if !rel.is_empty() || renaming {
        validate_rel(&rel)?;
    }
    let (from, parent, source) = if renaming {
        require_closed(open_paths, &rel)?;
        let initial: Initial = access(app, json!({"tree":uri,"op":"snapshot","rel":rel}))?;
        if expected != Some(initial.token(uri, vault_id, &rel, &[])?) {
            return Err(CommandError::new(
                "conflict",
                "确认期间原位置已变化，请重新核对。",
            ));
        }
        name = if initial.snapshot.get("").is_some_and(|t| t == "dir") {
            validate_entry_name(&name)?
        } else {
            let stem = lore_core::md_stem(&name).unwrap_or(name);
            format!("{}.md", validate_entry_name(&stem)?)
        };
        (
            rel.as_str(),
            rel.rsplit_once('/').map_or("", |(dir, _)| dir),
            Some(initial),
        )
    } else {
        ("", rel.as_str(), None)
    };
    let target = sibling(parent, &name);
    require_closed(open_paths, &target)?;
    let check: rename::Observed = access(
        app,
        json!({
            "tree":uri,"op":"observe","rel":from,"target":target,"preflight":true,"action":op
        }),
    )?;
    if check.new.is_some() || check.names.contains(&name) {
        return Err(CommandError::new("already-exists", "同名条目已存在"));
    }
    if let Some(initial) = source
        && (check.old.as_ref() != Some(&initial.snapshot)
            || check.identity != initial.identity
            || check.identities != initial.identities)
    {
        return Err(CommandError::new("conflict", "操作前原位置已变化"));
    }
    let args = json!({
        "tree":uri,"op":op,"rel":rel,"name":name,"snapshot":check.old,
        "identities":check.identities,"identity":check.identity,
        "parentIdentity":check.parent_identity,"names":check.names
    });
    let mut plan = {
        let _paths = state.paths.write().unwrap();
        let plan = rename::Plan::prepare(
            &root,
            uri,
            vault_id,
            from,
            &target,
            op == "directory",
            check,
        )?;
        invalidate(&state, &plan);
        plan
    };
    let identity: String = access(app, args).map_err(|err| {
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
    if !reconcile(app, plan).map_err(|e| CommandError::new("operation-uncertain", e.message))? {
        return Err(rename::uncertain().into());
    }
    Ok(MutationReceipt::new(
        target,
        if renaming {
            MutationEffect::Renamed
        } else {
            MutationEffect::Created
        },
    ))
}

#[tauri::command]
pub async fn mutate_vault(
    request: lore_core::ipc::Request,
    app: AppHandle,
    vault_path: String,
    vault_id: String,
    change: VaultMutation,
    open_paths: Vec<String>,
) -> lore_core::ipc::Reply<WriteOutcome<MutationReceipt>> {
    let target = None;
    if let VaultMutation::SaveDocumentAs { content, .. } = &change
        && let Err(error) = crate::commands::check_content(&request, content)
    {
        return request.reply(target, error.rejected());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        self::change(&app, &vault_path, &vault_id, change, &open_paths)
    })
    .await
    .unwrap_or_else(|error| Err(commands::join_error(error)));
    request.reply(target, outcome(result))
}
