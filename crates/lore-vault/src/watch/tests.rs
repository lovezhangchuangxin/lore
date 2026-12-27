use super::*;
use crate::self_writes::{SelfWrite, note_self_write};
use lore_core::{write_text_atomic, write_text_new};
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "lore-watch-test-{tag}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// A watcher that has settled. FSEvents still hands a new stream events
/// from before it started, so those of preparing the vault must not land
/// in what a test measures: wait until nothing has been reported for a
/// while.
fn settled_watcher(
    root: &Path,
    debounce: Duration,
) -> (VaultWatcher, mpsc::Receiver<Vec<VaultChange>>) {
    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(root, debounce, move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while let Ok(changes) = rx.recv_timeout(Duration::from_millis(400)) {
        assert!(
            Instant::now() < deadline,
            "the watcher keeps reporting while nothing happens: {changes:?}"
        );
    }
    (watcher, rx)
}

#[test]
fn a_batch_waits_for_the_rename_receipt_even_after_older_records_expire() {
    let root = fs::canonicalize(temp_dir("mid-rename")).unwrap();
    let old = root.join("旧书");
    let new = root.join("新书");
    let child = old.join("正文.md");
    let other = root.join("外部.md");
    fs::create_dir(&old).unwrap();
    fs::write(&child, "书稿").unwrap();
    note_self_write(SelfWrite::Directory(&old));
    let pending = HashSet::from([child, new.clone(), other.clone()]);

    let publishing = crate::mutation_lock();
    fs::rename(&old, &new).unwrap();
    // Simulate a long book validation. Its own receipt is deliberately
    // published *after* the watcher has received an event for the move.
    self_writes::age_records_under(&root, Duration::from_secs(31));
    fs::write(other, "外部编辑").unwrap();
    let (started, ready) = mpsc::channel();
    let (send, receive) = mpsc::channel();
    thread::scope(|scope| {
        scope.spawn(|| {
            started.send(()).unwrap();
            send.send(classify_pending(&root, &pending)).unwrap();
        });
        ready.recv_timeout(Duration::from_secs(3)).unwrap();
        let early = receive.recv_timeout(Duration::from_millis(60));
        note_self_write(SelfWrite::Removed(&old));
        note_self_write(SelfWrite::Directory(&new));
        drop(publishing);
        assert!(matches!(early, Err(RecvTimeoutError::Timeout)), "{early:?}");
        let changes = receive.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].rel_path, "外部.md");
        assert_eq!(changes[0].kind, VaultChangeKind::Modified);
    });

    // The new receipt still expires normally. Stale evidence may not
    // suppress later changes by another application.
    self_writes::age_records_under(&root, Duration::from_secs(31));
    assert_eq!(classify_pending(&root, &pending).len(), 3);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn reports_external_modify_and_delete_but_ignores_own_writes() {
    let root = temp_dir("own");
    let path = root.join("章节.md");
    fs::write(&path, "旧内容").unwrap();

    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(60), move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();

    // A save made through the app is recorded and suppressed.
    let saved = write_text_atomic(
        &path,
        "新内容",
        &lore_core::text::disk_version(&path).unwrap(),
    )
    .unwrap();
    note_self_write(SelfWrite::Content {
        path: &path,
        hash: &saved.hash,
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        rx.try_recv().is_err(),
        "own save should not produce an external change"
    );

    // An external write is reported once after the debounce window.
    fs::write(&path, "外部修改").unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "章节.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Modified);

    // Hidden / temp files are ignored.
    fs::write(root.join(".hidden.tmp"), "x").unwrap();
    fs::create_dir_all(root.join(".lore")).unwrap();
    fs::write(root.join(".lore/book.json"), "{}").unwrap();
    std::thread::sleep(Duration::from_millis(250));
    assert!(rx.try_recv().is_err());

    // Deleting the file is reported as a deletion.
    fs::remove_file(&path).unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "章节.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Deleted);

    drop(watcher);
    fs::write(&path, "停止后").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert!(rx.try_recv().is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn reports_external_rewrite_after_own_save_in_the_same_window() {
    let root = temp_dir("own-then-external");
    let path = root.join("章节.md");
    fs::write(&path, "开始").unwrap();
    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(80), move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();

    let saved = write_text_atomic(
        &path,
        "自身保存",
        &lore_core::text::disk_version(&path).unwrap(),
    )
    .unwrap();
    note_self_write(SelfWrite::Content {
        path: &path,
        hash: &saved.hash,
    });
    // Another writer replaces the file before the debounce window closes:
    // the hash no longer matches the self-write record, so it must report.
    fs::write(&path, "外部覆盖").unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "章节.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Modified);
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn keeps_a_self_write_record_until_the_hash_changes() {
    let root = temp_dir("repeat-own");
    let path = root.join("章节.md");
    fs::write(&path, "自身保存").unwrap();
    let file = lore_core::read_text_file(&path).unwrap();
    note_self_write(SelfWrite::Content {
        path: &path,
        hash: &file.hash,
    });
    let pending: HashSet<PathBuf> = std::iter::once(path.clone()).collect();
    // Repeated metadata events after one save stay out of the batches.
    assert!(classify_pending(&root, &pending).is_empty());
    assert!(classify_pending(&root, &pending).is_empty());

    // A real external rewrite differs in hash and is reported.
    fs::write(&path, "外部覆盖").unwrap();
    let changes = classify_pending(&root, &pending);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "章节.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Modified);
    // The record left with the mismatch, so the next batch reports too.
    assert_eq!(classify_pending(&root, &pending).len(), 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_removal_the_app_recorded_is_not_reported_and_an_outside_one_is() {
    let root = temp_dir("own-removal");
    let own = root.join("自己删的.md");
    let outside = root.join("外面的.md");
    fs::write(&own, "内容").unwrap();
    fs::write(&outside, "内容").unwrap();
    let (watcher, rx) = settled_watcher(&root, Duration::from_millis(60));

    fs::remove_file(&own).unwrap();
    note_self_write(SelfWrite::Removed(&own));
    assert!(
        rx.recv_timeout(Duration::from_millis(300)).is_err(),
        "a removal by the app is not an outside change"
    );

    fs::remove_file(&outside).unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "外面的.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Deleted);
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_file_the_app_created_and_the_directory_it_landed_in_are_not_reported() {
    let root = temp_dir("own-created");
    let dir = root.join("卷");
    fs::create_dir(&dir).unwrap();
    let (watcher, rx) = settled_watcher(&root, Duration::from_millis(60));

    // A new chapter, recorded the way the operation records it: the file
    // by hash and the directory an entry was added to.
    let created = dir.join("第1章.md");
    let saved = write_text_new(&created, "# 第一章\n").unwrap();
    note_self_write(SelfWrite::Content {
        path: &created,
        hash: &saved.hash,
    });
    note_self_write(SelfWrite::Directory(&dir));
    assert!(
        rx.recv_timeout(Duration::from_millis(300)).is_err(),
        "a file the app created is not an outside change, nor is its directory"
    );

    // Something else arriving in the same directory is still reported.
    fs::write(dir.join("第2章.md"), "# 第二章").unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "卷/第2章.md");
    assert_eq!(changes[0].kind, VaultChangeKind::Modified);
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn a_recorded_directory_replaced_under_the_same_name_is_reported() {
    let root = temp_dir("own-dir-replaced");
    let dir = root.join("卷");
    let other = root.join("别处");
    fs::create_dir(&dir).unwrap();
    fs::create_dir(&other).unwrap();
    let (watcher, rx) = settled_watcher(&root, Duration::from_millis(60));
    note_self_write(SelfWrite::Directory(&dir));

    // Outside, the folder gives way to another under the same name within
    // one debounce window. The two coexisted, so they are not the same directory.
    fs::remove_dir(&dir).unwrap();
    fs::rename(&other, &dir).unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(
        changes
            .iter()
            .any(|change| change.rel_path == "卷" && change.kind == VaultChangeKind::Modified),
        "a folder put in place from outside is reported: {changes:?}"
    );
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn debounce_deadline_stops_moving_after_one_second() {
    let first = Instant::now();
    let quiet = Duration::from_millis(80);
    let at = |ms| first + Duration::from_millis(ms);
    assert_eq!(debounce_deadline(first, first, quiet), at(80));
    assert_eq!(debounce_deadline(first, at(70), quiet), at(150));
    for ms in [920, 999, 1000, 1001] {
        assert_eq!(debounce_deadline(first, at(ms), quiet), at(1000));
    }
    assert_eq!(debounce_deadline(at(1001), at(1001), quiet), at(1081));
}

#[test]
fn a_queued_event_at_the_cap_flushes_the_batch_and_restarts_the_clock() {
    let mut pending = PendingBatch::default();
    let start = Instant::now();
    let mut receive = |ms, event| {
        pending.receive(
            event,
            start + Duration::from_millis(ms),
            Duration::from_millis(80),
        )
    };
    let first = PathBuf::from("持续.md");
    let last = PathBuf::from("截止.md");
    let next = PathBuf::from("下一批.md");

    // Never deliver a timeout in the first second, even at the deadline.
    for ms in (0..1000).step_by(50) {
        assert_eq!(receive(ms, Ok(vec![first.clone()])), None);
    }
    assert_eq!(
        receive(1000, Ok(vec![last.clone()])),
        Some(HashSet::from([first, last]))
    );
    assert_eq!(receive(1001, Ok(vec![next.clone()])), None);
    assert_eq!(receive(1080, Err(RecvTimeoutError::Timeout)), None);
    assert_eq!(
        receive(1081, Err(RecvTimeoutError::Timeout)),
        Some(HashSet::from([next]))
    );
}

#[test]
fn caps_debounce_wait_under_continuous_events() {
    let root = temp_dir("cap");
    let path = root.join("持续.md");
    let (tx, rx) = mpsc::channel();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(80), move |changes| {
        let _ = tx.send((Instant::now(), changes));
    })
    .unwrap();
    // Platform registration can block before any event has been submitted.
    // Time from the first write, including event delivery and classification.
    let started = Instant::now();
    for index in 0..120u32 {
        fs::write(&path, format!("连续修改 {index}")).unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    let (reported, changes) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let elapsed = reported.duration_since(started);
    assert!(
        elapsed <= Duration::from_millis(1400),
        "batch should be flushed by the max wait, took {elapsed:?}"
    );
    assert!(changes.iter().any(|change| change.rel_path == "持续.md"));
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn debounces_multiple_changes_into_one_batch() {
    let root = temp_dir("debounce");
    let path = root.join("笔记.md");
    fs::write(&path, "开始").unwrap();
    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(120), move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();
    for index in 0..5 {
        fs::write(&path, format!("修改 {index}")).unwrap();
        std::thread::sleep(Duration::from_millis(15));
    }
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "笔记.md");
    assert!(rx.recv_timeout(Duration::from_millis(250)).is_err());
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_folder_recorded_once_it_is_renamed_in_is_not_reported() {
    let root = temp_dir("renamed-in");
    let staging = root.join(".lore-staging-1");
    fs::create_dir_all(staging.join("正文")).unwrap();
    fs::write(staging.join("正文/第1章.md"), "# 第一章\n\n正文").unwrap();
    let target = root.join("新书");
    let (tx, rx) = mpsc::channel::<Vec<VaultChange>>();
    let watcher = VaultWatcher::start(&root, Duration::from_millis(60), move |changes| {
        let _ = tx.send(changes);
    })
    .unwrap();
    fs::rename(&staging, &target).unwrap();
    // The importer records the book's folder as soon as it is renamed in.
    note_self_write(SelfWrite::Directory(&target));
    std::thread::sleep(Duration::from_millis(400));
    assert!(
        rx.try_recv().is_err(),
        "a book imported by the app is not an external change"
    );

    // A later change inside the new book is still one.
    fs::write(target.join("正文/第2章.md"), "# 第二章").unwrap();
    let changes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].rel_path, "新书/正文/第2章.md");
    drop(watcher);
    fs::remove_dir_all(root).unwrap();
}
