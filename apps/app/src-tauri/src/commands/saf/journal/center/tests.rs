use super::super::{portable::Slot, tests::fixture};
use super::*;

fn archive_fixture() -> (PathBuf, String, PathBuf) {
    let (data, j) = fixture();
    let prior = j.write("早期").unwrap();
    j.persist(
        "pending.lore",
        "正文",
        Some(vec![0xff, 0xfe, 0x61, 0, 13, 0, 10, 0]),
        Some(prior),
    )
    .unwrap();
    j.clear().unwrap();
    let mut inv = list(&data, 0, "").unwrap();
    assert_eq!(inv.total_entries, 1);
    let id = inv.entries.pop().unwrap().id;
    let path = selected(&data, &id).unwrap().path;
    (data, id, path)
}

#[test]
fn pages_are_stable_metadata_only_and_filter_before_slicing() {
    let (data, id, path) = archive_fixture();
    let r = selected(&data, &id).unwrap();
    let imports = data.join("saf-imports");
    fs::create_dir(&imports).unwrap();
    for i in 0..319 {
        let to = format!("书/正文/CH{i:03}.md");
        let dest = imports.join(format!("{}.lore", r.migrated_digest(&to).unwrap()));
        r.migrate(&to, &dest).unwrap();
    }
    let mut ids = std::collections::HashSet::new();
    for offset in (0..320).step_by(30) {
        let inv = list(&data, offset, "").unwrap();
        assert_eq!(inv.total_entries, 320);
        assert_eq!(inv.entries.len(), (320 - offset).min(30));
        assert_eq!(inv.archive_bytes, fs::metadata(&path).unwrap().len());
        assert_eq!(inv.total_bytes, inv.archive_bytes + inv.imported_bytes);
        assert!(!serde_json::to_string(&inv).unwrap().contains("早期"));
        for item in inv.entries {
            assert!(ids.insert(item.id));
        }
    }
    assert_eq!(list(&data, 0, " ch31 ").unwrap().total_entries, 9);
    assert!(list(&data, 320, "").unwrap().entries.is_empty());
    assert_eq!(fs::read_dir(imports).unwrap().count(), 319);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn exact_original_bytes_are_available_offline_and_only_selected_part_is_decoded() {
    let (data, id, path) = archive_fixture();
    let r = selected(&data, &id).unwrap();
    let before = inspect(&r, Version::Before).unwrap();
    assert!(before.bom && !before.lossy);
    assert_eq!(before.content, "a\n");
    assert_eq!(
        r.bytes(Version::Before).unwrap(),
        [255, 254, 97, 0, 13, 0, 10, 0]
    );
    assert_eq!(
        r.versions(),
        [Version::Draft, Version::Before, Version::Prior]
    );
    assert!(inspect(&r, Version::Raw).is_err());
    let original = fs::read(&path).unwrap();
    for (from_end, version) in [
        (1, Version::Prior),
        (7, Version::Before),
        (15, Version::Draft),
    ] {
        let mut bytes = original.clone();
        bytes[original.len() - from_end] ^= 1;
        fs::write(&path, &bytes).unwrap();
        assert_eq!(
            list(&data, 0, "").unwrap().entries[0].integrity,
            Some("structure")
        );
        assert!(inspect(&r, version).is_err());
        if version != Version::Draft {
            assert_eq!(inspect(&r, Version::Draft).unwrap().content, "正文");
        }
        assert!(backup(&data, &id, &Slot::new(&data, LIMIT).unwrap()).is_err());
        let mut raw = vec![];
        export_raw(&data, &id, &mut raw).unwrap();
        assert_eq!(raw, bytes);
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn malformed_envelopes_never_become_a_trusted_selection() {
    let (data, id, path) = archive_fixture();
    let raw = fs::read(&path).unwrap();
    let end = 44 + u32::from_le_bytes(raw[8..12].try_into().unwrap()) as usize;
    let header = std::str::from_utf8(&raw[44..end]).unwrap();
    let mut cases = vec![
        raw[..43].to_vec(),
        raw[..raw.len() - 1].to_vec(),
        [raw.as_slice(), b"!"].concat(),
    ];
    for index in [0, 7, 11, 12, 45] {
        let mut invalid = raw.clone();
        invalid[index] ^= 1;
        cases.push(invalid);
    }
    use sha2::{Digest, Sha256};
    for h in [
        format!(" {header}"),
        format!("{{\"kind\":\"chapter\",{}", &header[1..]),
        format!("{{\"more\":1,{}", &header[1..]),
        header.replace("一.md", "../一.md"),
        header.replace("content://", "file://"),
        header.replace("\"length\":6", "\"length\":16777217"),
        "[]".into(),
    ] {
        assert_ne!(header, h);
        cases.push(
            [
                &raw[..8],
                &(h.len() as u32).to_le_bytes(),
                &Sha256::digest(h.as_bytes()),
                h.as_bytes(),
                &raw[end..],
            ]
            .concat(),
        );
    }
    for invalid in cases {
        fs::write(&path, &invalid).unwrap();
        assert!(Record::open(&path).is_err());
        assert!(selected(&data, &id).is_err());
        let bad = list(&data, 0, "").unwrap().entries.pop().unwrap();
        assert_eq!(bad.source, "damaged");
        let mut bytes = vec![];
        export_raw(&data, &bad.id, &mut bytes).unwrap();
        assert_eq!(bytes, invalid);
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn old_active_and_interrupted_publication_survive_edits_and_cannot_be_used_as_paths() {
    let (data, j) = fixture();
    j.write("原件").unwrap();
    for name in ["draft.json", "pending.json", ".saf-1-2.tmp"] {
        fs::write(j.dir.join(name), b"old").unwrap();
    }
    assert!(j.write("new").is_err());
    assert!(j.clear().is_err());
    assert!(
        j.prepare_save()
            .and_then(|request| request.commit("new", true, None, || panic!(), |_, _| panic!()))
            .is_err()
    );
    let inv = list(&data, 0, "").unwrap();
    assert_eq!(inv.total_entries, 4);
    assert_eq!(inv.damaged_bytes, 9);
    for e in inv.entries.iter().filter(|e| e.source == "damaged") {
        let mut bytes = vec![];
        export_raw(&data, &e.id, &mut bytes).unwrap();
        assert_eq!(bytes, b"old");
        assert!(selected(&data, &e.id).is_err());
        assert!(export_raw(&data, &e.id.replace("saf/", "saf/../"), vec![]).is_err());
    }
    let old = inv
        .entries
        .iter()
        .find(|e| e.id.contains("/draft.json/"))
        .unwrap();
    fs::rename(j.dir.join("draft.json"), j.dir.join("hidden")).unwrap();
    fs::write(j.dir.join("draft.json"), b"new").unwrap();
    assert!(export_raw(&data, &old.id, vec![]).is_err());
    assert!(export_raw(&data, &old.id.replace("draft.json", "hidden"), vec![]).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn removal_requires_both_complete_copies_and_never_applies_to_an_active_draft() {
    let (data, id, path) = archive_fixture();
    let slot = Slot::new(&data, LIMIT).unwrap();
    backup(&data, &id, &slot).unwrap();
    let raw = fs::read(&path).unwrap();
    assert_eq!(fs::read(&slot.path).unwrap(), raw);
    assert!(remove_archive(&data, &id, &data.join("missing")).is_err());
    for file in [&slot.path, &path] {
        let mut corrupt = raw.clone();
        *corrupt.last_mut().unwrap() ^= 1;
        fs::write(file, &corrupt).unwrap();
        assert!(remove_archive(&data, &id, &slot.path).is_err());
        assert!(path.exists());
        fs::write(file, &raw).unwrap();
    }
    let collision = data.join("copy");
    selected(&data, &id)
        .unwrap()
        .migrate("书/正文/二.md", &collision)
        .unwrap();
    assert!(remove_archive(&data, &id, &collision).is_err());
    remove_archive(&data, &id, &slot.path).unwrap();
    assert!(!path.exists());
    drop(slot);
    fs::remove_dir_all(data).unwrap();
    let (data, j) = fixture();
    j.write("active").unwrap();
    let id = list(&data, 0, "").unwrap().entries.pop().unwrap().id;
    assert!(remove_archive(&data, &id, &j.dir.join("draft.lore")).is_err());
    assert!(j.read().unwrap().is_some());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn unfamiliar_private_filenames_are_reported_without_becoming_exportable_paths() {
    let (data, j) = fixture();
    j.write("已知稿").unwrap();
    let paths = [
        j.dir.join("draft-v3.lore"),
        data.join("saf-imports").join("unrecognized.bin"),
        data.join("saf-rename")
            .join(format!("{}.future", sha256_hex(j.tree.as_bytes()))),
    ];
    for path in &paths {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "未知格式，保留原件").unwrap();
    }
    let inv = list(&data, 0, "").unwrap();
    assert_eq!(inv.unreadable, paths.len());
    assert_eq!(inv.total_entries, 1);
    assert!(inv.operations.is_empty());
    for path in paths {
        let name = path.strip_prefix(&data).unwrap().to_str().unwrap();
        assert!(Selection::locate(&data, name).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "未知格式，保留原件");
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn foreign_draft_and_archive_collision_never_get_replaced() {
    let (data, j) = fixture();
    j.write("old").unwrap();
    let r = j.load("draft.lore").unwrap().unwrap();
    let collision = j.dir.join(format!("interrupted-{}.lore", r.digest));
    fs::write(&collision, "keep").unwrap();
    assert!(j.write_draft("new", true).is_err());
    assert_eq!(fs::read(&collision).unwrap(), b"keep");
    let foreign = data.join("other");
    r.migrate("书/正文/二.md", &foreign).unwrap();
    fs::rename(foreign, &r.path).unwrap();
    assert!(j.read().is_err());
    assert!(j.write("new").is_err());
    assert!(j.clear().is_err());
    assert_eq!(
        list(&data, 0, "")
            .unwrap()
            .entries
            .iter()
            .filter(|e| e.source == "damaged")
            .count(),
        2
    );
    fs::remove_dir_all(data).unwrap();
}

#[cfg(unix)]
#[test]
fn links_cannot_expose_unrelated_private_bytes() {
    use std::os::unix::fs::symlink;
    let (data, id, path) = archive_fixture();
    let target = data.join("unrelated");
    fs::rename(&path, &target).unwrap();
    symlink(&target, &path).unwrap();
    assert!(export_raw(&data, &id, vec![]).is_err());
    assert_eq!(list(&data, 0, "").unwrap().unreadable, 1);
    let parent = path.parent().unwrap();
    fs::rename(parent, data.join("secret")).unwrap();
    symlink(data.join("secret"), parent).unwrap();
    assert!(export_raw(&data, &id, vec![]).is_err());
    fs::remove_dir_all(data).unwrap();
}
