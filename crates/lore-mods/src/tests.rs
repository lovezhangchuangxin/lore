use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const ID: &str = "@loreapp/mod-sample";
const ENTRY: &str = "dist/index.js";

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "lore-mods-{}-{nanos}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn write(path: &Path, bytes: impl AsRef<[u8]>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}
fn package(dir: &Path, id: &str, version: &str, script: &str) {
    let manifest = serde_json::json!({"name":id,"version":version,"lore":{"mod":{}}});
    write(&dir.join("package.json"), manifest.to_string());
    write(&dir.join(ENTRY), script);
}

fn embedded(workspace: &Path) -> OfficialMods {
    let bundle = OfficialMods::from_workspace(workspace).unwrap();
    let bytes = serde_json::to_vec(&bundle).unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[test]
fn update_hot_reload_and_retirement_leave_all_mixed_directory_bytes_in_place() {
    let temp = Temp::new();
    let data = temp.0.join("app");
    let old = data.join("mods");
    let workspace = temp.0.join("build");
    let src = workspace.join("sample");
    let registry = old.join(".official.json");
    let originals = [
        old.join(ID).join("notes/only-copy.txt"),
        old.join("other-mod/notes/only-copy.txt"),
        old.join(ID).join("0.1.0/dist/index.js"),
        old.join(ID).join("0.2.0/.official"),
        old.join(ID).join("9.0.0/user.bin"),
        old.join(".official.json.tmp-123"),
        old.join("retired/0.0.1/private/file"),
        data.join("mod-data/sample/drafts.md"),
    ];
    for (i, file) in originals.iter().enumerate() {
        write(file, [0xff, i as u8]);
    }
    package(
        &old.join("retired/0.0.1"),
        "retired",
        "0.0.1",
        "should not execute",
    );
    let check_originals = || {
        for (i, file) in originals.iter().enumerate() {
            assert_eq!(fs::read(file).unwrap(), [0xff, i as u8]);
        }
        assert_eq!(
            fs::read(old.join("retired/0.0.1/dist/index.js")).unwrap(),
            b"should not execute"
        );
        assert!(!data.join("installed-mods").exists());
    };
    for raw in [
        None,
        Some(&b"{broken\xff"[..]),
        Some(br#"{"retired":"0.0.1","@loreapp/mod-sample":"0.1.0"}"#),
        Some(br#"{"version":99}"#),
    ] {
        if let Some(bytes) = raw {
            write(&registry, bytes);
        }
        for (version, script) in [
            ("0.1.0", "one"),
            ("0.1.0", "reloaded"),
            ("0.2.0", "updated"),
        ] {
            package(&src, ID, version, script);
            for bundle in [
                OfficialMods::from_workspace(&workspace).unwrap(),
                embedded(&workspace),
            ] {
                let cat = collect_mods(Some(&data), &bundle);
                assert_eq!(cat.entries.len(), 1);
                assert!(cat.entries[0].official);
                assert!(cat.warnings[0].contains("旧 Mod 目录"));
                assert_eq!(
                    read_mod_file(Some(&data), &bundle, ID, version, ENTRY, true).unwrap(),
                    script
                );
                check_originals();
            }
        }
        fs::remove_dir_all(&src).unwrap();
        let empty = embedded(&workspace);
        assert!(collect_mods(Some(&data), &empty).entries.is_empty());
        assert!(read_mod_file(Some(&data), &empty, ID, "0.2.0", ENTRY, true).is_err());
        assert_eq!(fs::read(&registry).ok().as_deref(), raw);
        check_originals();
    }
}

#[test]
fn installed_versions_are_read_only_and_never_substitute_for_a_listed_official_package() {
    let temp = Temp::new();
    let data = &temp.0;
    let root = data.join("installed-mods");
    let workspace = data.join("build");
    package(&workspace.join("sample"), ID, "0.1.0", "official");
    let bundle = embedded(&workspace);
    for (name, version) in [
        (ID, "0.1.0"),
        (ID, "99.0.0"),
        ("community", "1.9.0"),
        ("community", "1.10.0"),
        ("community", "1.10.0-beta.1"),
    ] {
        let dir = root.join(name).join(version);
        package(&dir, name, version, "personal");
        write(&dir.join(".official"), "forged");
    }
    let custom = root.join("community/1.10.0");
    let unknown = root.join(ID).join("notes/only-copy.txt");
    write(&unknown, "原件");
    write(&root.join(".official.json"), br#"{"community":"1.10.0"}"#);
    write(&root.join("community/2.0.0/package.json"), [0xff, 0]);
    package(&root.join("community/3.0.0"), "other", "3.0.0", "wrong");
    let cat = collect_mods(Some(data), &bundle);
    assert!(!cat.warnings.is_empty());
    assert_eq!(
        cat.entries
            .iter()
            .map(|e| (e.id.as_str(), e.version.as_str(), e.official))
            .collect::<Vec<_>>(),
        [
            (ID, "0.1.0", true),
            ("community", "1.10.0", false),
            ("community", "1.10.0-beta.1", false),
            ("community", "1.9.0", false)
        ]
    );
    assert_eq!(
        read_mod_file(Some(data), &bundle, ID, "0.1.0", ENTRY, true).unwrap(),
        "official"
    );
    assert_eq!(
        read_mod_file(Some(data), &bundle, "community", "1.10.0", ENTRY, false).unwrap(),
        "personal"
    );
    assert!(read_mod_file(Some(data), &bundle, ID, "0.1.0", ENTRY, false).is_err());
    assert!(
        read_mod_file(
            Some(data),
            &OfficialMods::default(),
            ID,
            "0.1.0",
            ENTRY,
            true
        )
        .is_err()
    );
    assert!(read_mod_file(Some(data), &bundle, "community", "1.10.0", ENTRY, true).is_err());
    for path in [
        "../package.json",
        "/etc/passwd",
        ".official",
        "dist//index.js",
    ] {
        assert!(read_mod_file(Some(data), &bundle, "community", "1.10.0", path, false).is_err());
    }
    let changed = b"{changed externally";
    fs::write(custom.join("package.json"), changed).unwrap();
    assert!(read_mod_file(Some(data), &bundle, "community", "1.10.0", ENTRY, false).is_err());
    assert_eq!(fs::read(custom.join("package.json")).unwrap(), changed);
    assert_eq!(
        fs::read(root.join(ID).join("0.1.0/dist/index.js")).unwrap(),
        b"personal"
    );
    assert_eq!(fs::read(custom.join(".official")).unwrap(), b"forged");
    assert_eq!(
        fs::read(root.join("community/2.0.0/package.json")).unwrap(),
        [0xff, 0]
    );
    assert_eq!(fs::read_to_string(unknown).unwrap(), "原件");
}

#[test]
fn incomplete_duplicate_or_unsafe_build_does_not_mutate_a_published_bundle() {
    let temp = Temp::new();
    let workspace = temp.0.join("build");
    let src = workspace.join("sample");
    let data = temp.0.join("app");
    package(&src, ID, "0.1.0", "original");
    write(&src.join("dist/notes/only-copy.txt"), "private");
    let snapshot = embedded(&workspace);
    assert!(
        !serde_json::to_string(&snapshot)
            .unwrap()
            .contains("private")
    );
    fs::remove_file(src.join(ENTRY)).unwrap();
    assert!(OfficialMods::from_workspace(&workspace).is_err());
    package(&src, ID, "0.1.0", "updated");
    package(&workspace.join("duplicate"), ID, "0.2.0", "duplicate");
    assert!(OfficialMods::from_workspace(&workspace).is_err());
    fs::remove_dir_all(workspace.join("duplicate")).unwrap();
    for path in [
        "../private",
        "dist/../../private",
        "dist//index.js",
        "dist\\index.js",
        "/outside",
    ] {
        let manifest =
            serde_json::json!({"name":ID,"version":"0.1.0","lore":{"mod":{"entry":path}}});
        write(&src.join("package.json"), manifest.to_string());
        assert!(OfficialMods::from_workspace(&workspace).is_err());
    }
    assert_eq!(
        read_mod_file(Some(&data), &snapshot, ID, "0.1.0", ENTRY, true).unwrap(),
        "original"
    );
    assert!(!data.exists());
    assert_eq!(
        fs::read(src.join("dist/notes/only-copy.txt")).unwrap(),
        b"private"
    );
}

#[cfg(unix)]
#[test]
fn symlinks_at_each_level_and_unwritable_old_directories_are_inert() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let temp = Temp::new();
    let data = &temp.0;
    let root = data.join("installed-mods");
    let pkg = root.join(ID).join("0.1.0");
    package(&pkg, ID, "0.1.0", "external");
    let empty = OfficialMods::default();
    let redirect = data.join("redirect");
    symlink(data, &redirect).unwrap();
    let catalog = collect_mods(Some(&redirect), &empty);
    assert!(catalog.entries.is_empty() && !catalog.warnings.is_empty());
    assert!(read_mod_file(Some(&redirect), &empty, ID, "0.1.0", ENTRY, false).is_err());
    for rel in [
        "installed-mods",
        "installed-mods/@loreapp",
        "installed-mods/@loreapp/mod-sample",
        "installed-mods/@loreapp/mod-sample/0.1.0",
        "installed-mods/@loreapp/mod-sample/0.1.0/package.json",
        "installed-mods/@loreapp/mod-sample/0.1.0/dist",
        "installed-mods/@loreapp/mod-sample/0.1.0/dist/index.js",
    ] {
        let link = data.join(rel);
        let outside = data.join("outside");
        fs::rename(&link, &outside).unwrap();
        symlink(&outside, &link).unwrap();
        let cat = collect_mods(Some(data), &empty);
        assert!(!cat.warnings.is_empty() && cat.entries.is_empty());
        assert!(read_mod_file(Some(data), &empty, ID, "0.1.0", ENTRY, false).is_err());
        assert_eq!(fs::read_link(&link).unwrap(), outside);
        fs::remove_file(&link).unwrap();
        fs::rename(outside, link).unwrap();
        assert_eq!(fs::read(pkg.join(ENTRY)).unwrap(), b"external");
    }
    let build = data.join("build");
    fs::create_dir(&build).unwrap();
    symlink(&pkg, build.join("sample")).unwrap();
    assert!(OfficialMods::from_workspace(&build).is_err());
    let old = data.join("mods");
    fs::create_dir(&old).unwrap();
    symlink(&root, old.join("@loreapp")).unwrap();
    symlink(data.join("absent"), old.join(".official.json")).unwrap();
    fs::set_permissions(&old, fs::Permissions::from_mode(0o555)).unwrap();
    let cat = collect_mods(Some(data), &empty);
    fs::set_permissions(&old, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(cat.entries.len(), 1);
    assert!(!cat.entries[0].official);
    assert_eq!(fs::read_link(old.join("@loreapp")).unwrap(), root);
    assert_eq!(
        fs::read_link(old.join(".official.json")).unwrap(),
        data.join("absent")
    );
    assert!(!data.join("absent").exists());
    assert_eq!(fs::read(pkg.join(ENTRY)).unwrap(), b"external");
}

#[test]
fn ignored_build_remnants_do_not_restore_or_block_retired_packages() {
    let temp = Temp::new();
    let workspace = &temp.0;
    package(&workspace.join("sample"), ID, "1.0.0", "live");
    let retired = workspace.join("retired");
    package(&retired, "old", "1.0.0", "retired");
    let manifest = retired.join("package.json");
    fs::remove_file(&manifest).unwrap();
    let note = retired.join("notes/only-copy.txt");
    write(&note, b"private");
    let bundle = embedded(workspace);
    let catalog = collect_mods(None, &bundle);
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].id, ID);
    assert_eq!(
        read_mod_file(None, &bundle, ID, "1.0.0", ENTRY, true).unwrap(),
        "live"
    );
    assert_eq!(fs::read(retired.join(ENTRY)).unwrap(), b"retired");
    assert_eq!(fs::read(note).unwrap(), b"private");
    fs::write(&manifest, b"{broken").unwrap();
    assert!(OfficialMods::from_workspace(workspace).is_err());
    assert_eq!(fs::read(manifest).unwrap(), b"{broken");
}

#[test]
fn unreadable_or_empty_scripts_do_not_mask_a_working_version() {
    let temp = Temp::new();
    let root = temp.0.join("installed-mods/community");
    package(&root.join("1.0.0"), "community", "1.0.0", "ready");
    let invalid = [
        ("2.0.0", b"".as_slice()),
        ("3.0.0", b" \n"),
        ("4.0.0", b"\xff"),
    ];
    for (version, bytes) in invalid {
        let dir = root.join(version);
        package(&dir, "community", version, "incomplete");
        write(&dir.join(ENTRY), bytes);
    }
    let bundled = OfficialMods::default();
    let catalog = collect_mods(Some(&temp.0), &bundled);
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].version, "1.0.0");
    assert_eq!(
        read_mod_file(Some(&temp.0), &bundled, "community", "1.0.0", ENTRY, false).unwrap(),
        "ready"
    );
    for (version, bytes) in invalid {
        assert!(catalog.warnings.iter().any(|w| w.contains(version)));
        assert_eq!(fs::read(root.join(version).join(ENTRY)).unwrap(), bytes);
    }
}

#[cfg(unix)]
#[test]
fn official_scripts_remain_available_without_access_to_app_data() {
    use std::os::unix::fs::PermissionsExt;
    let temp = Temp::new();
    let workspace = temp.0.join("workspace");
    package(&workspace.join("sample"), ID, "1.0.0", "official");
    let bundle = embedded(&workspace);
    let data = temp.0.join("app");
    let file = data.join("installed-mods/notes/only-copy.txt");
    write(&file, b"private");
    fs::set_permissions(&data, fs::Permissions::from_mode(0o000)).unwrap();
    let catalog = collect_mods(Some(&data), &bundle);
    let denied = fs::symlink_metadata(&file).is_err();
    fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
    if denied {
        assert!(!catalog.warnings.is_empty());
    }
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(catalog.entries[0].id, ID);
    let missing = collect_mods(None, &bundle);
    assert!(!missing.warnings.is_empty());
    assert_eq!(missing.entries.len(), 1);
    assert_eq!(
        read_mod_file(None, &bundle, ID, "1.0.0", ENTRY, true).unwrap(),
        "official"
    );
    assert!(read_mod_file(None, &bundle, "community", "1.0.0", ENTRY, false).is_err());
    assert_eq!(fs::read(file).unwrap(), b"private");
}
