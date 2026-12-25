use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use lore_core::read_text_file;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::VaultError;
use crate::paths::canonical_root;

/// Default quiet period before a batch of filesystem events is reported.
pub const DEFAULT_DEBOUNCE: Duration = Duration::from_millis(120);
const MAX_DEBOUNCE_WAIT: Duration = Duration::from_secs(1);
const SELF_WRITE_TTL: Duration = Duration::from_secs(30);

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

struct SelfWrite {
    hash: String,
    at: Instant,
}

type SelfWrites = Arc<Mutex<HashMap<PathBuf, SelfWrite>>>;

/// Debounced recursive watcher for one vault. `notify` events are collected
/// on a worker thread and reported as relative paths; own saves recorded via
/// [`VaultWatcher::note_self_write`] are suppressed by comparing file hashes.
pub struct VaultWatcher {
    root: PathBuf,
    self_writes: SelfWrites,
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

fn classify_pending(
    root: &Path,
    pending: &HashSet<PathBuf>,
    self_writes: &SelfWrites,
) -> Vec<VaultChange> {
    let mut changes: BTreeMap<String, VaultChangeKind> = BTreeMap::new();
    for path in pending {
        let Some(rel_path) = relative_change_path(root, path) else {
            continue;
        };
        let exists = fs::symlink_metadata(path).is_ok();
        if exists {
            let expected = {
                let writes = self_writes.lock().unwrap_or_else(|err| err.into_inner());
                writes.get(path).map(|entry| entry.hash.clone())
            };
            if let Some(expected_hash) = expected {
                match read_text_file(path) {
                    Ok(file) if file.hash == expected_hash => {
                        // Keep the record until its TTL: notify may deliver a
                        // metadata event in a later batch for the same save.
                        continue;
                    }
                    Ok(_) => {
                        let mut writes = self_writes.lock().unwrap_or_else(|err| err.into_inner());
                        writes.remove(path);
                    }
                    // Cannot verify our recorded write (e.g. transient read
                    // failure): suppress it instead of risking a false conflict.
                    Err(_) => continue,
                }
            }
            changes.insert(rel_path, VaultChangeKind::Modified);
        } else {
            let mut writes = self_writes.lock().unwrap_or_else(|err| err.into_inner());
            writes.remove(path);
            changes.insert(rel_path, VaultChangeKind::Deleted);
        }
    }
    {
        let mut writes = self_writes.lock().unwrap_or_else(|err| err.into_inner());
        writes.retain(|_, entry| entry.at.elapsed() < SELF_WRITE_TTL);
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
        let self_writes: SelfWrites = Arc::new(Mutex::new(HashMap::new()));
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
        let worker_writes = Arc::clone(&self_writes);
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
                            let changes = classify_pending(&worker_root, &pending, &worker_writes);
                            pending.clear();
                            deadline = None;
                            first_pending_at = None;
                            if !changes.is_empty() {
                                on_batch(changes);
                            }
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        let changes = classify_pending(&worker_root, &pending, &worker_writes);
                        if !changes.is_empty() {
                            on_batch(changes);
                        }
                        break;
                    }
                }
            }
        });

        Ok(Self {
            root,
            self_writes,
            stop,
            watcher: Some(watcher),
            worker: Some(worker),
        })
    }

    /// Record a successful save so its filesystem event is not reported back as
    /// an external change. The hash confirms the file still has our content.
    pub fn note_self_write(&self, path: &Path, hash: &str) {
        let normalized = if path.starts_with(&self.root) {
            path.to_path_buf()
        } else if let Ok(path) = fs::canonicalize(path) {
            path
        } else {
            // A path that does not exist yet, as a book about to be imported,
            // is where its parent will hold it.
            path.parent()
                .and_then(|parent| fs::canonicalize(parent).ok())
                .and_then(|parent| path.file_name().map(|name| parent.join(name)))
                .unwrap_or_else(|| path.to_path_buf())
        };
        if !normalized.starts_with(&self.root) {
            return;
        }
        let mut writes = self
            .self_writes
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        writes.insert(
            normalized,
            SelfWrite {
                hash: hash.to_string(),
                at: Instant::now(),
            },
        );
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
    use lore_core::write_text_atomic;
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
        let saved = write_text_atomic(&path, "新内容", None).unwrap();
        watcher.note_self_write(&path, &saved.hash);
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

        let saved = write_text_atomic(&path, "自身保存", None).unwrap();
        watcher.note_self_write(&path, &saved.hash);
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
    fn suppresses_unreadable_recorded_self_writes_instead_of_false_conflicts() {
        let root = temp_dir("unreadable-own");
        let dir_path = root.join("子目录");
        fs::create_dir(&dir_path).unwrap();
        let writes: SelfWrites = Arc::new(Mutex::new(HashMap::new()));
        writes.lock().unwrap().insert(
            dir_path.clone(),
            SelfWrite {
                hash: "recorded".to_string(),
                at: Instant::now(),
            },
        );
        let pending: HashSet<PathBuf> = std::iter::once(dir_path).collect();
        // Reading a directory as text fails; a matching self-write record
        // still suppresses the event rather than raising a false conflict.
        assert!(classify_pending(&root, &pending, &writes).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_a_self_write_record_until_the_hash_changes() {
        let root = temp_dir("repeat-own");
        let path = root.join("章节.md");
        fs::write(&path, "自身保存").unwrap();
        let file = read_text_file(&path).unwrap();
        let writes: SelfWrites = Arc::new(Mutex::new(HashMap::new()));
        writes.lock().unwrap().insert(
            path.clone(),
            SelfWrite {
                hash: file.hash,
                at: Instant::now(),
            },
        );
        let pending: HashSet<PathBuf> = std::iter::once(path.clone()).collect();
        // Repeated metadata events after one save stay suppressed.
        assert!(classify_pending(&root, &pending, &writes).is_empty());
        assert!(classify_pending(&root, &pending, &writes).is_empty());
        assert!(writes.lock().unwrap().contains_key(&path));

        // A real external rewrite differs in hash and is reported.
        fs::write(&path, "外部覆盖").unwrap();
        let changes = classify_pending(&root, &pending, &writes);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].rel_path, "章节.md");
        assert_eq!(changes[0].kind, VaultChangeKind::Modified);
        assert!(!writes.lock().unwrap().contains_key(&path));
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
    fn a_folder_recorded_before_it_is_renamed_in_is_not_reported() {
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
        // The importer records the book's path before the folder is renamed in.
        watcher.note_self_write(&target, "");
        fs::rename(&staging, &target).unwrap();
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
