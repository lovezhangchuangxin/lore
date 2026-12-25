//! What the app itself has just changed in a vault. The watcher asks here
//! before it reports an event, and drops the event only while the disk still
//! shows the app's change: a file with the recorded hash, the same directory,
//! a path that is still gone. Whatever does not match is reported as an
//! outside change.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use lore_core::read_text_file;

use crate::watch::VaultChangeKind;

/// How long a record is consulted. notify may deliver a metadata event for
/// the same write in a later batch.
const TTL: Duration = Duration::from_secs(30);

/// A change the app itself made. It is recorded once it is on disk and cannot
/// fail anymore, and before anything slow follows: a watcher batch for it is
/// due about 120 ms after the write, sooner than a scan of a large vault.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelfWrite<'a> {
    /// The file now holds content with this hash: created, rewritten or
    /// renamed in.
    Content { path: &'a Path, hash: &'a str },
    /// The directory was created or renamed in, or an entry was added to it
    /// or removed from it. Adding or removing an entry is reported on the
    /// directory as well as on the entry.
    Directory(&'a Path),
    /// The path was deleted or renamed away.
    Removed(&'a Path),
}

impl<'a> SelfWrite<'a> {
    pub(crate) fn path(self) -> &'a Path {
        match self {
            SelfWrite::Content { path, .. }
            | SelfWrite::Directory(path)
            | SelfWrite::Removed(path) => path,
        }
    }
}

/// What a directory keeps across renames and a replacement under the same
/// name does not have. Only Unix says which directory a path is; elsewhere a
/// directory is known by its path alone.
#[cfg(unix)]
type Identity = Option<(u64, u64)>;
#[cfg(not(unix))]
type Identity = ();

#[derive(Clone)]
enum Kind {
    Content(String),
    Directory(Identity),
    Removed,
}

#[derive(Clone)]
struct Record {
    kind: Kind,
    at: Instant,
}

static JOURNAL: Mutex<BTreeMap<PathBuf, Record>> = Mutex::new(BTreeMap::new());

fn journal() -> MutexGuard<'static, BTreeMap<PathBuf, Record>> {
    JOURNAL.lock().unwrap_or_else(|err| err.into_inner())
}

/// Record a change the app made.
pub fn note_self_write(write: SelfWrite<'_>) {
    let kind = match write {
        SelfWrite::Content { hash, .. } => Kind::Content(hash.to_string()),
        SelfWrite::Directory(path) => Kind::Directory(directory_identity(path)),
        SelfWrite::Removed(_) => Kind::Removed,
    };
    let now = Instant::now();
    let mut journal = journal();
    journal.retain(|_, record| now.saturating_duration_since(record.at) < TTL);
    journal.insert(real_path(write.path()), Record { kind, at: now });
}

/// The path as the watcher reports it. An entry that is gone, as one the app
/// removed, is where its real parent held it.
fn real_path(path: &Path) -> PathBuf {
    if let Ok(real) = fs::canonicalize(path) {
        return real;
    }
    path.parent()
        .and_then(|parent| fs::canonicalize(parent).ok())
        .map(|parent| parent.join(path.file_name().unwrap_or_default()))
        .unwrap_or_else(|| path.to_path_buf())
}

/// What the watcher reports for an event on `path`: `None` while the disk
/// still shows the app's own change, otherwise the change to report. A record
/// that no longer matches is dropped, so a later event on the path is
/// reported as well.
pub(crate) fn report_kind(path: &Path) -> Option<VaultChangeKind> {
    // Most events have nothing of the app's behind them.
    if journal().is_empty() {
        return Some(if missing(path) {
            VaultChangeKind::Deleted
        } else {
            VaultChangeKind::Modified
        });
    }
    let key = match recorded_key(path) {
        Some(key) => key,
        None => return unrecorded(path),
    };
    let Some(record) = journal().get(&key).cloned() else {
        return unrecorded(path);
    };
    // The disk is read without the lock held: hashing a large document must
    // not hold up a save that wants to record itself.
    let own = record.at.elapsed() < TTL && still_ours(path, &record.kind);
    if own {
        // The record stays: a later batch may carry a metadata event for the
        // same write.
        return None;
    }
    {
        let mut journal = journal();
        // Unless a newer record replaced it meanwhile; that one was not examined.
        if journal
            .get(&key)
            .is_some_and(|current| current.at == record.at)
        {
            journal.remove(&key);
        }
    }
    unrecorded(path)
}

/// The record's key for `path`, also when the watcher reports the path under
/// another case than it was recorded, as after an entry was renamed to the
/// same name in another case.
fn recorded_key(path: &Path) -> Option<PathBuf> {
    if journal().contains_key(path) {
        return Some(path.to_path_buf());
    }
    let real = fs::canonicalize(path).ok()?;
    journal().contains_key(&real).then_some(real)
}

/// What to report for a path that has no record left to vouch for it.
fn unrecorded(path: &Path) -> Option<VaultChangeKind> {
    if !missing(path) {
        return Some(VaultChangeKind::Modified);
    }
    (!gone_by_the_app(path)).then_some(VaultChangeKind::Deleted)
}

/// Whether the disk still shows what the app recorded.
fn still_ours(path: &Path, kind: &Kind) -> bool {
    match kind {
        // Another writer replaced the file, or it cannot be read to be
        // verified: either way it is not known to be the app's write.
        Kind::Content(hash) => read_text_file(path).is_ok_and(|file| file.hash == *hash),
        Kind::Directory(identity) => same_directory(path, *identity),
        Kind::Removed => missing(path),
    }
}

/// Whether `path` is gone because the app removed or renamed away a directory
/// above it: the watcher may report a chapter under its old name only after
/// the book was renamed, when that path is long gone. Every directory between
/// the two is gone then as well. One that was put back from outside breaks
/// the chain, and what disappears below it is reported.
fn gone_by_the_app(path: &Path) -> bool {
    let mut gone = Vec::new();
    for ancestor in path.ancestors().skip(1) {
        if !missing(ancestor) {
            break;
        }
        gone.push(ancestor);
    }
    let journal = journal();
    gone.into_iter().any(|ancestor| {
        journal
            .get(ancestor)
            .is_some_and(|record| matches!(record.kind, Kind::Removed) && record.at.elapsed() < TTL)
    })
}

fn missing(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err()
}

#[cfg(unix)]
fn directory_identity(path: &Path) -> Identity {
    use std::os::unix::fs::MetadataExt as _;

    fs::symlink_metadata(path)
        .ok()
        .map(|meta| (meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
fn directory_identity(_path: &Path) -> Identity {}

fn same_directory(path: &Path, identity: Identity) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !meta.file_type().is_dir() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;

        identity == Some((meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = identity;
        true
    }
}

/// Make every record under `dir` look `by` older, to try the TTL.
#[cfg(test)]
pub(crate) fn age_records_under(dir: &Path, by: Duration) {
    let mut journal = journal();
    for (path, record) in journal.iter_mut() {
        if path.starts_with(dir)
            && let Some(older) = record.at.checked_sub(by)
        {
            record.at = older;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_vault;
    use lore_core::write_text_atomic;

    fn temp(tag: &str) -> PathBuf {
        // Recorded paths are real paths, as the watcher reports them.
        fs::canonicalize(temp_vault(tag)).unwrap()
    }

    #[test]
    fn a_recorded_file_is_the_app_s_while_its_hash_matches() {
        let root = temp("self-writes-content");
        let path = root.join("章.md");
        let saved = write_text_atomic(&path, "自己写的", None).unwrap();
        note_self_write(SelfWrite::Content {
            path: &path,
            hash: &saved.hash,
        });
        assert_eq!(report_kind(&path), None);
        // Repeated events for one write stay the app's.
        assert_eq!(report_kind(&path), None);

        // Another writer replaces the file.
        fs::write(&path, "外面写的").unwrap();
        assert_eq!(report_kind(&path), Some(VaultChangeKind::Modified));
        // The record is gone with the mismatch.
        assert_eq!(report_kind(&path), Some(VaultChangeKind::Modified));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_recorded_file_that_cannot_be_read_is_reported() {
        let root = temp("self-writes-unreadable");
        let path = root.join("章.md");
        let saved = write_text_atomic(&path, "自己写的", None).unwrap();
        note_self_write(SelfWrite::Content {
            path: &path,
            hash: &saved.hash,
        });
        // A directory now sits where the file was: nothing says this is the
        // app's write any more.
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert_eq!(report_kind(&path), Some(VaultChangeKind::Modified));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_recorded_removal_is_the_app_s_while_the_path_is_gone() {
        let root = temp("self-writes-removed");
        let path = root.join("章.md");
        fs::write(&path, "内容").unwrap();
        fs::remove_file(&path).unwrap();
        note_self_write(SelfWrite::Removed(&path));
        assert_eq!(report_kind(&path), None);
        assert_eq!(report_kind(&path), None);

        // Put back from outside: reported as modified, not swallowed as the
        // app's removal.
        fs::write(&path, "又回来了").unwrap();
        assert_eq!(report_kind(&path), Some(VaultChangeKind::Modified));

        // A path nobody recorded is deleted when it is gone.
        let other = root.join("别的.md");
        assert_eq!(report_kind(&other), Some(VaultChangeKind::Deleted));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_sat_below_a_directory_the_app_removed_is_not_reported() {
        let root = temp("self-writes-below-removed");
        let dir = root.join("书");
        fs::create_dir_all(dir.join("正文")).unwrap();
        fs::write(dir.join("正文/第1章.md"), "# 第一章").unwrap();
        // The app removes the book. Only afterwards does the watcher report the
        // chapter under the path it had, which is long gone by then.
        fs::remove_dir_all(&dir).unwrap();
        note_self_write(SelfWrite::Removed(&dir));
        assert_eq!(report_kind(&dir), None);
        assert_eq!(report_kind(&root.join("书/正文/第1章.md")), None);
        assert_eq!(report_kind(&root.join("书/正文")), None);

        // Back from outside, the chapter is reported.
        fs::create_dir_all(root.join("书/正文")).unwrap();
        fs::write(root.join("书/正文/第1章.md"), "# 外面的").unwrap();
        assert_eq!(
            report_kind(&root.join("书/正文/第1章.md")),
            Some(VaultChangeKind::Modified)
        );
        // So is anything gone outside a directory the app removed.
        note_self_write(SelfWrite::Removed(&root.join("别的书")));
        assert_eq!(
            report_kind(&root.join("无关/第1章.md")),
            Some(VaultChangeKind::Deleted)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_is_gone_below_a_directory_put_back_from_outside_is_reported() {
        let root = temp("self-writes-put-back");
        let dir = root.join("书");
        fs::create_dir_all(dir.join("正文")).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        note_self_write(SelfWrite::Removed(&dir));

        // Outside, the folder comes back and something in it disappears: not
        // the app's doing, whatever is recorded for the folder.
        fs::create_dir_all(dir.join("正文")).unwrap();
        assert_eq!(
            report_kind(&dir.join("正文/第1章.md")),
            Some(VaultChangeKind::Deleted)
        );
        // With the folder itself gone again, what sat below it went with it.
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(report_kind(&dir.join("正文/第1章.md")), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_recorded_path_matches_under_another_case() {
        // The system volume ignores case in names, as the watcher then reports
        // a path by what is on disk.
        let root = temp("self-writes-case");
        let dir = root.join("Notes");
        fs::create_dir(&dir).unwrap();
        note_self_write(SelfWrite::Directory(&dir));
        assert_eq!(report_kind(&root.join("notes")), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_recorded_directory_is_the_app_s_and_a_replacement_is_reported() {
        let root = temp("self-writes-directory");
        let dir = root.join("卷");
        fs::create_dir(&dir).unwrap();
        note_self_write(SelfWrite::Directory(&dir));
        // An entry added inside changes the directory's own metadata.
        fs::write(dir.join("第1章.md"), "# 第一章").unwrap();
        assert_eq!(report_kind(&dir), None);

        // Outside, the directory gives way to another under the same name.
        // The two coexisted, so they are not the same directory.
        let other = root.join("别处");
        fs::create_dir(&other).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        fs::rename(&other, &dir).unwrap();
        #[cfg(unix)]
        assert_eq!(report_kind(&dir), Some(VaultChangeKind::Modified));
        #[cfg(not(unix))]
        assert_eq!(report_kind(&dir), None);

        // Gone is gone: a recorded directory that disappears is reported.
        fs::remove_dir(&dir).unwrap();
        assert_eq!(report_kind(&dir), Some(VaultChangeKind::Deleted));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn records_expire() {
        let root = temp("self-writes-ttl");
        let path = root.join("章.md");
        let saved = write_text_atomic(&path, "自己写的", None).unwrap();
        note_self_write(SelfWrite::Content {
            path: &path,
            hash: &saved.hash,
        });
        assert_eq!(report_kind(&path), None);
        age_records_under(&root, TTL);
        assert_eq!(report_kind(&path), Some(VaultChangeKind::Modified));
        fs::remove_dir_all(root).unwrap();
    }
}
