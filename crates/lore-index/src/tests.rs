use super::*;
use std::{path::PathBuf, time::Instant};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("lore-index-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn book(&self) -> PathBuf {
        let root = self.0.join("vault");
        fs::create_dir_all(root.join("书/.lore")).unwrap();
        fs::write(
            root.join("书/.lore/book.json"),
            r#"{"version":1,"title":"书"}"#,
        )
        .unwrap();
        fs::create_dir(root.join("书/正文")).unwrap();
        root
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn request(query: &str, ready: &[SearchVersion]) -> SearchRequest {
    SearchRequest {
        query: query.to_owned(),
        match_case: false,
        reverse: false,
        skip_files: 0,
        skip_hits: 0,
        file_limit: 20,
        hit_limit: 3,
        expanded: false,
        files: ready
            .iter()
            .map(|f| SearchSource {
                path: f.path.clone(),
                version: f.version.clone(),
                overlay: None,
                until: None,
            })
            .collect(),
    }
}

#[test]
fn projections_match_editor() {
    let pairs: Vec<[String; 2]> = serde_json::from_str(include_str!(
        "../../../packages/editor-kernel/src/__tests__/fixtures/search.json"
    ))
    .unwrap();
    for [source, expected] in pairs {
        assert_eq!(chapter::project(&source), expected, "{source}");
    }
}

#[test]
fn scope_versions_overlays_utf16_and_cutoff() {
    let dir = Temp::new();
    let root = dir.book();
    let rel = "书/正文/一.md";
    let source = "# 𠮷🌒\r\n，**铜铃**，铜铃。后文铜铃";
    fs::write(root.join(rel), source).unwrap();
    let path = dir.0.join("search.sqlite");
    let mut index = SearchIndex::open(Some(&path)).unwrap();
    let batch = index
        .update(
            &root,
            vec![
                rel.into(),
                ".lore/隐.md".into(),
                "../越界.md".into(),
                "源.txt".into(),
            ],
            vec![],
            None,
        )
        .unwrap();
    assert_eq!(batch.failed.len(), 3);
    assert!(batch.warning.is_none());
    assert_eq!(
        batch.ready[0].version,
        sha256_hex(source.replace("\r\n", "\n").as_bytes())
    );
    let mut q = request("铜铃", &batch.ready);
    let all = index.search(&q).unwrap();
    assert_eq!(all.total, 3);
    let first = &all.groups[0].hits[0];
    assert_eq!((first.offset, first.paragraph), (6, 2));
    q.reverse = true;
    q.expanded = true;
    q.files[0].until = Some(10);
    let earlier = index.search(&q).unwrap();
    assert_eq!(earlier.total, 1);
    assert_eq!(earlier.groups[0].hits[0].after, "，铜");
    q.files[0].until = Some(11);
    assert_eq!(index.search(&q).unwrap().groups[0].hits[0].offset, 9);
    q.files[0].overlay = Some("稿件".into());
    assert_eq!(index.search(&q).unwrap().total, 0);
    q.query = "稿件".into();
    assert_eq!(index.search(&q).unwrap().total, 1);
    drop(index);
    let mut index = SearchIndex::open(Some(&path)).unwrap();
    assert!(index.warning.is_none());
    q.files[0].overlay = None;
    assert_eq!(index.search(&q).unwrap().total, 0);
    fs::write(root.join(rel), "新内容").unwrap();
    let next = index.update(&root, vec![rel.into()], vec![], None).unwrap();
    assert_eq!(index.search(&q).unwrap().missing, [rel]);
    let current = request("新内容", &next.ready);
    assert_eq!(index.search(&current).unwrap().total, 1);
    index.update(&root, vec![], vec![], Some(vec![])).unwrap();
    assert_eq!(index.search(&current).unwrap().missing, [rel]);
}

#[test]
fn only_current_markdown_projections_are_cached() {
    let dir = Temp::new();
    let root = dir.book();
    let doc = "设定.md";
    fs::write(root.join(doc), "[铜铃](目标.md)").unwrap();
    let mut db = SearchIndex::open(None).unwrap();
    let read = |db: &mut SearchIndex| db.update(&root, vec![doc.into()], vec![], None).unwrap();
    let mut batch = read(&mut db);
    assert_eq!(batch.pending.len(), 1);
    batch.pending[0].text = "铜铃".into();
    fs::write(root.join(doc), "[银铃](目标.md)").unwrap();
    assert_eq!(
        db.update(&root, vec![], batch.pending, None)
            .unwrap()
            .failed,
        [doc]
    );
    let mut batch = read(&mut db);
    batch.pending[0].text = "银铃".into();
    db.update(&root, vec![], batch.pending, None).unwrap();
    let cached = read(&mut db);
    assert!(cached.pending.is_empty());
    assert_eq!(db.search(&request("银铃", &cached.ready)).unwrap().total, 1);
    assert_eq!(db.search(&request("目标", &cached.ready)).unwrap().total, 0);
}

#[test]
fn unknown_cache_and_unregistered_roots_never_get_written() {
    let dir = Temp::new();
    let root = dir.book();
    let data = dir.0.join("app");
    fs::create_dir(&data).unwrap();
    let reg = lore_vault::register_vault(&data, &root).unwrap();
    assert!(lore_vault::registered_search_path(&data, &root, "../wrong").is_err());
    assert!(lore_vault::registered_search_path(&data, &root, "wrong").is_err());
    let path = lore_vault::registered_search_path(&data, &root, &reg.vault_id).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE other(key TEXT);").unwrap();
    drop(db);
    let original = fs::read(&path).unwrap();
    for bytes in [original, vec![], b"unknown bytes".to_vec()] {
        fs::write(&path, &bytes).unwrap();
        assert!(SearchIndex::open(Some(&path)).unwrap().warning.is_some());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn paginates_non_overlapping_hits_and_counts_all_files() {
    let db = SearchIndex::open(None).unwrap();
    let mut q = request("AA", &[]);
    q.hit_limit = 1;
    q.file_limit = 1;
    q.skip_files = 1;
    q.skip_hits = 1;
    q.reverse = true;
    for i in 0..5 {
        q.files.push(SearchSource {
            path: i.to_string(),
            version: "v".into(),
            overlay: Some("İ🌒aaaAA".into()),
            until: None,
        });
    }
    let page = db.search(&q).unwrap();
    assert_eq!((page.total, page.file_count, page.groups.len()), (10, 5, 1));
    assert_eq!(page.groups[0].path, "1");
    assert_eq!(page.groups[0].hits[0].offset, 3);
    q.match_case = true;
    assert_eq!(db.search(&q).unwrap().total, 5);
}

#[test]
#[ignore = "requires pnpm gen:fixtures"]
fn fixture_budget() {
    let dir = Temp::new();
    let root = std::env::var_os("LORE_PERF_VAULT").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tmp/fixtures/perf-vault"),
        PathBuf::from,
    );
    let tree = lore_vault::scan_vault(&root).unwrap();
    for (name, size) in [("长篇五百章", 500), ("两千章目录", 2000)] {
        let book = tree.books.iter().find(|b| b.rel_path == name).unwrap();
        let files: Vec<_> = book
            .chapters
            .iter()
            .chain(book.volumes.iter().flat_map(|v| &v.chapters))
            .map(|ch| ch.rel_path.clone())
            .collect();
        assert_eq!(files.len(), size);
        let path = dir.0.join(format!("{name}.sqlite"));
        let start = Instant::now();
        let mut db = SearchIndex::open(Some(&path)).unwrap();
        let mut ready = Vec::new();
        for chunk in files.chunks(48) {
            let b = db.update(&root, chunk.to_vec(), vec![], None).unwrap();
            assert!(b.failed.is_empty() && b.pending.is_empty() && b.warning.is_none());
            ready.extend(b.ready);
        }
        println!(
            "{size} files build {:?}, {} bytes",
            start.elapsed(),
            fs::metadata(&path).unwrap().len()
        );
        let start = Instant::now();
        db.update(&root, vec![files[0].clone()], vec![], None)
            .unwrap();
        println!("recheck one {:?}", start.elapsed());
        // Use a separate root with the same relative path, never write to the fixtures.
        let isolated = dir.0.join("incremental");
        let marker = Path::new(name).join(".lore/book.json");
        let rel = &files[0];
        fs::create_dir_all(isolated.join(&marker).parent().unwrap()).unwrap();
        fs::copy(root.join(&marker), isolated.join(&marker)).unwrap();
        fs::create_dir_all(isolated.join(rel).parent().unwrap()).unwrap();
        let source = fs::read_to_string(root.join(rel)).unwrap();
        let mut changes = Vec::new();
        for i in 0..11 {
            fs::write(
                isolated.join(rel),
                format!("{source}\n\n新增，**紫玉铃**。{i}\n"),
            )
            .unwrap();
            let start = Instant::now();
            let changed = db
                .update(&isolated, vec![rel.clone()], vec![], None)
                .unwrap();
            changes.push(start.elapsed());
            assert_eq!(changed.ready.len(), 1);
            assert_ne!(changed.ready[0].version, ready[0].version);
            assert_eq!(
                db.search(&request("新增，紫玉铃。", &changed.ready))
                    .unwrap()
                    .total,
                1
            );
        }
        changes.sort();
        println!(
            "changed one median {:?} worst {:?}",
            changes[5], changes[10]
        );
        let restored = db.update(&root, vec![rel.clone()], vec![], None).unwrap();
        assert_eq!(restored.ready[0].version, ready[0].version);
        for term in ["灯", "灯芯", "，他把灯芯，", "，", "AbC"] {
            let q = request(term, &ready);
            let mut times = vec![];
            let mut counts = (0, 0);
            for _ in 0..11 {
                let start = Instant::now();
                let page = db.search(&q).unwrap();
                let _ = serde_json::to_vec(&page).unwrap();
                times.push(start.elapsed());
                counts = (page.total, page.file_count);
            }
            times.sort();
            println!(
                "{term} hits/files {counts:?} median {:?} worst {:?}",
                times[5], times[10]
            );
            if size == 500 {
                match term {
                    "灯" => assert_eq!(counts, (13023, 500)),
                    "灯芯" => assert_eq!(counts, (6501, 500)),
                    "，他把灯芯，" => assert_eq!(counts, (23, 22)),
                    _ => (),
                }
            }
        }
    }
}
