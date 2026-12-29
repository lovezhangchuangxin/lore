//! Rebuildable search cache. No editor drafts, recovery data or user files
//! are ever written by this crate. All operations run on the host's worker.
mod chapter;
mod model;
mod query;
#[cfg(test)]
mod tests;

use lore_core::{read_text_file, text::sha256_hex};
use lore_vault::{FileKind, resolve_content_path};
pub use model::*;
use rusqlite::{Connection, OpenFlags, OptionalExtension, Result};
use std::{collections::HashSet, fs, path::Path};

const TABLE: &str = "CREATE TABLE contents(path TEXT PRIMARY KEY, kind TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL) WITHOUT ROWID";
const ID: i64 = 0x4c4f5245;
const REVISION: i64 = 1;

pub struct SearchIndex {
    db: Connection,
    warning: Option<String>,
}

fn create(db: &Connection) -> Result<()> {
    db.execute_batch(TABLE)?;
    db.pragma_update(None, "application_id", ID)?;
    db.pragma_update(None, "user_version", REVISION)
}

fn known(db: &Connection) -> Result<bool> {
    let id: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if id != ID || version != REVISION {
        return Ok(false);
    }
    let count: i64 = db.query_row("SELECT count(*) FROM sqlite_schema", [], |r| r.get(0))?;
    let schema: String = db.query_row(
        "SELECT sql FROM sqlite_schema WHERE name='contents' AND type='table'",
        [],
        |r| r.get(0),
    )?;
    Ok(count == 1
        && schema == TABLE
        && db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))? == "ok")
}

fn disk(path: &Path) -> Option<Connection> {
    // macOS may use /var or /tmp as an alias for a private directory.
    // NOFOLLOW also checks ancestors. Resolve only the verified parent.
    let absolute = fs::canonicalize(path.parent()?)
        .ok()?
        .join(path.file_name()?);
    let path = absolute.as_path();
    // Do not initialize over unknown, empty or redirected files. Even a
    // SQLite database may be another application's data. Check read-only.
    for suffix in ["-journal", "-shm", "-wal"] {
        let mut sibling = path.as_os_str().to_owned();
        sibling.push(suffix);
        if !matches!(fs::symlink_metadata(&sibling),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return None;
        }
    }
    let new = match fs::File::create_new(path) {
        Ok(_) => true,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let meta = fs::symlink_metadata(path).ok()?;
            if !meta.is_file() || meta.len() == 0 {
                return None;
            }
            let db = Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
            )
            .ok()?;
            if !known(&db).ok()? {
                return None;
            }
            false
        }
        _ => return None,
    };
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .ok()?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA synchronous=NORMAL")
        .ok()?;
    if new {
        create(&db).ok()?;
    } else if !known(&db).ok()? {
        return None;
    }
    Some(db)
}

impl SearchIndex {
    pub fn open(path: Option<&Path>) -> Result<Self> {
        if let Some(db) = path.and_then(disk) {
            return Ok(Self { db, warning: None });
        }
        let db = Connection::open_in_memory()?;
        create(&db)?;
        Ok(Self {
            db,
            warning: Some("无法使用搜索缓存，已保留原件。本次仅在内存中检索。".to_owned()),
        })
    }

    /// Each batch confirms current disk bytes. Old and missing paths never
    /// appear in results unless requested with the exact accepted revision.
    pub fn update(
        &mut self,
        root: &Path,
        paths: Vec<String>,
        projected: Vec<SearchText>,
        retain: Option<Vec<String>>,
    ) -> Result<SearchBatch> {
        let mut batch = SearchBatch {
            warning: self.warning.clone(),
            ..Default::default()
        };
        let tx = self.db.transaction()?;
        if let Some(allowed) = retain {
            let allowed: HashSet<_> = allowed.into_iter().collect();
            let mut existing = tx.prepare_cached("SELECT path FROM contents")?;
            let mut stale = Vec::new();
            for row in existing.query_map([], |row| row.get::<_, String>(0))? {
                let path = row?;
                if !allowed.contains(&path) {
                    stale.push(path);
                }
            }
            let mut delete = tx.prepare_cached("DELETE FROM contents WHERE path=?")?;
            for path in stale {
                delete.execute([path])?;
            }
        }
        {
            let mut get =
                tx.prepare_cached("SELECT version FROM contents WHERE path=? AND kind=?")?;
            let mut put = tx.prepare_cached(
                "INSERT OR REPLACE INTO contents(path,kind,version,body) VALUES(?,?,?,?)",
            )?;
            let pending = projected
                .into_iter()
                .map(|row| (row.path, Some((row.version, row.text))));
            for (path, projection) in paths.into_iter().map(|p| (p, None)).chain(pending) {
                let Some((file, kind)) = read(root, &path) else {
                    batch.failed.push(path);
                    continue;
                };
                let version = sha256_hex(file.as_bytes());
                let old: Option<String> = get
                    .query_row([path.as_str(), kind.as_str()], |row| row.get(0))
                    .optional()?;
                if old.as_ref() != Some(&version) {
                    let text = match (kind, projection) {
                        (FileKind::Chapter, None) => chapter::project(&file),
                        (FileKind::Document, Some((expected, body))) if expected == version => body,
                        (FileKind::Document, None) => {
                            batch.pending.push(SearchText {
                                path,
                                version,
                                text: file,
                            });
                            continue;
                        }
                        _ => {
                            batch.failed.push(path);
                            continue;
                        }
                    };
                    put.execute([
                        path.as_str(),
                        kind.as_str(),
                        version.as_str(),
                        text.as_str(),
                    ])?;
                }
                batch.ready.push(SearchVersion { path, version });
            }
        }
        tx.commit()?;
        Ok(batch)
    }

    pub fn search(&self, request: &SearchRequest) -> Result<SearchPage> {
        query::run(&self.db, request)
    }
}

fn read(root: &Path, path: &str) -> Option<(String, FileKind)> {
    let (absolute, kind) = resolve_content_path(root, path).ok()?;
    let file = read_text_file(&absolute).ok()?;
    if file.lossy {
        return None;
    }
    Some((file.text, kind))
}
