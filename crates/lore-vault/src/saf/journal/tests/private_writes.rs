use super::*;

#[test]
fn failed_private_writes_and_failed_verification_do_not_publish_a_prefix() {
    let (data, journal) = fixture();
    journal.write("完整草稿").unwrap();
    let path = journal.dir.join("draft.lore");
    let before = fs::read(&path).unwrap();
    let failed = publish_private::<()>(
        &path,
        true,
        |out| {
            out.write_all(b"partial").map_err(io)?;
            out.flush().map_err(io)?;
            Err(io("模拟写到一半空间不足"))
        },
        |_| panic!("incomplete write"),
    );
    assert!(failed.is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let copy = journal.dir.join("pending.lore");
    assert!(
        publish_private::<()>(
            &copy,
            false,
            |out| out.write_all(b"invalid").map_err(io),
            |_| Err(io("回读不符"))
        )
        .is_err()
    );
    assert!(!copy.exists());
    assert_eq!(fs::read_dir(journal.dir).unwrap().count(), 1);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn private_publication_keeps_changed_or_substituted_stages_and_the_old_record() {
    for replace in [true, false] {
        for substitute in [true, false] {
            let (data, journal) = fixture();
            journal.write("完整草稿").unwrap();
            let draft = journal.dir.join("draft.lore");
            let before = fs::read(&draft).unwrap();
            let target = if replace {
                draft.clone()
            } else {
                journal.dir.join("pending.lore")
            };
            let mut staging = PathBuf::new();
            let foreign = if substitute { "新稿" } else { "异稿" };
            let result = publish_private(
                &target,
                replace,
                |w| w.write_all("新稿".as_bytes()).map_err(io),
                |tmp| {
                    staging = tmp.to_owned();
                    if substitute {
                        fs::rename(tmp, tmp.with_extension("original")).unwrap();
                    }
                    fs::write(tmp, foreign).unwrap();
                    Ok(())
                },
            );
            assert_eq!(result.unwrap_err().code, "io");
            assert_eq!(fs::read_to_string(staging).unwrap(), foreign);
            assert_eq!(fs::read(draft).unwrap(), before);
            if !replace {
                assert!(!target.exists());
            }
            fs::remove_dir_all(data).unwrap();
        }
    }
}

#[test]
fn private_publication_cannot_replace_a_late_arrival_during_verification() {
    let (data, journal) = fixture();
    journal.write("原始记录").unwrap();
    let target = journal.dir.join("draft.lore");
    let original = fs::read(&target).unwrap();
    let result = publish_private(
        &target,
        true,
        |w| w.write_all("待保存".as_bytes()).map_err(io),
        |_| {
            fs::rename(&target, journal.dir.join("before.lore")).unwrap();
            fs::write(&target, &original).unwrap();
            Ok(())
        },
    );
    assert_eq!(result.unwrap_err().code, "io");
    assert_eq!(fs::read(&target).unwrap(), original);
    assert_eq!(fs::read(journal.dir.join("before.lore")).unwrap(), original);
    fs::remove_dir_all(data).unwrap();
}
