use super::super::{
    center::Version::{Before, Draft, Prior},
    record::{SEGMENT, copy_stream},
    tests::fixture,
};
use super::*;
use sha2::{Digest, Sha256};
use std::io::{Write, sink};

const ORIGINAL: &[u8] = b"\xff\xfeA\0\r\0\n\0";
const DRAFT: &str = "待写正文🌙";
const PRIOR: &str = "较早草稿";

// Build the wire sample independently. Recompute the header digest even on
// malformed input, so a rejection must not rely only on the checksum.
fn part(bytes: &[u8]) -> String {
    format!(
        r#"{{"length":{},"hash":"{}"}}"#,
        bytes.len(),
        sha256_hex(bytes)
    )
}

fn header(draft: &[u8], before: &[u8], prior: &[u8]) -> String {
    let origin = r#"{"saved_at_ms":123,"device_id":"id","device_name":"测试设备"}"#;
    format!(
        concat!(
            r#"{{"tree":"content://documents/tree/opaque%2Fid","rel_path":"书/正文/一.md","kind":"chapter","#,
            r#""draft":{{"part":{},"origin":{}}},"before":{},"prior":{{"part":{},"origin":{}}}}}"#
        ),
        part(draft),
        origin,
        part(before),
        part(prior),
        origin
    )
}

fn encode(header: &str, parts: &[&[u8]]) -> Vec<u8> {
    let mut bytes = b"LORESAF\x01".to_vec();
    bytes.extend_from_slice(&(header.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&Sha256::digest(header.as_bytes()));
    bytes.extend_from_slice(header.as_bytes());
    for part in parts {
        bytes.extend_from_slice(part);
    }
    bytes
}

fn sample() -> Vec<u8> {
    let parts = [DRAFT.as_bytes(), ORIGINAL, PRIOR.as_bytes()];
    encode(&header(parts[0], parts[1], parts[2]), &parts)
}

#[test]
fn active_version_one_bytes_can_be_rescued_but_cannot_be_assigned_by_path() {
    let (data, journal) = fixture();
    journal.check_dir(true).unwrap();
    let path = journal.dir.join("pending.lore");
    let raw = sample();
    fs::write(&path, &raw).unwrap();
    let old = journal.read_checkpoint().unwrap();
    assert!(old.info.is_none());
    assert!(old.warning.unwrap().contains("恢复中心"));
    assert!(journal.clear_checkpoint(&old.revision).is_err());
    assert_eq!(fs::read(&path).unwrap(), raw);
    let entry = center::list(&data, 0, "").unwrap().entries.pop().unwrap();
    let source = center::selected(&data, &entry.id).unwrap();
    assert_eq!(source.bytes(Draft).unwrap(), DRAFT.as_bytes());
    assert_eq!(source.bytes(Before).unwrap(), ORIGINAL);
    assert_eq!(source.bytes(Prior).unwrap(), PRIOR.as_bytes());
    source.archive().unwrap();
    assert_eq!(
        fs::read(
            journal
                .dir
                .join(format!("interrupted-{}.lore", source.digest))
        )
        .unwrap(),
        raw
    );
    let mut falsely_upgraded = raw.clone();
    falsely_upgraded[7] = 2;
    fs::write(&path, &falsely_upgraded).unwrap();
    assert!(journal.read_checkpoint().is_err());
    assert!(journal.clear_checkpoint(&old.revision).is_err());
    assert_eq!(fs::read(path).unwrap(), falsely_upgraded);
    fs::remove_dir_all(data).unwrap();
}

fn stage(data: &Path, bytes: &[u8]) -> Slot {
    let slot = Slot::new(data, bytes.len()).unwrap();
    slot.writer().unwrap().write_all(bytes).unwrap();
    slot
}

#[test]
fn independently_encoded_archive_roundtrips_without_registering_a_vault() {
    let (data, _) = fixture();
    let isolated = data.join("independent");
    fs::create_dir(&isolated).unwrap();
    let bytes = sample();
    let mut preview = Preview::default();
    let entry = preview.pick(stage(&isolated, &bytes)).unwrap();
    let meta = serde_json::to_value(&entry).unwrap();
    assert_eq!(
        meta["versions"],
        serde_json::json!(["draft", "before", "prior"])
    );
    assert_eq!(meta["integrity"], "checksum");
    assert_eq!(meta["byteCount"], bytes.len());
    assert!(!meta.to_string().contains(DRAFT));
    assert!(!isolated.join("saf-imports").exists());
    assert!(
        preview
            .store(&isolated, &entry.id, |minimum| {
                assert_eq!(minimum, bytes.len() + 4096);
                Ok(())
            })
            .unwrap()
    );
    preview.release(&entry.id);
    assert!(!isolated.join("config.json").exists());
    assert!(!isolated.join("saf").exists());
    let list = center::list(&isolated, 0, "").unwrap();
    assert_eq!(list.entries.len(), 1);
    let id = &list.entries[0].id;
    let imported = center::selected(&isolated, id).unwrap();
    assert_eq!(imported.bytes(Draft).unwrap(), DRAFT.as_bytes());
    assert_eq!(imported.bytes(Before).unwrap(), ORIGINAL);
    assert_eq!(imported.bytes(Prior).unwrap(), PRIOR.as_bytes());
    assert_eq!(fs::read(&imported.path).unwrap(), bytes);
    let backup = Slot::new(&isolated, bytes.len()).unwrap();
    center::backup(&isolated, id, &backup).unwrap();
    assert_eq!(fs::read(&backup.path).unwrap(), bytes);
    fs::write(&backup.path, b"truncated").unwrap();
    assert!(center::remove_archive(&isolated, id, &backup.path).is_err());
    assert_eq!(fs::read(&imported.path).unwrap(), bytes);
    drop(backup);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn rejects_unsupported_versions_truncation_extra_bytes_and_oversized_lengths() {
    let (data, _) = fixture();
    let path = data.join("fixture.lore");
    let bytes = sample();
    let mut invalid = vec![
        br#"{"format":"lore.saf.archive","version":2,"payload":"old"}"#.to_vec(),
        vec![255, 254],
        bytes[..43].to_vec(),
        bytes[..50].to_vec(),
        bytes[..bytes.len() - 1].to_vec(),
        [&bytes[..], b"trailing"].concat(),
    ];
    for offset in [0, 7, 12, 44] {
        let mut changed = bytes.clone();
        changed[offset] ^= 0x80;
        invalid.push(changed);
    }
    for len in [0, 65537, u32::MAX] {
        let mut changed = bytes.clone();
        changed[8..12].copy_from_slice(&len.to_le_bytes());
        invalid.push(changed);
    }
    for raw in invalid {
        fs::write(&path, &raw).unwrap();
        assert!(Record::open(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
    }
    // A valid sum of three components does not allow one oversized segment.
    let mut h = header(b"x", b"", b"");
    h = h.replacen(r#""length":1"#, &format!(r#""length":{}"#, SEGMENT + 1), 1);
    let head = encode(&h, &[]);
    fs::write(&path, &head).unwrap();
    let sparse = fs::OpenOptions::new().write(true).open(&path).unwrap();
    sparse.set_len((head.len() + SEGMENT + 1) as u64).unwrap();
    assert!(Record::open(&path).is_err());
    sparse.set_len((LIMIT + 1) as u64).unwrap();
    assert!(Record::open(&path).is_err());
    drop(sparse);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn recomputed_checksum_cannot_authorize_ambiguous_metadata_or_paths() {
    let (data, _) = fixture();
    let path = data.join("adversarial.lore");
    let parts = [DRAFT.as_bytes(), ORIGINAL, PRIOR.as_bytes()];
    let valid = header(parts[0], parts[1], parts[2]);
    let before = part(ORIGINAL);
    let digest = sha256_hex(ORIGINAL);
    let upper = digest.to_uppercase();
    let excess = "名".repeat(86);
    for (from, to) in [
        ("content://documents/tree/opaque%2Fid", "file:///data"),
        ("documents/tree/opaque%2Fid", "a/tree/../x"),
        ("opaque%2Fid", "bad%G0"),
        ("opaque%2Fid", "a#b"),
        ("opaque%2Fid", "evil?x"),
        ("书/正文/一.md", "../a.md"),
        ("书/正文/一.md", "a.md"),
        ("书/正文/一.md", "书/正文/.lore.md"),
        ("书/正文/一.md", "书/正文/a.txt"),
        ("chapter", "other"),
        ("测试设备", r"a\nb"),
        ("测试设备", " "),
        ("测试设备", excess.as_str()),
        ("测试设备", "a\u{202e}b"),
        (r#""device_id":"id""#, r#""device_id":"""#),
        (r#""saved_at_ms":123"#, r#""saved_at_ms":-1"#),
        (r#""saved_at_ms":123"#, r#""saved_at_ms":253402300800000"#),
        (before.as_str(), "[8,0]"),
        (digest.as_str(), "ab"),
        (digest.as_str(), upper.as_str()),
        ("{", r#"{"before":null,"#),
        ("{", r#"{"unknown":true,"#),
        (r#""origin":{"#, r#""origin":{"extra":true,"#),
        (r#""prior":{"#, r#""prior":{"rel_path":"其他.md","#),
    ] {
        let changed = valid.replacen(from, to, 1);
        assert_ne!(valid, changed);
        fs::write(&path, encode(&changed, &parts)).unwrap();
        assert!(Record::open(&path).is_err(), "accepted {from} -> {to}");
    }
    let no_before = valid.replacen(&before, "null", 1);
    fs::write(&path, encode(&no_before, &[parts[0], parts[2]])).unwrap();
    assert!(Record::open(&path).is_err());
    let value: serde_json::Value = serde_json::from_str(&valid).unwrap();
    let positional = serde_json::json!([
        value["tree"],
        value["rel_path"],
        value["kind"],
        value["draft"],
        value["before"],
        value["prior"]
    ]);
    fs::write(&path, encode(&positional.to_string(), &parts)).unwrap();
    assert!(Record::open(&path).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn verification_reads_only_the_selected_segment_but_import_checks_all() {
    let (data, _) = fixture();
    let mut preview = Preview::default();
    let valid = sample();
    let id = preview.pick(stage(&data, &valid)).unwrap().id;
    let start = valid.len() - DRAFT.len() - ORIGINAL.len() - PRIOR.len();
    for (offset, damaged) in [
        (start, Draft),
        (start + DRAFT.len(), Before),
        (valid.len() - 1, Prior),
    ] {
        let mut changed = valid.clone();
        changed[offset] ^= 1;
        let slot = stage(&data, &changed);
        let path = slot.path.clone();
        let record = Record::open(&path).unwrap();
        for v in [Draft, Before, Prior] {
            assert_eq!(record.bytes(v).is_err(), v == damaged);
        }
        assert!(record.verify().is_err());
        assert!(preview.pick(slot).is_err());
        assert!(!path.exists());
        assert_eq!(preview.get(&id).unwrap().0.bytes(Before).unwrap(), ORIGINAL);
    }
    preview.release(&id);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn stream_checks_chunk_boundaries_length_and_partial_write_failures() {
    for width in 1..=3 {
        let text = format!("{}🌧️{}𠮷", "a".repeat(65536 - width), "雨".repeat(30000));
        let mut out = Vec::new();
        assert_eq!(
            copy_stream(text.as_bytes(), &mut out, text.len(), true).unwrap(),
            sha256_hex(text.as_bytes())
        );
        assert_eq!(out, text.as_bytes());
        let cut = &out[..65536];
        assert!(copy_stream(cut, sink(), cut.len(), true).is_err());
        out[65536] = 0xff;
        assert!(copy_stream(out.as_slice(), sink(), out.len(), true).is_err());
        assert_eq!(
            copy_stream(out.as_slice(), sink(), out.len(), false).unwrap(),
            sha256_hex(&out)
        );
    }
    let bytes = b"abc".as_slice();
    for n in [0, 2, 4] {
        assert!(copy_stream(bytes, sink(), n, false).is_err());
    }
    let mut too_small = [0; 2];
    assert!(copy_stream(bytes, &mut too_small[..], 3, false).is_err());
    assert_eq!(too_small, *b"ab");
    assert_eq!(
        copy_stream(&[][..], sink(), 0, true).unwrap(),
        sha256_hex(b"")
    );
}

#[test]
fn self_consistent_hash_does_not_make_bad_utf8_a_valid_draft() {
    let (data, _) = fixture();
    let bad = b"\xf0\x9f".as_slice();
    for (draft, prior) in [(bad, b"good".as_slice()), (b"good".as_slice(), bad)] {
        let bytes = encode(&header(draft, ORIGINAL, prior), &[draft, ORIGINAL, prior]);
        let mut preview = Preview::default();
        let slot = stage(&data, &bytes);
        let record = Record::open(&slot.path).unwrap();
        assert_eq!(record.bytes(Before).unwrap(), ORIGINAL);
        assert!(record.verify().is_err());
        assert!(preview.pick(slot).is_err());
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn replacement_and_late_release_do_not_invalidate_new_preview_or_active_reader() {
    let (data, _) = fixture();
    let bytes = sample();
    let mut preview = Preview::default();
    let original = preview.pick(stage(&data, &bytes)).unwrap().id;
    let (reader, lease) = preview.get(&original).unwrap();
    let replacement = preview.pick(stage(&data, &bytes)).unwrap().id;
    assert_ne!(original, replacement);
    assert!(preview.get(&original).is_err());
    preview.release(&original);
    assert_eq!(reader.bytes(Draft).unwrap(), DRAFT.as_bytes());
    drop(lease);
    assert!(!reader.path.exists());
    let current = preview.get(&replacement).unwrap().0;
    assert_eq!(current.bytes(Prior).unwrap(), PRIOR.as_bytes());
    preview.release(&replacement);
    assert!(!current.path.exists());
    assert!(preview.get(&replacement).is_err());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn import_retry_and_duplicates_leave_conflicting_copies_and_live_draft_untouched() {
    let (data, journal) = fixture();
    journal.write_draft("不能替换", false).unwrap();
    let active = journal.dir.join("draft.lore");
    let original = fs::read(&active).unwrap();
    let mut preview = Preview::default();
    let bytes = sample();
    let id = preview.pick(stage(&data, &bytes)).unwrap().id;
    let dir = data.join("saf-imports");
    assert!(preview.store(&data, &id, |_| Err(io("空间不足"))).is_err());
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    assert!(preview.store(&data, &id, |_| Ok(())).unwrap());
    assert!(
        !preview
            .store(&data, &id, |_| panic!("already imported"))
            .unwrap()
    );
    let copy = dir.join(format!("{}.lore", preview.get(&id).unwrap().0.digest));
    assert_eq!(fs::read(&copy).unwrap(), bytes);
    let mut damaged = bytes;
    *damaged.last_mut().unwrap() ^= 1;
    for existing in [original.as_slice(), b"damaged", &damaged] {
        fs::write(&copy, existing).unwrap();
        assert!(preview.store(&data, &id, |_| Ok(())).is_err());
        assert_eq!(fs::read(&copy).unwrap(), existing);
    }
    assert_eq!(fs::read(&active).unwrap(), original);
    preview.release(&id);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn concurrent_import_or_changed_input_cannot_publish_a_partial_or_overwrite_a_copy() {
    let (data, journal) = fixture();
    let mut preview = Preview::default();
    let bytes = sample();
    let id = preview.pick(stage(&data, &bytes)).unwrap().id;
    let record = preview.get(&id).unwrap().0;
    let dir = data.join("saf-imports");
    let copy = dir.join(format!("{}.lore", record.digest));
    assert!(
        preview
            .store(&data, &id, |_| {
                fs::write(&copy, b"concurrent").unwrap();
                Ok(())
            })
            .is_err()
    );
    assert_eq!(fs::read(&copy).unwrap(), b"concurrent");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    fs::remove_file(&copy).unwrap();
    assert!(
        preview
            .store(&data, &id, |_| {
                fs::write(&record.path, &bytes[..bytes.len() - 1]).unwrap();
                Ok(())
            })
            .is_err()
    );
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    journal.write_draft("unrelated", false).unwrap();
    fs::copy(journal.dir.join("draft.lore"), &record.path).unwrap();
    assert!(preview.get(&id).is_err_and(|e| e.code == "stale"));
    preview.release(&id);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn transfer_slot_checks_declared_length_digest_and_actual_limit() {
    let (data, _) = fixture();
    assert!(Slot::new(&data, RAW_LIMIT + 1).is_err());
    let slot = stage(&data, ORIGINAL);
    let path = slot.path.clone();
    let hash = sha256_hex(ORIGINAL);
    assert_eq!(slot.fingerprint().unwrap(), (ORIGINAL.len(), hash.clone()));
    assert!(slot.read(ORIGINAL.len() - 1, &hash).is_err());
    assert_eq!(slot.read(ORIGINAL.len(), &hash).unwrap(), ORIGINAL);
    assert!(slot.read(usize::MAX, &hash).is_err());
    assert!(slot.read(ORIGINAL.len(), &sha256_hex(b"other")).is_err());
    fs::write(&path, [0; ORIGINAL.len() + 1]).unwrap();
    assert!(slot.fingerprint().is_err());
    assert!(slot.read(ORIGINAL.len(), &hash).is_err());
    drop(slot);
    assert!(!path.exists());
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn startup_cleanup_removes_only_recognized_transfer_files() {
    let (data, journal) = fixture();
    journal.write_draft("preserve", false).unwrap();
    let dir = data.join("saf-transfer");
    fs::create_dir(&dir).unwrap();
    let orphan = dir.join("a".repeat(64));
    let unknown = dir.join("a".repeat(63));
    let child = dir.join("b".repeat(64));
    fs::write(&orphan, b"partial transfer").unwrap();
    fs::write(&unknown, b"unknown").unwrap();
    fs::create_dir(&child).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&unknown, dir.join("c".repeat(64))).unwrap();
    Slot::cleanup(&data).unwrap();
    assert!(!orphan.exists());
    assert_eq!(fs::read(&unknown).unwrap(), b"unknown");
    assert!(child.is_dir());
    #[cfg(unix)]
    assert!(dir.join("c".repeat(64)).is_symlink());
    assert_eq!(journal.read().unwrap().unwrap().log.content, "preserve");
    fs::remove_dir_all(data).unwrap();
}

#[cfg(unix)]
#[test]
fn symlinks_cannot_redirect_staging_cleanup_or_deduplication() {
    use std::os::unix::fs::symlink;
    let (data, _) = fixture();
    let transfer = data.join("saf-transfer");
    let private = data.join("private");
    fs::create_dir(&private).unwrap();
    let bytes = sample();
    let original = private.join("a".repeat(64));
    fs::write(&original, &bytes).unwrap();
    symlink(&private, &transfer).unwrap();
    assert!(Slot::new(&data, 1).is_err());
    assert!(Slot::cleanup(&data).is_err());
    fs::remove_file(&transfer).unwrap();
    let mut preview = Preview::default();
    let id = preview.pick(stage(&data, &bytes)).unwrap().id;
    let record = preview.get(&id).unwrap().0;
    let dir = data.join("saf-imports");
    symlink(&private, &dir).unwrap();
    assert!(preview.store(&data, &id, |_| Ok(())).is_err());
    fs::remove_file(&dir).unwrap();
    fs::create_dir(&dir).unwrap();
    symlink(&original, dir.join(format!("{}.lore", record.digest))).unwrap();
    assert!(preview.store(&data, &id, |_| Ok(())).is_err());
    assert_eq!(fs::read(&original).unwrap(), bytes);
    assert_eq!(fs::read_dir(&private).unwrap().count(), 1);
    preview.release(&id);
    fs::remove_dir_all(data).unwrap();
}

#[cfg(unix)]
#[test]
fn transfer_writer_and_drop_refuse_replaced_files_links_and_multiple_names() {
    let (data, _) = fixture();
    let original = data.join("unrelated");
    fs::write(&original, b"unrelated").unwrap();
    for case in ["file", "link", "hard-link"] {
        let slot = Slot::new(&data, SEGMENT).unwrap();
        let path = slot.path.clone();
        match case {
            "file" => {
                fs::remove_file(&path).unwrap();
                fs::File::create_new(&path).unwrap();
            }
            "link" => {
                fs::remove_file(&path).unwrap();
                std::os::unix::fs::symlink(&original, &path).unwrap();
            }
            _ => fs::hard_link(&path, data.join("another-name")).unwrap(),
        }
        assert!(slot.writer().is_err());
        drop(slot);
        assert!(path.exists());
        assert_eq!(fs::read(&original).unwrap(), b"unrelated");
    }
    let filled = stage(&data, ORIGINAL);
    assert!(filled.writer().is_err());
    drop(filled);
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn empty_draft_and_empty_original_are_distinct_from_missing_versions() {
    let (data, journal) = fixture();
    journal.write_draft("", false).unwrap();
    let draft = Record::open(&journal.dir.join("draft.lore")).unwrap();
    assert!(draft.bytes(Draft).unwrap().is_empty());
    assert!(draft.bytes(Before).is_err());
    assert!(draft.bytes(Prior).is_err());
    let checkpoint =
        Record::create(&journal, "pending.lore", "", Some(b""), Some(&draft), None).unwrap();
    for v in [Draft, Before, Prior] {
        assert!(checkpoint.bytes(v).unwrap().is_empty());
    }
    fs::remove_dir_all(data).unwrap();
}

#[test]
fn three_full_size_segments_survive_import_preview_and_verified_backup() {
    let (data, journal) = fixture();
    journal
        .write_draft(&format!("{}!", "月".repeat(SEGMENT / 3)), false)
        .unwrap();
    let prior = Record::open(&journal.dir.join("draft.lore")).unwrap();
    let checkpoint = Record::create(
        &journal,
        "pending.lore",
        &"d".repeat(SEGMENT),
        Some(&vec![0xff; SEGMENT]),
        Some(&prior),
        None,
    )
    .unwrap();
    let slot = Slot::new(&data, LIMIT).unwrap();
    let (size, hash) = copy_file(&checkpoint.path, slot.writer().unwrap(), LIMIT).unwrap();
    assert!((3 * SEGMENT + 44..=LIMIT).contains(&size));
    let mut preview = Preview::default();
    let id = preview.pick(slot).unwrap().id;
    assert!(preview.store(&data, &id, |_| Ok(())).unwrap());
    preview.release(&id);
    let imports = data.join("saf-imports");
    let path = imports.join(format!("{}.lore", checkpoint.digest));
    let stored = Record::open(&path).unwrap();
    assert_eq!(stored.copy(Before, sink()).unwrap(), SEGMENT);
    for (v, expected) in [(Draft, "d".repeat(65536)), (Prior, "月".repeat(65536 / 3))] {
        let meta = serde_json::to_value(center::inspect(&stored, v).unwrap()).unwrap();
        assert_eq!(meta["byteCount"], SEGMENT);
        assert_eq!(meta["truncated"], true);
        assert_eq!(meta["content"], expected);
    }
    let copy = Slot::new(&data, LIMIT).unwrap();
    let entry_id = format!(
        "saf-imports/{}.lore/{}",
        checkpoint.digest, checkpoint.digest
    );
    center::backup(&data, &entry_id, &copy).unwrap();
    assert_eq!(copy.fingerprint().unwrap(), (size, hash));
    drop(copy);
    fs::remove_dir_all(data).unwrap();
}
