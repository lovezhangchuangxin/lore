use std::{fs, path::Path};

use crate::path::{check, io, valid_id, valid_name};
use crate::{ModCatalog, ModEntry, ModError, OfficialMods};

const INSTALLED: &str = "installed-mods";

fn present(path: &Path) -> Result<bool, ModError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io(path, e)),
    }
}

fn directories(dir: &Path, warnings: &mut Vec<String>) -> Vec<String> {
    let mut names = Vec::new();
    let entries = match check(dir, true).and_then(|()| fs::read_dir(dir).map_err(|e| io(dir, e))) {
        Ok(entries) => entries,
        Err(e) => {
            warnings.push(e.to_string());
            return names;
        }
    };
    for entry in entries {
        match entry {
            Ok(item) => match item.file_name().into_string() {
                Ok(name) if item.file_type().is_ok_and(|t| t.is_dir()) => names.push(name),
                _ => warnings.push(format!("已跳过异常 Mod 路径：{}", item.path().display())),
            },
            Err(e) => warnings.push(io(dir, e).to_string()),
        }
    }
    names.sort();
    names
}

fn installed(dir: &Path, id: &str, version: &str) -> Result<ModEntry, ModError> {
    let entry = ModEntry::open(dir, false)?;
    if entry.id != id || entry.version != version {
        return Err(ModError::invalid_mod(format!(
            "Mod 清单与目录不符：{}",
            dir.display()
        )));
    }
    Ok(entry)
}

fn data_root(data: Option<&Path>) -> Result<&Path, ModError> {
    data.ok_or_else(|| ModError::io("无法定位应用数据目录，已跳过第三方 Mod"))
}

/// The embedded catalog is usable even when app data cannot be located or read.
pub fn collect_mods(data: Option<&Path>, bundled: &OfficialMods) -> ModCatalog {
    let mut catalog = ModCatalog {
        entries: bundled.0.values().map(|(entry, _)| entry.clone()).collect(),
        warnings: Vec::new(),
    };
    if let Err(error) = data_root(data).and_then(|data| scan_installed(data, bundled, &mut catalog))
    {
        catalog.warnings.push(error.to_string());
    }
    catalog
}

/// Enumerate only the two npm layouts, never arbitrary package data.
fn scan_installed(
    data: &Path,
    bundled: &OfficialMods,
    catalog: &mut ModCatalog,
) -> Result<(), ModError> {
    if !present(data)? {
        return Ok(());
    }
    check(data, true)?;
    let warnings = &mut catalog.warnings;
    let old = data.join("mods");
    match present(&old) {
        Ok(true) => warnings.push(format!(
            "旧 Mod 目录已保留，未自动加载。请核对后将需要的第三方包按包名和版本放入 {INSTALLED}/。原目录：{}",
            old.display()
        )),
        Err(error) => warnings.push(error.to_string()),
        Ok(false) => (),
    }
    let root = data.join(INSTALLED);
    if !present(&root)? {
        return Ok(());
    }
    let mut ids = Vec::new();
    for name in directories(&root, warnings) {
        if name.strip_prefix('@').is_some_and(valid_name) {
            for child in directories(&root.join(&name), warnings) {
                ids.push(format!("{name}/{child}"));
            }
        } else {
            ids.push(name);
        }
    }
    for id in ids {
        if !valid_id(&id) || bundled.0.contains_key(&id) {
            warnings.push(format!("Mod 包名无效或与官方包重名，保留并跳过：{id}"));
            continue;
        }
        let base = root.join(&id);
        let mut versions = Vec::new();
        for version in directories(&base, warnings) {
            let dir = base.join(&version);
            let Ok(parsed) = semver::Version::parse(&version) else {
                warnings.push(format!("已保留并跳过未知目录：{}", dir.display()));
                continue;
            };
            match installed(&dir, &id, &version).and_then(|entry| {
                entry.script(&dir)?;
                Ok(entry)
            }) {
                Ok(entry) => versions.push((parsed, entry)),
                Err(e) => warnings.push(format!("已跳过 {id}@{version}（{e}）")),
            }
        }
        // The host owns the full manifest schema. Give it candidates in priority
        // order so malformed metadata cannot hide a working older version.
        versions.sort_by(|(a, _), (b, _)| b.cmp_precedence(a));
        catalog
            .entries
            .extend(versions.into_iter().map(|(_, entry)| entry));
    }
    Ok(())
}

/// A vanished official package must never resolve to installed JavaScript
/// between listing and loading (including during a development rebuild).
pub fn read_mod_file(
    data: Option<&Path>,
    bundled: &OfficialMods,
    id: &str,
    version: &str,
    relative: &str,
    official: bool,
) -> Result<String, ModError> {
    let changed = || {
        ModError::invalid_mod(format!(
            "Mod 来源、版本或入口已改变，请重新加载：{id}@{version}"
        ))
    };
    if let Some((entry, script)) = bundled.0.get(id) {
        if !official || entry.version != version || entry.entry()? != relative {
            return Err(changed());
        }
        return Ok(script.clone());
    }
    if official || !valid_id(id) || semver::Version::parse(version).is_err() {
        return Err(changed());
    }
    let data = data_root(data)?;
    check(data, true)?;
    let mut dir = data.join(INSTALLED);
    check(&dir, true)?;
    for part in id.split('/') {
        dir.push(part);
        check(&dir, true)?;
    }
    dir.push(version);
    let entry = installed(&dir, id, version)?;
    if entry.entry()? != relative {
        return Err(changed());
    }
    entry.script(&dir)
}
