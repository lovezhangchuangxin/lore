use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::VaultError;
use crate::paths::canonical_root;
use crate::self_writes;

/// Default quiet period before a batch of filesystem events is reported.
pub const DEFAULT_DEBOUNCE: Duration = Duration::from_millis(120);
const MAX_DEBOUNCE_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "lowercase")]
#[ts(rename_all = "lowercase")]
pub enum VaultChangeKind {
    Modified,
    Deleted,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VaultChange {
    pub rel_path: String,
    pub kind: VaultChangeKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../packages/host/src/generated/")]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct VaultChangedEvent {
    pub vault_path: String,
    pub changes: Vec<VaultChange>,
}

/// Debounced recursive watcher for one vault. `notify` events are collected
/// on a worker thread and reported as relative paths; changes the app made
/// itself and recorded in [`self_writes`] are left out of the batches.
pub struct VaultWatcher {
    stop: Arc<AtomicBool>,
    watcher: Option<RecommendedWatcher>,
    worker: Option<JoinHandle<()>>,
}

fn relative_change_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(name) => {
                let name = name.to_string_lossy().into_owned();
                // Hidden entries cover `.lore/`, atomic temp files and
                // staging/trash siblings; none of them should wake the shell.
                if name.is_empty() || name.starts_with('.') {
                    return None;
                }
                parts.push(name);
            }
            _ => return None,
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn classify_pending(root: &Path, pending: &HashSet<PathBuf>) -> Vec<VaultChange> {
    let mut changes: BTreeMap<String, VaultChangeKind> = BTreeMap::new();
    for path in pending {
        let Some(rel_path) = relative_change_path(root, path) else {
            continue;
        };
        // A rename can already be visible while the writer verifies the
        // other locations. Classify against the final receipt, never that
        // transient state. Release between paths and before calling the host.
        let _publication = crate::mutation_lock();
        if let Some(kind) = self_writes::report_kind(path) {
            changes.insert(rel_path, kind);
        }
    }
    changes
        .into_iter()
        .map(|(rel_path, kind)| VaultChange { rel_path, kind })
        .collect()
}

impl VaultWatcher {
    pub fn start<F>(root: &Path, debounce: Duration, on_batch: F) -> Result<Self, VaultError>
    where
        F: Fn(Vec<VaultChange>) + Send + 'static,
    {
        let root = canonical_root(root)?;
        let stop = Arc::new(AtomicBool::new(false));
        let (raw_tx, raw_rx) = mpsc::channel::<Vec<PathBuf>>();

        let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
            if let Ok(event) = result
                && !event.paths.is_empty()
            {
                let _ = raw_tx.send(event.paths);
            }
        })
        .map_err(|err| VaultError::Io(std::io::Error::other(err)))?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|err| VaultError::Io(std::io::Error::other(err)))?;

        let worker_root = root.clone();
        let worker_stop = Arc::clone(&stop);
        let worker = thread::spawn(move || {
            let mut pending: HashSet<PathBuf> = HashSet::new();
            let mut deadline: Option<Instant> = None;
            let mut first_pending_at: Option<Instant> = None;
            loop {
                if worker_stop.load(Ordering::Relaxed) {
                    break;
                }
                let timeout = match deadline {
                    Some(at) => at
                        .saturating_duration_since(Instant::now())
                        .min(Duration::from_millis(50)),
                    None => Duration::from_millis(50),
                };
                match raw_rx.recv_timeout(timeout) {
                    Ok(paths) => {
                        let now = Instant::now();
                        for path in paths {
                            pending.insert(path);
                        }
                        if first_pending_at.is_none() {
                            first_pending_at = Some(now);
                        }
                        // Quiet-period debounce, capped so a continuous event
                        // stream cannot postpone reporting forever.
                        let quiet_at = now + debounce;
                        let cap_at = first_pending_at.unwrap_or(now) + MAX_DEBOUNCE_WAIT;
                        deadline = Some(quiet_at.min(cap_at));
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        if let Some(at) = deadline
                            && Instant::now() >= at
                        {
                            let changes = classify_pending(&worker_root, &pending);
                            pending.clear();
                            deadline = None;
                            first_pending_at = None;
                            if !changes.is_empty() {
                                on_batch(changes);
                            }
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        let changes = classify_pending(&worker_root, &pending);
                        if !changes.is_empty() {
                            on_batch(changes);
                        }
                        break;
                    }
                }
            }
        });

        Ok(Self {
            stop,
            watcher: Some(watcher),
            worker: Some(worker),
        })
    }
}

impl Drop for VaultWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // Drop the watcher first so the channel disconnects and the worker can
        // finish its current short wait.
        self.watcher.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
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
    fn caps_debounce_wait_under_continuous_events() {
        let root = temp_dir("cap");
        let path = root.join("持续.md");
        fs::write(&path, "开始").unwrap();
        let started = Instant::now();
        let (tx, rx) = mpsc::channel::<(Duration, Vec<VaultChange>)>();
        let watcher = VaultWatcher::start(&root, Duration::from_millis(80), move |changes| {
            let _ = tx.send((started.elapsed(), changes));
        })
        .unwrap();
        for index in 0..120u32 {
            fs::write(&path, format!("连续修改 {index}")).unwrap();
            std::thread::sleep(Duration::from_millis(10));
        }
        let (elapsed, changes) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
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
}
