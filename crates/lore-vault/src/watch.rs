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

/// A later event can extend the quiet period, never the batch's hard deadline.
fn debounce_deadline(first: Instant, latest: Instant, quiet: Duration) -> Instant {
    (latest + quiet).min(first + MAX_DEBOUNCE_WAIT)
}

#[derive(Default)]
struct PendingBatch {
    paths: HashSet<PathBuf>,
    first: Option<Instant>,
    deadline: Option<Instant>,
}

impl PendingBatch {
    fn timeout(&self) -> Duration {
        let poll = Duration::from_millis(50);
        self.deadline.map_or(poll, |at| {
            at.saturating_duration_since(Instant::now()).min(poll)
        })
    }

    fn receive(
        &mut self,
        event: Result<Vec<PathBuf>, RecvTimeoutError>,
        now: Instant,
        quiet: Duration,
    ) -> Option<HashSet<PathBuf>> {
        match event {
            Ok(paths) => {
                let first = *self.first.get_or_insert(now);
                self.deadline = Some(debounce_deadline(first, now, quiet));
                self.paths.extend(paths);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Some(std::mem::take(self).paths),
        }
        // Even a zero-length recv_timeout can return another queued event.
        // Check the cap on successful receives as well as on timeouts.
        self.deadline
            .is_some_and(|at| now >= at)
            .then(|| std::mem::take(self).paths)
    }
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
            let mut pending = PendingBatch::default();
            while !worker_stop.load(Ordering::Relaxed) {
                let event = raw_rx.recv_timeout(pending.timeout());
                let disconnected = matches!(event, Err(RecvTimeoutError::Disconnected));
                if let Some(paths) = pending.receive(event, Instant::now(), debounce) {
                    let changes = classify_pending(&worker_root, &paths);
                    if !changes.is_empty() {
                        on_batch(changes);
                    }
                }
                if disconnected {
                    break;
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
mod tests;
