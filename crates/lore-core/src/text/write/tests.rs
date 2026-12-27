use super::*;
use crate::text::disk_version;

fn sample() -> std::path::PathBuf {
    let root = std::env::temp_dir().join(temp_name("lore-staging-test-"));
    fs::create_dir(&root).unwrap();
    root.join("稿.md")
}

#[test]
fn a_failure_after_exclusive_create_is_unconfirmed() {
    let path = sample();
    fs::File::create_new(&path).unwrap();
    let mut readonly = fs::File::open(&path).unwrap();
    let err = finish_exclusive(
        &mut readonly,
        b"late error",
        sha256_hex(b"late error"),
        &path,
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "unconfirmed");
    assert_eq!(fs::read(&path).unwrap(), b"");
    assert_eq!(
        write_text_new(&path, "retry").unwrap_err().code(),
        "already-exists"
    );
    fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn checks_raw_bytes_after_staging_even_when_decoded_text_and_mtime_match() {
    let path = sample();
    fs::write(&path, "正文\n").unwrap();
    let version = disk_version(&path).unwrap();
    let result = write_with(
        &path,
        "本地".as_bytes(),
        Some(&version),
        |_| {
            fs::write(&path, "正文\r\n").unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(
                    UNIX_EPOCH + std::time::Duration::from_millis(version.mtime_ms as u64),
                )
                .unwrap();
        },
        |_| {},
    );
    assert!(matches!(result, Err(CoreError::Conflict { .. })));
    assert_eq!(fs::read_to_string(&path).unwrap(), "正文\r\n");
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn never_publishes_or_unlinks_tampered_or_replaced_staging_files() {
    for create in [false, true] {
        for replace in [false, true] {
            let path = sample();
            let old = (!create).then(|| {
                fs::write(&path, "原稿").unwrap();
                disk_version(&path).unwrap()
            });
            let mut staged = std::path::PathBuf::new();
            let foreign = if replace { "定稿" } else { "错稿" };
            let result = write_with(
                &path,
                "定稿".as_bytes(),
                old.as_ref(),
                |tmp| {
                    staged = tmp.to_owned();
                    let modified = fs::metadata(tmp).unwrap().modified().unwrap();
                    if replace {
                        fs::rename(tmp, tmp.with_extension("prior")).unwrap();
                    }
                    fs::write(tmp, foreign).unwrap();
                    fs::File::options()
                        .write(true)
                        .open(tmp)
                        .unwrap()
                        .set_modified(modified)
                        .unwrap();
                },
                |_| panic!("未核验的暂存文件不能发布"),
            );
            assert_eq!(result.unwrap_err().code(), "io");
            assert_eq!(fs::read_to_string(&staged).unwrap(), foreign);
            if create {
                assert!(!path.exists());
            } else {
                assert_eq!(disk_version(&path).unwrap(), old.unwrap());
            }
            fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }
    }
}

#[test]
fn post_publish_changes_never_receive_success_or_erase_external_bytes() {
    for mode in ["replace", "link", "exclusive"] {
        let path = sample();
        let tamper = |published: &Path| fs::write(published, "外部改写").unwrap();
        let bytes = "提交".as_bytes();
        let result = if mode == "exclusive" {
            let mut file = fs::File::create_new(&path).unwrap();
            finish_exclusive(&mut file, bytes, sha256_hex(bytes), &path, tamper)
        } else {
            let old = (mode == "replace").then(|| {
                fs::write(&path, "原稿").unwrap();
                disk_version(&path).unwrap()
            });
            write_with(&path, bytes, old.as_ref(), |_| {}, tamper)
        };
        assert_eq!(result.unwrap_err().code(), "unconfirmed");
        assert_eq!(fs::read_to_string(&path).unwrap(), "外部改写");
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
