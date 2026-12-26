use std::fs;
use std::path::{Path, PathBuf};

use crate::ModError;

pub(crate) fn valid_name(name: &str) -> bool {
    let first = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    name.bytes().next().is_some_and(first) && name.bytes().all(|b| first(b) || b"._-".contains(&b))
}

pub(crate) fn valid_id(id: &str) -> bool {
    match id.strip_prefix('@').and_then(|s| s.split_once('/')) {
        Some((scope, name)) => valid_name(scope) && valid_name(name),
        None => valid_name(id),
    }
}

pub(crate) fn io(path: &Path, error: std::io::Error) -> ModError {
    ModError::io(format!(
        "无法读取 Mod 文件或目录 {}（{error}）",
        path.display()
    ))
}

pub(crate) fn check(path: &Path, directory: bool) -> Result<(), ModError> {
    let meta = fs::symlink_metadata(path).map_err(|e| io(path, e))?;
    if (directory && meta.is_dir()) || (!directory && meta.is_file()) {
        Ok(())
    } else {
        Err(ModError::invalid_path(format!(
            "Mod 路径类型异常或为符号链接：{}",
            path.display()
        )))
    }
}

/// Resolve one package file, checking every component below the trusted root.
pub(crate) fn package_file(root: &Path, relative: &str) -> Result<PathBuf, ModError> {
    let mut path = root.to_owned();
    check(&path, true)?;
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        if matches!(part, "" | "." | "..")
            || part.contains(['\\', ':'])
            || part.chars().any(char::is_control)
        {
            return Err(ModError::invalid_path(format!(
                "无效的 Mod 相对路径：{relative}"
            )));
        }
        path.push(part);
        check(&path, parts.peek().is_some())?;
    }
    Ok(path)
}
