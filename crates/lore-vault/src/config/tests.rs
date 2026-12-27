use super::*;
use crate::ops::create_book;
use crate::test_support::temp_vault as temp_dir;
use crate::test_support::{draft, rename, writer};

#[test]
fn registers_stable_vault_ids_and_device_identity() {
    let data = temp_dir("data");
    let vault_a = temp_dir("vault-a");
    let vault_b = temp_dir("vault-b");

    let first = register_vault(&data, &vault_a).unwrap();
    let again = register_vault(&data, &vault_a).unwrap();
    let second = register_vault(&data, &vault_b).unwrap();
    assert_eq!(first.vault_id, again.vault_id);
    assert_ne!(first.vault_id, second.vault_id);
    assert_eq!(first.device_id, second.device_id);
    assert_eq!(first.device_name, second.device_name);
    assert!(!first.device_id.is_empty());
    assert!(!first.device_name.is_empty());

    // The registration survives a fresh load of config.json.
    let reopened = register_vault(&data, &vault_a).unwrap();
    assert_eq!(reopened.vault_id, first.vault_id);
    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["vaults"].as_array().unwrap().len(), 2);

    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(vault_a).unwrap();
    fs::remove_dir_all(vault_b).unwrap();
}

#[test]
fn adding_opaque_tree_keys_preserves_existing_registration_and_backup() {
    let data = temp_dir("mixed");
    let root = temp_dir("local");
    let path = config_path(&data);
    let backup = data.join("config.json.bak");
    let local = canonical_root(&root).unwrap();
    let config = serde_json::json!({
        "version": 1, "deviceId": "device-original", "deviceName": "书房",
        "vaults": [{ "path": local, "id": "vault-original" }],
    });
    let bytes = format!("  {config}\r\n");
    fs::write(&path, &bytes).unwrap();
    fs::write(&backup, [0xff, 0x80]).unwrap();
    assert_eq!(
        register_vault(&data, &root).unwrap().vault_id,
        "vault-original"
    );
    assert_eq!(fs::read(&path).unwrap(), bytes.as_bytes());

    let uri = "content://com.example.documents/tree/primary%3ABooks%2FMy%20Book";
    let first = register_tree_uri(&data, uri).unwrap();
    let second = register_tree_uri(&data, &uri.replace("%2F", "%252F")).unwrap();
    assert_ne!(first.vault_id, second.vault_id);
    assert_eq!(first.device_id, "device-original");
    assert_eq!(second.device_name, "书房");
    let saved = fs::read(&path).unwrap();
    let entries = decode(&path, &saved).unwrap().vaults;
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[1].path, uri);
    assert_eq!(
        register_tree_uri(&data, uri).unwrap().vault_id,
        first.vault_id
    );
    let reopened = register_vault(&data, &root).unwrap();
    assert_eq!(reopened.vault_id, "vault-original");
    assert_eq!(reopened.device_id, "device-original");
    assert_eq!(fs::read(&path).unwrap(), saved);
    assert_eq!(fs::read(&backup).unwrap(), [0xff, 0x80]);
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn resolves_a_readable_device_name() {
    let name = default_device_name();
    assert!(!name.trim().is_empty());
    assert_ne!(name, "未知设备");
    assert!(name.chars().count() <= 80);
}

#[test]
fn serializes_concurrent_registrations_without_losing_entries() {
    let data = temp_dir("concurrent");
    let vaults: Vec<PathBuf> = (0..8)
        .map(|index| temp_dir(&format!("concurrent-vault-{index}")))
        .collect();
    let handles: Vec<_> = vaults
        .iter()
        .cloned()
        .map(|vault| {
            let data = data.clone();
            std::thread::spawn(move || register_vault(&data, &vault).unwrap())
        })
        .collect();
    let results: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    let mut ids: Vec<_> = results
        .iter()
        .map(|result| result.vault_id.clone())
        .collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), vaults.len());

    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(config_path(&data)).unwrap()).unwrap();
    assert_eq!(saved["vaults"].as_array().unwrap().len(), vaults.len());
    for vault in vaults {
        let canonical = canonical_root(&vault)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(
            saved["vaults"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["path"] == canonical)
        );
        fs::remove_dir_all(vault).unwrap();
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn malformed_and_ambiguous_configs_never_authorize_a_rewrite() {
    let data = temp_dir("invalid");
    let root = temp_dir("root");
    let path = config_path(&data);
    let good =
        serde_json::json!({"version":1,"deviceId":"device-a","deviceName":"设备","vaults":[]});
    let mut cases = vec![
        vec![0xff, 0x80],
        vec![],
        b"{broken only copy".to_vec(),
        br#"{"version":"future","message":"other copy"}"#.to_vec(),
        br#"{"version":999,"version":1,"deviceId":"id","deviceName":"d","vaults":[]}"#.to_vec(),
        br#"[1,"device-a","name",[]]"#.to_vec(),
    ];
    use serde_json::json;
    for (key, value) in [
        ("version", json!(null)),
        ("version", json!("future")),
        ("version", json!(0)),
        ("version", json!(999)),
        ("version", json!(1.0)),
        ("version", json!(-1)),
        ("version", json!(4294967296u64)),
        ("version", json!(true)),
        ("unknown", json!("only copy")),
        ("deviceName", json!(" ")),
        ("deviceId", json!("")),
        ("vaults", json!({})),
        ("vaults", json!([["id", "/a"]])),
        (
            "vaults",
            json!([{"path":"/a","id":"id"},{"path":"/b","id":"ID"}]),
        ),
        (
            "vaults",
            json!([{"path":"/a","id":"id"},{"path":"/a","id":"b"}]),
        ),
        ("vaults", json!([{"path":"/a","id":"id"},{"path":"/b"}])),
        ("vaults", json!([{"path":"/a","id":"../x"}])),
        ("vaults", json!([{"path":"relative","id":"a"}])),
        (
            "vaults",
            json!([{"path":"/a","id":"id","extra":"only copy"}]),
        ),
    ] {
        let mut bad = good.clone();
        bad[key] = value;
        cases.push(serde_json::to_vec(&bad).unwrap());
    }
    let mut missing = good;
    missing.as_object_mut().unwrap().remove("version");
    cases.push(serde_json::to_vec(&missing).unwrap());
    for bytes in cases {
        fs::write(&path, &bytes).unwrap();
        let err = register_vault(&data, &root).unwrap_err();
        assert!(err.to_string().contains(path.to_str().unwrap()));
        assert!(register_tree_uri(&data, "content://docs/tree/a%2Fb").is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::read_dir(&data).unwrap().count(), 1);
    }
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn occupied_backup_names_and_original_survive_even_if_config_disappears() {
    let data = temp_dir("occupied");
    let path = config_path(&data);
    let raw = b"{broken only copy";
    fs::write(&path, raw).unwrap();
    let backups: Vec<_> = (0..10)
        .map(|i| {
            data.join(if i == 0 {
                "config.json.bak".into()
            } else {
                format!("config.json.bak.{i}")
            })
        })
        .collect();
    for (i, file) in backups.iter().enumerate() {
        fs::write(file, [i as u8, 0xff]).unwrap();
    }
    assert!(register_vault(&data, &data).is_err());
    assert_eq!(fs::read(&path).unwrap(), raw);
    fs::rename(&path, data.join("held")).unwrap();
    assert!(register_vault(&data, &data).is_err());
    assert!(!path.exists());
    for (i, file) in backups.iter().enumerate() {
        assert_eq!(fs::read(file).unwrap(), [i as u8, 0xff]);
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn conditional_publication_refuses_external_create_change_or_removal() {
    let data = temp_dir("race");
    let path = config_path(&data);
    let config = AppConfig::new();
    publish(&path, &config, None).unwrap();
    let (_, version) = load(&path).unwrap().unwrap();
    let external = b"external bytes\xff";
    fs::write(&path, external).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(UNIX_EPOCH + std::time::Duration::from_millis(version.mtime_ms as u64))
        .unwrap();
    for old in [None, Some(&version)] {
        assert!(publish(&path, &config, old).is_err());
        assert_eq!(fs::read(&path).unwrap(), external);
    }
    fs::remove_file(&path).unwrap();
    assert!(publish(&path, &config, Some(&version)).is_err());
    assert!(!path.exists());
    fs::remove_dir_all(data).unwrap();
}

#[cfg(unix)]
#[test]
fn refuses_non_files_and_dangling_or_live_links() {
    use std::os::unix::fs::symlink;
    let data = temp_dir("links");
    let path = config_path(&data);
    let target = data.join("outside");
    symlink(&target, &path).unwrap();
    assert!(register_vault(&data, &data).is_err());
    assert!(!target.exists());
    let bytes = serde_json::to_vec(&AppConfig::new()).unwrap();
    fs::write(&target, &bytes).unwrap();
    assert!(register_vault(&data, &data).is_err());
    assert_eq!(fs::read_link(&path).unwrap(), target);
    assert_eq!(fs::read(target).unwrap(), bytes);
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(register_vault(&data, &data).is_err());
    assert!(path.is_dir());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn registry_loss_or_reassignment_cannot_detach_a_document_draft() {
    use crate::{clear_recovery, read_recovery};
    let data = temp_dir("app");
    let root = temp_dir("vault");
    let rel = "随笔.md";
    fs::write(root.join(rel), "原文").unwrap();
    let path = config_path(&data);
    let reg = register_vault(&data, &root).unwrap();
    let id = &reg.vault_id;
    let token = draft(&data, &root, id, rel, "唯一草稿").unwrap();
    let file = fs::read_dir(data.join("recovery").join(id).join(".随笔.md"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let original_draft = fs::read(&file).unwrap();
    let original = fs::read(&path).unwrap();
    let mut other = decode(&path, &original).unwrap();
    other.vaults[0].path = "content://docs/tree/new".into();
    fs::remove_file(&path).unwrap();
    assert!(register_vault(&data, &root).is_err());
    assert!(!path.exists());
    for replacement in [b"{broken".to_vec(), serde_json::to_vec(&other).unwrap()] {
        fs::write(&path, &replacement).unwrap();
        assert!(draft(&data, &root, id, rel, "新稿").is_err());
        assert!(clear_recovery(&data, &root, id, rel, &token).is_err());
        assert!(rename(&data, &root, id, rel, "新名").is_err());
        assert_eq!(fs::read(&path).unwrap(), replacement);
        assert_eq!(fs::read(&file).unwrap(), original_draft);
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), "原文");
    }
    fs::write(&path, &original).unwrap();
    let reopened = register_vault(&data, &root).unwrap();
    assert_eq!(reopened.device_id, reg.device_id);
    assert_eq!(&reopened.vault_id, id);
    let set = read_recovery(&data, &root, id, rel).unwrap();
    assert_eq!(set.records[0].info.log.content, "唯一草稿");
    assert_eq!(set.records[0].token, token);
    assert_eq!(fs::read(&path).unwrap(), original);
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn readonly_config_allows_known_registrations_but_no_replacement_or_redirect() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let data = temp_dir("readonly");
    let root = temp_dir("vault");
    let original = register_vault(&data, &root).unwrap();
    let path = config_path(&data);
    let bytes = fs::read(&path).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
    assert_eq!(
        register_vault(&data, &root).unwrap().vault_id,
        original.vault_id
    );
    assert!(register_vault(&data, &data).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    let link = root.join("redirect");
    symlink(&data, &link).unwrap();
    assert!(register_vault(&link, &data).is_err());
    assert_eq!(fs::read_link(&link).unwrap(), data);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn chapter_drafts_remain_readable_but_cannot_be_claimed_with_a_temporary_id() {
    use crate::{clear_recovery, read_recovery};
    let data = temp_dir("data");
    let root = temp_dir("chapter");
    let id = register_vault(&data, &root).unwrap().vault_id;
    create_book(&writer(&root).lock().unwrap(), "书").unwrap();
    let rel = "书/正文/章.md";
    fs::write(root.join(rel), "正文").unwrap();
    let token = draft(&data, &root, &id, rel, "章节原稿").unwrap();
    let file = root
        .join("书/.lore/recovery/.章.md")
        .join(format!("{}.json", token.split_once(':').unwrap().0));
    let bytes = fs::read(&file).unwrap();
    let path = config_path(&data);
    let original = fs::read(&path).unwrap();
    fs::write(&path, b"broken").unwrap();
    let set = read_recovery(&data, &root, "local-test", rel).unwrap();
    assert!(!set.warnings.is_empty());
    assert_eq!(set.records[0].info.log.content, "章节原稿");
    assert!(clear_recovery(&data, &root, "local-test", rel, &set.records[0].token).is_err());
    assert!(draft(&data, &root, "local-test", rel, "无法认领").is_err());
    assert_eq!(fs::read(&path).unwrap(), b"broken");
    assert_eq!(fs::read(&file).unwrap(), bytes);
    fs::write(&path, original).unwrap();
    assert_eq!(
        read_recovery(&data, &root, &id, rel).unwrap().records[0].token,
        token
    );
    fs::remove_dir_all(data).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn invalid_tree_keys_cannot_create_or_rewrite_the_registry() {
    let data = temp_dir("invalid-uri");
    let path = config_path(&data);
    for id in [
        ".",
        "..",
        "a/b",
        "%ZZ",
        "id%",
        "a%3",
        "a b",
        "x#y",
        "x?y",
        "a\u{202e}",
        &"a".repeat(4096),
    ] {
        let uri = format!("content://docs/tree/{id}");
        assert!(register_tree_uri(&data, &uri).is_err());
        assert!(!path.exists());
        let mut config = AppConfig::new();
        config.vaults.push(VaultEntry {
            id: "vault-test".into(),
            path: uri,
        });
        let raw = serde_json::to_vec(&config).unwrap();
        fs::write(&path, &raw).unwrap();
        assert!(register_vault(&data, &data).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
        fs::remove_file(&path).unwrap();
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn aliases_and_stale_backups_cannot_detach_a_draft() {
    let data = temp_dir("registry");
    let root = temp_dir("with-draft");
    let path = config_path(&data);
    let known = register_vault(&data, &data).unwrap();
    let backup = fs::read(&path).unwrap();
    let reg = register_vault(&data, &root).unwrap();
    let rel = "work.md";
    fs::write(root.join(rel), "body").unwrap();
    let token = draft(&data, &root, &reg.vault_id, rel, "only draft").unwrap();
    let draft = data
        .join("recovery")
        .join(&reg.vault_id)
        .join(".work.md")
        .join(format!("{}.json", token.split_once(':').unwrap().0));
    let bytes = fs::read(&draft).unwrap();
    let complete = fs::read(&path).unwrap();
    let mut registry = decode(&path, &complete).unwrap();
    let canonical = registry.vaults[1].path.clone();
    for suffix in ["/.", "/", "//", "/../other"] {
        registry.vaults[1].path = format!("{canonical}{suffix}");
        let changed = serde_json::to_vec(&registry).unwrap();
        fs::write(&path, &changed).unwrap();
        assert!(register_vault(&data, &root).is_err());
        assert_eq!(fs::read(&path).unwrap(), changed);
        assert_eq!(fs::read(&draft).unwrap(), bytes);
    }
    #[cfg(unix)]
    {
        let alias = data.join("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        registry.vaults[1].path = alias.to_str().unwrap().to_string();
        let changed = serde_json::to_vec(&registry).unwrap();
        fs::write(&path, &changed).unwrap();
        assert!(
            register_vault(&data, &root)
                .unwrap_err()
                .to_string()
                .contains("另一条路径")
        );
        assert_eq!(fs::read(&path).unwrap(), changed);
        assert_eq!(fs::read(&draft).unwrap(), bytes);
        assert_eq!(fs::read_link(&alias).unwrap(), root);
    }
    fs::write(&path, &backup).unwrap();
    assert_eq!(
        register_vault(&data, &data).unwrap().vault_id,
        known.vault_id
    );
    let err = register_vault(&data, &root).unwrap_err();
    assert!(err.to_string().contains(&reg.vault_id));
    assert_eq!(fs::read(&path).unwrap(), backup);
    assert_eq!(fs::read(&draft).unwrap(), bytes);
    fs::remove_file(&path).unwrap();
    fs::rename(data.join("recovery"), data.join("Recovery")).unwrap();
    if draft.exists() {
        assert!(register_vault(&data, &root).is_err());
        assert!(!path.exists());
        assert_eq!(fs::read(&draft).unwrap(), bytes);
    }
    fs::rename(data.join("Recovery"), data.join("recovery")).unwrap();
    fs::write(&path, &complete).unwrap();
    let restored = register_vault(&data, &root).unwrap();
    assert_eq!(restored.vault_id, reg.vault_id);
    assert_eq!(restored.device_id, reg.device_id);
    let set = crate::read_recovery(&data, &root, &restored.vault_id, rel).unwrap();
    assert_eq!(set.records[0].token, token);
    assert_eq!(set.records[0].info.log.content, "only draft");
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn tree_lookup_never_initializes_or_changes_the_registry() {
    let data = temp_dir("tree-lookup");
    let path = config_path(&data);
    let uri = "content://com.example.documents/tree/primary%3AOne";
    assert!(registered_tree_uri(&data, uri).is_err());
    assert!(!path.exists());
    let first = register_tree_uri(&data, uri).unwrap();
    let before = fs::read(&path).unwrap();
    assert_eq!(
        registered_tree_uri(&data, uri).unwrap().vault_id,
        first.vault_id
    );
    assert!(registered_tree_uri(&data, &uri.replace("One", "Two")).is_err());
    assert!(registered_tree_uri(&data, "/local").is_err());
    assert_eq!(fs::read(path).unwrap(), before);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn registration_and_checked_saves_reject_overlapping_roots_in_both_directions() {
    use crate::{SaveMode, VaultWriter};
    let base = temp_dir("nested");
    let parent = base.join("书库");
    let child = parent.join("资料");
    let sibling = base.join("书库备份");
    fs::create_dir_all(&child).unwrap();
    fs::create_dir_all(&sibling).unwrap();
    let file = child.join("稿.md");
    fs::write(&file, "原稿").unwrap();
    let version = lore_core::read_text_file(&file).unwrap().version();
    for (first, overlap, rel) in [(&parent, &child, "稿.md"), (&child, &parent, "资料/稿.md")] {
        let data = temp_dir("registry");
        let id = register_vault(&data, first).unwrap().vault_id;
        let second = register_vault(&data, &sibling).unwrap().vault_id;
        assert_ne!(id, second);
        let config = config_path(&data);
        let bytes = fs::read(&config).unwrap();
        assert!(register_vault(&data, overlap).is_err());
        #[cfg(unix)]
        {
            let alias = data.join("alias");
            std::os::unix::fs::symlink(overlap, &alias).unwrap();
            assert!(register_vault(&data, &alias).is_err());
        }
        for wrong in ["local-fallback", id.as_str()] {
            let writer = VaultWriter::new(&data, overlap, wrong, &[]);
            assert!(
                writer
                    .save_content(rel, "改写", SaveMode::Checked(version.clone()))
                    .is_err()
            );
        }
        assert_eq!(fs::read(&config).unwrap(), bytes);
        assert_eq!(fs::read_to_string(&file).unwrap(), "原稿");
        fs::remove_dir_all(data).unwrap();
    }
    fs::remove_dir_all(base).unwrap();
}
