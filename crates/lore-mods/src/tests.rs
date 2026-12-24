use super::*;
use crate::scan::compare_semver;
use std::cmp::Ordering;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "lore-mods-test-{tag}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn syncs_bundled_mods_and_lists_them_from_app_data() {
    let bundled = temp_dir("bundled");
    let mods = temp_dir("mods");
    let package = bundled.join("word-count");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/index.js"), "script v1").unwrap();

    sync_bundled_mods(&bundled, &mods).unwrap();
    let entries = collect_mods(&mods).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, "@loreapp/mod-word-count");
    assert_eq!(entries[0].version, "0.1.0");
    assert!(entries[0].official);
    assert_eq!(
        read_mod_file(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
        "script v1"
    );

    // Re-sync overwrites changed bundled content and leaves installed Mods alone.
    std::fs::write(package.join("dist/index.js"), "script v2").unwrap();
    let installed = mods.join("community").join("1.0.0");
    std::fs::create_dir_all(&installed).unwrap();
    std::fs::write(
        installed.join("package.json"),
        r#"{"name":"community","version":"1.0.0"}"#,
    )
    .unwrap();
    sync_bundled_mods(&bundled, &mods).unwrap();
    let entries = collect_mods(&mods).unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|entry| (entry.id.as_str(), entry.official))
            .collect::<Vec<_>>(),
        vec![("@loreapp/mod-word-count", true), ("community", false)]
    );
    assert_eq!(
        read_mod_file(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
        "script v2"
    );

    std::fs::remove_dir_all(bundled).unwrap();
    std::fs::remove_dir_all(mods).unwrap();
}

#[test]
fn syncs_embedded_bundled_mods_for_mobile_shells() {
    let mods = temp_dir("embedded");
    let packages: &[EmbeddedModPackage<'_>] = &[(
        "word-count",
        &[
            (
                "package.json",
                br#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
            ),
            ("dist/index.js", b"script embedded"),
        ],
    )];
    sync_embedded_bundled_mods(&mods, packages).unwrap();
    let entries = collect_mods(&mods).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(entries[0].official);
    assert_eq!(
        read_mod_file(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
        "script embedded"
    );
    // Re-syncing unchanged content is a no-op.
    sync_embedded_bundled_mods(&mods, packages).unwrap();
    std::fs::remove_dir_all(mods).unwrap();
}

#[test]
fn rejects_mod_file_paths_outside_the_mods_directory() {
    let mods = temp_dir("mod-path");
    let mod_dir = mods.join("community").join("1.0.0");
    std::fs::create_dir_all(&mod_dir).unwrap();
    std::fs::write(mod_dir.join("index.js"), "ok").unwrap();
    assert!(read_mod_file(&mods, "community", "1.0.0", "index.js").is_ok());
    assert!(read_mod_file(&mods, "community", "1.0.0", "../1.0.0/index.js").is_err());
    assert!(read_mod_file(&mods, "community", "1.0.0", "/etc/passwd").is_err());
    assert!(read_mod_file(&mods, "../outside", "1.0.0", "index.js").is_err());

    #[cfg(unix)]
    {
        let outside = temp_dir("mod-outside");
        std::fs::write(outside.join("secret.js"), "outside").unwrap();
        std::os::unix::fs::symlink(&outside, mod_dir.join("linked")).unwrap();
        let err = read_mod_file(&mods, "community", "1.0.0", "linked/secret.js").unwrap_err();
        assert_eq!(err.code(), "invalid-path");
        std::fs::remove_dir_all(outside).unwrap();
    }
    std::fs::remove_dir_all(mods).unwrap();
}

#[test]
fn prunes_stale_official_versions_and_keeps_highest_semver() {
    let bundled = temp_dir("prune-bundled");
    let mods = temp_dir("prune-mods");
    let package = bundled.join("word-count");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/index.js"), "v1").unwrap();
    sync_bundled_mods(&bundled, &mods).unwrap();
    assert!(
        !mods
            .join("@loreapp/mod-word-count/0.1.0/.official")
            .exists()
    );

    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@loreapp/mod-word-count","version":"0.2.0"}"#,
    )
    .unwrap();
    sync_bundled_mods(&bundled, &mods).unwrap();
    let entries = collect_mods(&mods).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].version, "0.2.0");
    assert!(!mods.join("@loreapp/mod-word-count/0.1.0").exists());

    // Multiple installed versions under a third-party id: semver, not string order.
    for (version, body) in [("1.9.0", "old"), ("1.10.0", "new")] {
        let dir = mods.join("community").join(version);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("package.json"),
            format!(r#"{{"name":"community","version":"{version}"}}"#),
        )
        .unwrap();
        std::fs::write(dir.join("index.js"), body).unwrap();
    }
    let entries = collect_mods(&mods).unwrap();
    let community = entries
        .iter()
        .find(|entry| entry.id == "community")
        .unwrap();
    assert_eq!(community.version, "1.10.0");
    assert!(!community.official);
    assert_eq!(compare_semver("1.10.0", "1.9.0"), Ordering::Greater);
    assert_eq!(compare_semver("0.1.0", "0.1.0-beta.1"), Ordering::Greater);

    std::fs::remove_dir_all(bundled).unwrap();
    std::fs::remove_dir_all(mods).unwrap();
}

#[test]
fn ignores_forged_official_markers_and_broken_entries() {
    let mods = temp_dir("spoof");
    let forged = mods.join("community").join("1.0.0");
    std::fs::create_dir_all(&forged).unwrap();
    std::fs::write(
        forged.join("package.json"),
        r#"{"name":"community","version":"1.0.0"}"#,
    )
    .unwrap();
    std::fs::write(forged.join(".official"), "1").unwrap();
    let broken = mods.join("broken").join("1.0.0");
    std::fs::create_dir_all(&broken).unwrap();
    std::fs::write(broken.join("package.json"), b"\xff\xfe").unwrap();

    let entries = collect_mods(&mods).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, "community");
    assert!(!entries[0].official);
    std::fs::remove_dir_all(mods).unwrap();
}

#[test]
fn refresh_prefers_bundled_directory_and_falls_back_to_embedded() {
    let missing = temp_dir("missing-bundled");
    std::fs::remove_dir_all(&missing).unwrap();
    let mods = temp_dir("refresh");
    let embedded: &[EmbeddedModPackage<'_>] = &[(
        "word-count",
        &[
            (
                "package.json",
                br#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
            ),
            ("dist/index.js", b"embedded"),
        ],
    )];
    refresh_bundled_mods(Some(&missing), &mods, embedded).unwrap();
    assert_eq!(
        read_mod_file(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
        "embedded"
    );

    let bundled = temp_dir("present-bundled");
    let package = bundled.join("word-count");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@loreapp/mod-word-count","version":"0.1.0"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/index.js"), "bundled").unwrap();
    refresh_bundled_mods(Some(&bundled), &mods, embedded).unwrap();
    assert_eq!(
        read_mod_file(&mods, "@loreapp/mod-word-count", "0.1.0", "dist/index.js").unwrap(),
        "bundled"
    );

    std::fs::remove_dir_all(bundled).unwrap();
    std::fs::remove_dir_all(mods).unwrap();
}
