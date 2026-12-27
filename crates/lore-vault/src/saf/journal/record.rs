//! Fixed prefix (magic including version, LE header length, SHA-256 of the header),
//! canonical JSON metadata, then the exact bytes in draft / before / prior order.
use super::{
    RecoveryLog, SafError,
    center::{Version, hash_key},
    io, publish_private, validate,
};
use lore_core::text::sha256_hex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const LEGACY: &[u8; 8] = b"LORESAF\x01";
const MAGIC: &[u8; 8] = b"LORESAF\x02";
const PREFIX: usize = 44;
const HEADER: usize = 65536;
pub const SEGMENT: usize = 16 * 1024 * 1024;
pub const LIMIT: usize = 3 * SEGMENT + HEADER + PREFIX;
pub const RAW_LIMIT: usize = 128 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Part {
    length: usize,
    hash: String,
}
impl Part {
    fn new(bytes: &[u8]) -> Self {
        Self {
            length: bytes.len(),
            hash: sha256_hex(bytes),
        }
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Origin {
    saved_at_ms: i64,
    device_id: String,
    device_name: String,
}
impl Origin {
    fn valid(&self) -> bool {
        label(&self.device_name, 256)
            && label(&self.device_id, 256)
            && (0..=253402300799999).contains(&self.saved_at_ms)
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Draft {
    part: Part,
    origin: Origin,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Binding {
    vault_id: String,
    identity: String,
    baseline: String,
    generation: String,
    prior_generation: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub(super) tree: String,
    pub(super) rel_path: String,
    pub(super) kind: String,
    draft: Draft,
    before: Option<Part>,
    prior: Option<Draft>,
    // Version 1 archives remain readable and exportable byte-for-byte. They
    // contain no evidence that a document at the old path is the original.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binding: Option<Binding>,
    #[serde(skip)]
    pub(super) digest: String,
    #[serde(skip)]
    pub(super) path: PathBuf,
    #[serde(skip)]
    start: u64,
    #[serde(skip)]
    frozen: Option<std::sync::Arc<File>>,
}
pub(super) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        write!(result, "{b:02x}").unwrap();
    }
    result
}
fn invalid() -> SafError {
    SafError::new(
        "invalid-archive",
        "恢复记录格式不受支持或字节损坏。请保留原件，选择 Lore 完整备份（.lore）。",
    )
}
fn label(s: &str, max: usize) -> bool {
    fn forbidden(c: char) -> bool {
        c.is_control()
            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}')
    }
    !s.trim().is_empty() && s.len() <= max && !s.chars().any(forbidden)
}
pub(super) fn regular(path: &Path, limit: usize) -> Result<File, SafError> {
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err(io("恢复记录异常或超限，已保留原件"));
    }
    File::open(path).map_err(io)
}
// The bounded reader must also catch short reads and claims of a smaller length.
pub(super) fn copy_stream(
    mut input: impl Read,
    mut output: impl Write,
    len: usize,
    utf8: bool,
) -> Result<String, SafError> {
    let mut buf = vec![0u8; 65536];
    let mut pending = 0;
    let mut left = len;
    let mut hash = Sha256::new();
    while left > 0 {
        let n = left.min(buf.len() - pending);
        let part = &mut buf[pending..pending + n];
        input.read_exact(part).map_err(io)?;
        hash.update(&*part);
        output.write_all(part).map_err(io)?;
        left -= n;
        if utf8 {
            let end = pending + n;
            pending = match std::str::from_utf8(&buf[..end]) {
                Ok(_) => 0,
                Err(e) if e.error_len().is_none() => {
                    buf.copy_within(e.valid_up_to()..end, 0);
                    end - e.valid_up_to()
                }
                Err(_) => return Err(invalid()),
            };
        }
    }
    if pending != 0 || input.read(&mut [0]).map_err(io)? != 0 {
        return Err(invalid());
    }
    Ok(hex(&hash.finalize()))
}
pub(super) fn copy_file(
    path: &Path,
    out: impl Write,
    limit: usize,
) -> Result<(usize, String), SafError> {
    let input = regular(path, limit)?;
    let len = input.metadata().map_err(io)?.len() as usize;
    if len > limit {
        return Err(invalid());
    }
    Ok((len, copy_stream(input, out, len, false)?))
}
impl Record {
    pub(super) fn open(path: &Path) -> Result<Self, SafError> {
        let mut input = regular(path, LIMIT)?;
        let mut prefix = [0u8; PREFIX];
        input.read_exact(&mut prefix).map_err(|_| invalid())?;
        let size = u32::from_le_bytes(prefix[8..12].try_into().unwrap()) as usize;
        if (&prefix[..8] != MAGIC && &prefix[..8] != LEGACY) || size > HEADER {
            return Err(invalid());
        }
        let mut header = vec![0; size];
        input.read_exact(&mut header).map_err(|_| invalid())?;
        let hash = Sha256::digest(&header);
        if hash[..] != prefix[12..] {
            return Err(invalid());
        }
        let mut r: Self = serde_json::from_slice(&header).map_err(|_| invalid())?;
        // Require the writer's representation. Serde also accepts positional arrays.
        if r.magic() != &prefix[..8] || r.header()? != header {
            return Err(invalid());
        }
        r.start = (PREFIX + size) as u64;
        if r.start + r.parts().map(|(_, p)| p.length as u64).sum::<u64>()
            != input.metadata().map_err(io)?.len()
        {
            return Err(invalid());
        }
        r.digest = hex(&hash);
        r.path = path.into();
        Ok(r)
    }
    fn magic(&self) -> &'static [u8; 8] {
        if self.binding.is_some() {
            MAGIC
        } else {
            LEGACY
        }
    }
    fn header(&self) -> Result<Vec<u8>, SafError> {
        if !crate::valid_tree_uri(&self.tree)
            || !label(&self.rel_path, 4096)
            || validate(&self.rel_path).is_err()
            || !matches!(self.kind.as_str(), "document" | "chapter")
            || (self.kind == "chapter"
                && super::super::tree::kind(&self.rel_path, true) != crate::FileKind::Chapter)
            || !self.draft.origin.valid()
            || self.binding.as_ref().is_some_and(|b| {
                !label(&b.vault_id, 256)
                    || !hash_key(&b.identity)
                    || !hash_key(&b.baseline)
                    || !hash_key(&b.generation)
                    || b.prior_generation.is_some() != self.prior.is_some()
                    || b.prior_generation
                        .as_ref()
                        .is_some_and(|id| !hash_key(id) || id == &b.generation)
            })
            || self
                .prior
                .as_ref()
                .is_some_and(|p| !p.origin.valid() || self.before.is_none())
            || self
                .parts()
                .any(|(_, p)| p.length > SEGMENT || !hash_key(&p.hash))
        {
            return Err(invalid());
        }
        let data = serde_json::to_vec(self).map_err(io)?;
        if data.len() > HEADER {
            return Err(invalid());
        }
        Ok(data)
    }
    pub(super) fn check_location(&self, tree: &str, doc: &str, name: &str) -> Result<(), SafError> {
        if sha256_hex(self.tree.as_bytes()) != tree
            || sha256_hex(self.rel_path.as_bytes()) != doc
            || match name {
                "draft.lore" => self.before.is_some(),
                "pending.lore" => self.before.is_none(),
                _ => name != format!("interrupted-{}.lore", self.digest),
            }
        {
            return Err(io("恢复记录归属与位置不符"));
        }
        Ok(())
    }
    fn parts(&self) -> impl Iterator<Item = (Version, &Part)> {
        std::iter::once((Version::Draft, &self.draft.part))
            .chain(self.before.as_ref().map(|p| (Version::Before, p)))
            .chain(self.prior.as_ref().map(|p| (Version::Prior, &p.part)))
    }
    pub(super) fn versions(&self) -> Vec<Version> {
        self.parts().map(|(v, _)| v).collect()
    }
    pub(super) fn saved(&self) -> i64 {
        self.draft.origin.saved_at_ms
    }
    pub(super) fn device(&self) -> &str {
        &self.draft.origin.device_name
    }
    pub(super) fn is_prior(&self, other: &Self) -> bool {
        self.binding
            .as_ref()
            .and_then(|b| b.prior_generation.as_ref())
            .is_some_and(|id| other.binding.as_ref().is_some_and(|b| &b.generation == id))
            && self.prior.as_ref().is_some_and(|draft| {
                draft.part.hash == other.draft.part.hash
                    && draft.origin.saved_at_ms == other.saved()
                    && draft.origin.device_id == other.draft.origin.device_id
            })
    }
    pub(super) fn matches(&self, vault_id: &str, identity: &str, hash: &str) -> bool {
        self.binding.as_ref().is_some_and(|b| {
            b.vault_id == vault_id
                && b.identity == identity
                && (b.baseline == hash
                    || self
                        .before
                        .as_ref()
                        .is_some_and(|before| before.hash == hash || self.content_hash() == hash))
        })
    }
    pub(super) fn content_hash(&self) -> &str {
        &self.draft.part.hash
    }
    pub(super) fn log(&self) -> Result<RecoveryLog, SafError> {
        Ok(RecoveryLog {
            version: 1,
            kind: self.kind.clone(),
            rel_path: self.rel_path.clone(),
            device_name: self.device().into(),
            device_id: self.draft.origin.device_id.clone(),
            saved_at_ms: self.saved(),
            content: String::from_utf8(self.bytes(Version::Draft)?).map_err(io)?,
        })
    }
    // Keep the old inode alive while the provider is reading. A new draft may be
    // atomically published at this same path before we finish the checkpoint.
    pub(super) fn freeze(&mut self) -> Result<(), SafError> {
        self.frozen = Some(std::sync::Arc::new(regular(&self.path, LIMIT)?));
        Ok(())
    }
    pub fn copy(&self, version: Version, out: impl Write) -> Result<usize, SafError> {
        let mut offset = self.start;
        for (v, p) in self.parts() {
            if v == version {
                let mut file = match &self.frozen {
                    Some(file) => file.try_clone().map_err(io)?,
                    None => regular(&self.path, LIMIT)?,
                };
                file.seek(SeekFrom::Start(offset)).map_err(io)?;
                if copy_stream(
                    file.take(p.length as u64),
                    out,
                    p.length,
                    v != Version::Before,
                )? != p.hash
                {
                    return Err(invalid());
                }
                return Ok(p.length);
            }
            offset += p.length as u64;
        }
        Err(io("所选版本不存在"))
    }
    pub(super) fn bytes(&self, version: Version) -> Result<Vec<u8>, SafError> {
        let mut bytes = Vec::new();
        self.copy(version, &mut bytes)?;
        Ok(bytes)
    }
    pub(super) fn verify(&self) -> Result<(), SafError> {
        if Self::open(&self.path)?.digest != self.digest {
            return Err(invalid());
        }
        for (version, _) in self.parts() {
            self.copy(version, std::io::sink())?;
        }
        Ok(())
    }
    // Archive the original header and every segment, including the original
    // path and object binding. An interrupted retry may reuse only this copy.
    pub(super) fn archive(&self) -> Result<(), SafError> {
        let path = self
            .path
            .with_file_name(format!("interrupted-{}.lore", self.digest));
        self.verify()?;
        if !super::exists(&path)? {
            self.migrate(&self.rel_path, &path)?;
        }
        let saved = Self::open(&path)?;
        if saved.digest != self.digest {
            return Err(io("归档冲突，已保留未完成记录"));
        }
        saved.verify()
    }
    fn relocated(&self, to: &str) -> Self {
        Self {
            rel_path: to.into(),
            ..self.clone()
        }
    }
    // Rebind only after a verified provider rename. Archival and portability
    // use migrate() directly and never invent a new owner.
    pub(super) fn rebind(mut self, identity: &str) -> Result<Self, SafError> {
        self.binding.as_mut().ok_or_else(invalid)?.identity = identity.into();
        Ok(self)
    }
    pub(super) fn migrated_digest(&self, to: &str) -> Result<String, SafError> {
        Ok(sha256_hex(&self.relocated(to).header()?))
    }
    pub(super) fn migrate(&self, to: &str, destination: &Path) -> Result<(), SafError> {
        self.relocated(to)
            .publish(destination, None, |out| {
                for (v, _) in self.parts() {
                    self.copy(v, &mut *out)?;
                }
                Ok(())
            })
            .map(|_| ())
    }
    fn publish(
        &self,
        path: &Path,
        previous: Option<&str>,
        write: impl FnOnce(&mut dyn Write) -> Result<(), SafError>,
    ) -> Result<Self, SafError> {
        let header = self.header()?;
        let digest = Sha256::digest(&header);
        let mut verified = publish_private(
            path,
            previous.is_some(),
            |w| {
                for part in [
                    self.magic().as_slice(),
                    &(header.len() as u32).to_le_bytes(),
                    &digest,
                    &header,
                ] {
                    w.write_all(part).map_err(io)?;
                }
                write(w)
            },
            |tmp| {
                let copy = Self::open(tmp)?;
                if copy.digest != hex(&digest) {
                    return Err(invalid());
                }
                copy.verify()?;
                if let Some(expected) = previous {
                    let old = Self::open(path)?;
                    if old.digest != expected {
                        return Err(invalid());
                    }
                    old.verify()?;
                }
                Ok(copy)
            },
        )?;
        // Issue only the receipt verified for these exact bytes. A new read by
        // name could instead give the caller authority over a later replacement.
        verified.path = path.to_owned();
        Ok(verified)
    }
    pub(super) fn create(
        journal: &super::Journal,
        name: &str,
        content: &str,
        before: Option<&[u8]>,
        prior: Option<&Self>,
        previous: Option<&str>,
    ) -> Result<Self, SafError> {
        if content.len() > SEGMENT || before.is_some_and(|b| b.len() > SEGMENT) {
            return Err(io("单版内容超过 16 MiB，已停止写入"));
        }
        let r = Self {
            tree: journal.tree.clone(),
            rel_path: journal.rel.clone(),
            kind: journal.kind.as_str().into(),
            draft: Draft {
                part: Part::new(content.as_bytes()),
                origin: Origin {
                    saved_at_ms: super::now().as_millis() as i64,
                    device_id: journal.registration.device_id.clone(),
                    device_name: journal.registration.device_name.clone(),
                },
            },
            before: before.map(Part::new),
            prior: prior.map(|p| p.draft.clone()),
            binding: Some(Binding {
                vault_id: journal.registration.vault_id.clone(),
                identity: journal.identity.clone(),
                baseline: journal.baseline.clone(),
                generation: super::nonce(),
                prior_generation: prior
                    .and_then(|r| r.binding.as_ref())
                    .map(|b| b.generation.clone()),
            }),
            digest: String::new(),
            path: PathBuf::new(),
            start: 0,
            frozen: None,
        };
        r.publish(&journal.dir.join(name), previous, |w| {
            w.write_all(content.as_bytes()).map_err(io)?;
            if let Some(before) = before {
                w.write_all(before).map_err(io)?;
            }
            if let Some(prior) = prior {
                prior.copy(Version::Draft, w)?;
            }
            Ok(())
        })
    }
}
#[cfg(test)]
impl Record {
    pub(super) fn set_clock_for_test(path: &Path, ms: i64) {
        let r = Self::open(path).unwrap();
        let mut updated = r.clone();
        updated.draft.origin.saved_at_ms = ms;
        updated
            .publish(path, Some(&r.digest), |w| {
                r.copy(Version::Draft, w).map(|_| ())
            })
            .unwrap();
    }
}
