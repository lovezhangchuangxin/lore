//! A picked file is untrusted, even when its self-contained checksum matches.
use super::{CommandError, Record, RecoveryLog, center, io, validate};
use lore_core::text::sha256_hex;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::{fs, path::Path};

pub const LIMIT: usize = 8 * 1024 * 1024;
const FORMAT: &str = "lore.saf.archive";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<'a> {
    format: String,
    version: u32,
    sha256: String,
    payload: std::borrow::Cow<'a, str>,
}

// Keep the portable reader strict without changing the shared desktop log reader.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Legacy<'a> {
    tree: String,
    #[serde(borrow)]
    log: &'a RawValue,
    before: Vec<u8>,
    #[serde(borrow)]
    prior_draft: Option<&'a RawValue>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Log {
    version: u32,
    rel_path: String,
    kind: String,
    content: String,
    saved_at_ms: i64,
    device_id: String,
    device_name: String,
}
fn invalid() -> CommandError {
    CommandError::new(
        "invalid-archive",
        "归档格式、版本或来源信息不完整，请选择 Lore 完整 JSON 备份。",
    )
}
fn label(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.len() <= max && !s.chars().any(|c| {
        c.is_control()
            || matches!(c, '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200e}'|'\u{200f}')
    })
}
impl Log {
    fn parse(raw: &RawValue) -> Result<RecoveryLog, CommandError> {
        if !raw.get().starts_with('{') {
            return Err(invalid());
        }
        serde_json::from_str::<Self>(raw.get())
            .map_err(|_| invalid())?
            .checked()
    }
    fn checked(self) -> Result<RecoveryLog, CommandError> {
        if self.version != 1
            || !label(&self.rel_path, 4096)
            || validate(&self.rel_path).is_err()
            || !matches!(self.kind.as_str(), "document" | "chapter")
            || (self.kind == "chapter"
                && !matches!(
                    super::super::tree::kind(&self.rel_path, true),
                    lore_vault::FileKind::Chapter
                ))
            || !label(&self.device_name, 256)
            || !label(&self.device_id, 256)
            || !(0..=253402300799999).contains(&self.saved_at_ms)
        {
            return Err(invalid());
        }
        Ok(RecoveryLog {
            version: self.version,
            rel_path: self.rel_path,
            kind: self.kind,
            content: self.content,
            saved_at_ms: self.saved_at_ms,
            device_id: self.device_id,
            device_name: self.device_name,
        })
    }
}

pub struct Archive {
    pub record: Record,
    pub digest: String,
    pub checked: bool,
}
fn size(len: usize) -> Result<(), CommandError> {
    if len > LIMIT {
        return Err(io("完整备份超过验证版 8 MiB 限制，请保留原件。"));
    }
    Ok(())
}
fn parse_payload(payload: &str, checked: bool) -> Result<Archive, CommandError> {
    if !payload.trim_start().starts_with('{') {
        return Err(invalid());
    }
    let file: Legacy = serde_json::from_str(payload).map_err(|_| invalid())?;
    let Some((authority, id)) = file
        .tree
        .strip_prefix("content://")
        .and_then(|s| s.split_once("/tree/"))
    else {
        return Err(invalid());
    };
    if !label(&file.tree, 4096)
        || authority.is_empty()
        || !authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || id.is_empty()
        || id.contains(['/', '?', '#', '\\', ' '])
        || matches!(id, "." | "..")
        || id.match_indices('%').any(|(i, _)| {
            !id.as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|b| b.iter().all(u8::is_ascii_hexdigit))
        })
    {
        return Err(invalid());
    }
    let record = Record {
        tree: file.tree,
        log: Log::parse(file.log)?,
        before: Some(file.before),
        prior_draft: file.prior_draft.map(Log::parse).transpose()?,
    };
    if !record.valid_for("pending.json") {
        return Err(invalid());
    }
    Ok(Archive {
        record,
        digest: sha256_hex(payload.as_bytes()),
        checked,
    })
}
pub fn parse(raw: &[u8]) -> Result<Archive, CommandError> {
    size(raw.len())?;
    let text = std::str::from_utf8(raw).map_err(|_| io("完整备份必须是 UTF-8 JSON。"))?;
    // Serde structs can also deserialize positional arrays. Only objects are portable.
    if !text.trim_start().starts_with('{') {
        return Err(invalid());
    }
    // No fallback to a permissive reader. Both formats forbid extra and duplicate fields.
    if let Ok(envelope) = serde_json::from_str::<Envelope>(text) {
        if envelope.format != FORMAT || envelope.version != 2 {
            return Err(invalid());
        }
        if sha256_hex(envelope.payload.as_bytes()) != envelope.sha256 {
            return Err(io("归档摘要不符，文件可能已损坏。"));
        }
        return parse_payload(&envelope.payload, true);
    }
    parse_payload(text, false)
}
pub fn wrap(raw: &[u8]) -> Result<Vec<u8>, CommandError> {
    size(raw.len())?;
    let payload = std::str::from_utf8(raw).map_err(io)?;
    parse_payload(payload, false)?;
    let bytes = serde_json::to_vec(&Envelope {
        format: FORMAT.into(),
        version: 2,
        sha256: sha256_hex(raw),
        payload: payload.into(),
    })
    .map_err(io)?;
    size(bytes.len())?;
    Ok(bytes)
}

pub fn root(data: &Path) -> std::path::PathBuf {
    data.join("saf-imports")
}
pub fn saved(data: &Path, digest: &str) -> Result<Vec<u8>, CommandError> {
    let dir = root(data);
    if !center::hash_key(digest) || !center::regular_dir(&dir) {
        return Err(invalid());
    }
    let path = dir.join(format!("{digest}.json"));
    size(fs::symlink_metadata(&path).map_err(io)?.len() as usize)?;
    center::read_raw(&path)
}

// One frozen selection, independent of the originating URI and of active edits.
#[derive(Default)]
pub struct Preview {
    generation: u64,
    selection: Option<(String, Vec<u8>)>,
}
impl Preview {
    pub fn pick(&mut self, raw: Vec<u8>) -> Result<center::Entry, CommandError> {
        let archive = parse(&raw)?;
        // A delayed release for the same backup must not close a new preview.
        self.generation += 1;
        let id = format!("preview/{}/{}", self.generation, sha256_hex(&raw));
        let entry = center::import_entry(id.clone(), raw.len(), archive);
        self.selection = Some((id, raw));
        Ok(entry)
    }
    pub fn get(&self, id: &str) -> Result<&[u8], CommandError> {
        self.selection
            .as_ref()
            .filter(|(key, _)| key == id)
            .map(|(_, raw)| raw.as_slice())
            .ok_or_else(|| CommandError::new("stale", "预览已过期，请重新选择备份。"))
    }
    pub fn release(&mut self, id: &str) {
        if self.get(id).is_ok() {
            self.selection = None
        }
    }
    pub fn store(
        &self,
        data: &Path,
        id: &str,
        space: impl FnOnce(usize) -> Result<(), CommandError>,
    ) -> Result<bool, CommandError> {
        let raw = self.get(id)?;
        let digest = parse(raw)?.digest;
        let dir = root(data);
        fs::create_dir_all(&dir).map_err(io)?;
        if !center::regular_dir(&dir) {
            return Err(invalid());
        }
        let path = dir.join(format!("{digest}.json"));
        if path.try_exists().map_err(io)? {
            let existing = saved(data, &digest)?;
            if parse(&existing)?.digest != digest {
                return Err(io("本机副本冲突，保留原件。"));
            }
            return Ok(false);
        }
        space(raw.len() + 4096)?;
        super::publish_copy(&path, raw)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::fixture;
    use super::*;
    use serde_json::{Value, json};

    fn legacy() -> Vec<u8> {
        let (data, journal) = fixture();
        let prior = journal.write("较早").unwrap();
        journal
            .persist(
                "pending.json",
                "待写正文",
                Some(vec![255, 254, 65, 0]),
                Some(prior),
            )
            .unwrap();
        let raw = fs::read(journal.dir.join("pending.json")).unwrap();
        fs::remove_dir_all(data).unwrap();
        raw
    }

    #[test]
    fn legacy_declares_only_format_and_v2_detects_payload_changes() {
        let bytes = legacy();
        let old = parse(&bytes).unwrap();
        assert!(!old.checked);
        let wrapped = wrap(&bytes).unwrap();
        let new = parse(&wrapped).unwrap();
        assert!(new.checked);
        assert_eq!(old.digest, new.digest);
        assert_eq!(new.record.prior_draft.unwrap().content, "较早");
        assert_eq!(new.record.before.unwrap(), [255, 254, 65, 0]);
        for (key, value) in [
            ("version", json!(3)),
            ("format", json!("other")),
            ("sha256", json!("a")),
            ("extra", json!(true)),
        ] {
            let mut v: Value = serde_json::from_slice(&wrapped).unwrap();
            v[key] = value;
            assert!(parse(&serde_json::to_vec(&v).unwrap()).is_err());
        }
        let modified = String::from_utf8(wrapped).unwrap().replace("较早", "变更");
        assert!(parse(modified.as_bytes()).is_err());
    }

    #[test]
    fn rejects_truncation_encoding_size_ambiguous_fields_and_inconsistent_sources() {
        let raw = legacy();
        for bytes in [&raw[..raw.len() - 1], &[255, 254], &vec![32; LIMIT + 1]] {
            assert!(parse(bytes).is_err());
        }
        let duplicate =
            String::from_utf8(raw.clone())
                .unwrap()
                .replacen('{', r#"{"before":[],"#, 1);
        assert!(parse(duplicate.as_bytes()).is_err());
        for (field, value) in [
            ("/tree", json!("file:///data")),
            ("/tree", json!("content://a/tree/../x")),
            ("/tree", json!("content://a/tree/bad%G0")),
            (
                "/log",
                json!([1, "书/正文/一.md", "chapter", "正文", 1, "id", "name"]),
            ),
            ("/before", Value::Null),
            ("/before", json!([256])),
            ("/log/version", json!(0)),
            ("/log/kind", json!("other")),
            ("/log/relPath", json!("../a.md")),
            ("/log/deviceName", json!("a\nb")),
            ("/prior_draft/relPath", json!("别的.md")),
        ] {
            let mut v: Value = serde_json::from_slice(&raw).unwrap();
            *v.pointer_mut(field).unwrap() = value;
            assert!(parse(&serde_json::to_vec(&v).unwrap()).is_err(), "{field}");
        }
    }

    #[test]
    fn preview_expires_import_is_independent_and_deduplicates_by_payload() {
        let (data, journal) = fixture();
        journal.write("不能替换").unwrap();
        let mut preview = Preview::default();
        let bytes = legacy();
        let digest = sha256_hex(&bytes);
        let id = preview.pick(bytes.clone()).unwrap().id;
        assert!(!root(&data).exists());
        assert!(preview.store(&data, &id, |_| Err(io("空间不足"))).is_err());
        assert!(saved(&data, &digest).is_err());
        let v2 = wrap(&bytes).unwrap();
        let next = preview.pick(v2.clone()).unwrap().id;
        preview.release(&id);
        assert!(preview.get(&id).is_err());
        assert!(preview.store(&data, &next, |_| Ok(())).unwrap());
        preview.release(&next);
        assert!(preview.get(&next).is_err());
        let reopened = preview.pick(bytes).unwrap().id;
        preview.release(&id);
        assert_ne!(id, reopened);
        let id = reopened;
        assert!(!preview.store(&data, &id, |_| panic!()).unwrap());
        assert_eq!(saved(&data, &digest).unwrap(), v2);
        let selection = format!("import/{digest}/{}", sha256_hex(&v2));
        assert_eq!(center::read(&data, &selection).unwrap().len(), 3);
        let (stem, raw) = center::export(&data, &selection, center::Version::Before).unwrap();
        assert_eq!(raw, [255, 254, 65, 0]);
        assert!(stem.starts_with("恢复-导入-"));
        assert!(center::remove_archive(&data, &selection, || Ok(vec![])).is_err());
        assert_eq!(center::backup(&data, &selection).unwrap(), v2);
        let path = root(&data).join(format!("{digest}.json"));
        fs::write(&path, "conflict").unwrap();
        assert!(center::read(&data, &selection).is_err());
        assert!(preview.store(&data, &id, |_| Ok(())).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"conflict");
        assert_eq!(journal.read().unwrap().unwrap().log.content, "不能替换");
        fs::remove_dir_all(data).unwrap();
    }
}
