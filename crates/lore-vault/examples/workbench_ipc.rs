//! Subprocess for packages/ui/tests. The working directory is a fresh test
//! sandbox, independent of IPC input. No user library or app data is accepted.

use std::env;
use std::fs;
use std::io;
use std::path::Path;

use lore_vault::{self as vault, VaultError, VaultMutation, VaultWriter, WriteOutcome};
use serde_json::{Value, json};

fn execute(cmd: &str, args: &Value) -> Result<Value, VaultError> {
    let case = env::current_dir()?.canonicalize()?;
    assert_eq!(case.parent().unwrap(), env::temp_dir().canonicalize()?);
    assert!(
        case.file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("lore-vault-test-journal-workbench-")
    );
    let get = |key: &str| args[key].as_str().expect(key);
    let root = Path::new(get("vaultPath"));
    let data = case.join("data");
    assert_eq!(root.parent().unwrap().canonicalize()?, case);
    assert!(root.ends_with("vault") || root.ends_with("other"));
    // scan_vault may deliberately point at a directory that just disappeared.
    if root.try_exists()? {
        assert!(fs::symlink_metadata(root)?.is_dir());
    }
    assert!(fs::symlink_metadata(&data)?.is_dir());
    let id = || get("vaultId");
    let rel = || get("relPath");
    let writer = |open: &[String]| VaultWriter::new(&data, root, id(), open);
    let paths = || serde_json::from_value::<Vec<String>>(args["openPaths"].clone()).unwrap();
    let request = args
        .get("request")
        .map(|value| serde_json::from_value::<lore_core::ipc::Request>(value.clone()).unwrap());
    if matches!(cmd, "save_file" | "write_recovery")
        && !request.as_ref().unwrap().accepts(get("content"))
    {
        return Err(VaultError::Conflict("input mismatch".into()));
    }
    let result = match cmd {
        "register_vault" => json!(vault::register_vault(&data, root)?),
        "scan_vault" => json!(vault::scan_vault(root)?),
        "source_token" => {
            let accepted: Vec<vault::SourceVersion> =
                serde_json::from_value(args["accepted"].clone()).unwrap();
            let selection = serde_json::from_value(args["selection"].clone()).unwrap();
            json!(writer(&[]).source_token(&selection, &accepted)?)
        }
        "mutate_vault" => {
            let change: VaultMutation = serde_json::from_value(args["change"].clone()).unwrap();
            if let VaultMutation::ImportBook { source_path, .. }
            | VaultMutation::ImportDocument { source_path, .. } = &change
            {
                assert_eq!(fs::canonicalize(source_path)?, case.join("来稿.txt"));
            }
            json!(WriteOutcome::from(writer(&paths()).apply(change)))
        }
        "save_file" => {
            let mode = serde_json::from_value(args["mode"].clone()).unwrap();
            json!(WriteOutcome::from(
                writer(&[])
                    .save_content(rel(), get("content"), mode)
                    .map(vault::SaveReceipt::from)
            ))
        }
        "open_file" => json!(open_frame(get("requestId").into(), root, rel())?),
        "pending_rename" => json!(vault::pending_rename(&data, root, id())?),
        "reconcile_rename" => json!(WriteOutcome::from(vault::reconcile_rename(
            &data,
            root,
            id(),
            get("token"),
            &paths()
        ))),
        "abandon_rename" => json!(WriteOutcome::from(vault::abandon_rename(
            &data,
            root,
            id(),
            get("token")
        ))),
        "list_rename_abandons" => json!(vault::list_rename_abandons(&data, root, id())?),
        "list_drafts" => json!(vault::list_drafts(&data, root, id())?),
        "inspect_draft" => json!(vault::inspect_draft(&data, root, id(), get("id"))?),
        "read_recovery" => json!(vault::read_recovery(&data, root, id(), rel())?),
        "write_recovery" => {
            let baseline = serde_json::from_value(args["baseline"].clone()).unwrap();
            json!(vault::write_recovery(
                &data,
                root,
                id(),
                rel(),
                get("content"),
                &baseline
            )?)
        }
        "clear_recovery" => json!(vault::clear_recovery(
            &data,
            root,
            id(),
            rel(),
            get("token")
        )?),
        _ => panic!("unexpected IPC command: {cmd}"),
    };
    Ok(if let Some(request) = request {
        json!(request.reply(args["relPath"].as_str().map(str::to_owned), result))
    } else {
        result
    })
}

fn open_frame(request: String, root: &Path, rel: &str) -> Result<Vec<u8>, VaultError> {
    let (path, kind) = vault::resolve_content_path(root, rel)?;
    Ok(lore_core::ipc::encode_frame(
        request,
        rel,
        kind.as_str(),
        lore_core::read_text_file(&path)?,
        None,
    )?)
}

fn main() {
    let request: Value = serde_json::from_reader(io::stdin()).unwrap();
    let reply = match execute(request["cmd"].as_str().unwrap(), &request["args"]) {
        Ok(value) => json!({"value": value}),
        Err(e) => json!({"error": {"code": e.code(), "message": e.to_string()}}),
    };
    println!("{reply}");
}
