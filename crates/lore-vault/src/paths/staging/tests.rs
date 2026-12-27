use super::*;
use crate::{scan_vault, test_support::temp_vault};

#[test]
fn clean_only_an_unchanged_stage_on_a_publication_or_build_error() {
    for fail_early in [true, false] {
        let root = temp_vault("clean-staging");
        let target = root.join("原稿");
        let result = staged(
            &target,
            |stage| {
                let path = stage.root().join("正文");
                stage.directory(&path)?;
                stage.write(&path.join("章.md"), "原文")?;
                if fail_early {
                    return Err(VaultError::Conflict("构建失败".into()));
                }
                Ok(())
            },
            || {
                // A competing writer wins the destination after the initial check.
                fs::write(&target, "另一个用户的文件")?;
                Ok(())
            },
        );
        assert!(result.is_err());
        assert_eq!(
            fs::read_dir(&root).unwrap().count(),
            usize::from(!fail_early)
        );
        if !fail_early {
            assert_eq!(fs::read_to_string(&target).unwrap(), "另一个用户的文件");
        }
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn a_changed_stage_is_neither_published_nor_recursively_erased() {
    for kind in ["append", "replace", "edit", "build-fault", "touch"] {
        let root = temp_vault("changed-staging");
        let target = root.join("新书");
        let result = staged(
            &target,
            |stage| {
                let file = stage.root().join("原稿.md");
                stage.write(&file, "已准备")?;
                if kind == "build-fault" {
                    fs::write(stage.root().join("第三方.txt"), "未同步")?;
                    return Err(VaultError::Conflict("构建失败".into()));
                }
                Ok(())
            },
            || {
                let stage = fs::read_dir(&root)?.next().unwrap()?.path();
                let file = stage.join("原稿.md");
                match kind {
                    "append" => fs::write(stage.join("第三方.txt"), "未同步")?,
                    "touch" => fs::File::options().write(true).open(&file)?.set_modified(
                        std::time::SystemTime::now() + std::time::Duration::from_secs(120),
                    )?,
                    "replace" => {
                        fs::rename(&file, root.join("备份.md"))?;
                        fs::write(&file, "外部替换")?;
                    }
                    _ => fs::write(&file, "新内容")?,
                }
                Ok(())
            },
        );
        let error = result.unwrap_err().to_string();
        assert!(!target.exists());
        let scan = scan_vault(&root).unwrap();
        assert_eq!(scan.notices.len(), 1);
        let rel = &scan.notices[0].rel_path;
        assert!(error.contains(rel), "{kind}: {error}");
        let stage = root.join(rel);
        let body = fs::read_to_string(stage.join("原稿.md")).unwrap();
        match kind {
            "edit" => assert_eq!(body, "新内容"),
            "touch" => assert_eq!(body, "已准备"),
            "replace" => {
                assert_eq!(body, "外部替换");
                assert_eq!(fs::read_to_string(root.join("备份.md")).unwrap(), "已准备");
            }
            _ => {
                assert_eq!(body, "已准备");
                assert_eq!(
                    fs::read_to_string(stage.join("第三方.txt")).unwrap(),
                    "未同步"
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn never_follow_a_replaced_stage_ancestor_or_write_to_a_sibling() {
    let root = temp_vault("redirected-staging");
    let target = root.join("新书");
    let outside = root.join("外部");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("已有.md"), "保留").unwrap();
    let result = staged(
        &target,
        |stage| {
            assert!(stage.write(&root.join("越界.md"), "拒绝").is_err());
            let directory = stage.root().join("正文");
            stage.directory(&directory)?;
            fs::remove_dir(&directory)?;
            std::os::unix::fs::symlink(&outside, &directory)?;
            stage.write(&directory.join("误写.md"), "拒绝")
        },
        || Ok(()),
    );
    assert!(result.unwrap_err().to_string().contains(".lore-staging-"));
    assert!(!target.exists());
    assert!(!root.join("越界.md").exists());
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
    assert_eq!(fs::read_to_string(outside.join("已有.md")).unwrap(), "保留");
    fs::remove_dir_all(root).unwrap();
}
