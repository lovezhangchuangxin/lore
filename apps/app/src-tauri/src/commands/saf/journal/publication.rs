//! Stream to a private sibling, then verify both its ownership and its bytes.
//! A replaced or externally edited sibling must survive failed cleanup.
use super::{CommandError, center, io, nonce, record, sync_dir};
use lore_core::text::same_file_snapshot;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufWriter, Write},
    path::Path,
};

struct Stage {
    file: fs::File,
    hash: Sha256,
    size: usize,
}

impl Write for Stage {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.file.write(buf)?;
        self.hash.update(&buf[..n]);
        self.size += n;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

impl Stage {
    fn verify(&self, path: &Path) -> Result<(), CommandError> {
        let meta = self.file.metadata().map_err(io)?;
        let same = || -> Result<(), CommandError> {
            let actual = fs::symlink_metadata(path).map_err(io)?;
            if actual.len() != self.size as u64
                || !same_file_snapshot(&meta, &actual).map_err(io)?
            {
                return Err(io("本机恢复暂存对象已变化，请保留并核对原件"));
            }
            Ok(())
        };
        same()?;
        let (_, digest) = record::copy_file(path, std::io::sink(), self.size)?;
        if digest != record::hex(&self.hash.clone().finalize()) {
            return Err(io("本机恢复暂存内容已变化，请保留并核对原件"));
        }
        same()
    }
}

pub(super) fn publish_private<T>(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut dyn Write) -> Result<(), CommandError>,
    verify: impl FnOnce(&Path) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let dir = path.parent().ok_or_else(|| io("无效的记录位置"))?;
    if !center::regular_dir(dir) {
        return Err(io("恢复目录不可用"));
    }
    let tmp = dir.join(format!(".saf-{}.tmp", nonce()));
    let mut stage = Stage {
        file: fs::File::create_new(&tmp).map_err(io)?,
        hash: Sha256::new(),
        size: 0,
    };
    let result = (|| {
        let mut out = BufWriter::with_capacity(65536, &mut stage);
        write(&mut out)?;
        out.flush().map_err(io)?;
        drop(out);
        stage.file.sync_all().map_err(io)?;
        let original = replace
            .then(|| fs::symlink_metadata(path).map_err(io))
            .transpose()?;
        let verified = verify(&tmp)?;
        stage.verify(&tmp)?;
        if let Some(original) = original {
            if !same_file_snapshot(&original, &fs::symlink_metadata(path).map_err(io)?)
                .map_err(io)?
            {
                return Err(io("提交期间本机恢复记录已变化，请先核对原件"));
            }
            fs::rename(&tmp, path).map_err(io)?;
        } else {
            #[cfg(any(target_os = "android", target_os = "linux", target_os = "macos"))]
            {
                use rustix::fs::{CWD, RenameFlags, renameat_with};
                renameat_with(CWD, &tmp, CWD, path, RenameFlags::NOREPLACE).map_err(io)?;
            }
            #[cfg(not(any(target_os = "android", target_os = "linux", target_os = "macos")))]
            fs::hard_link(&tmp, path).map_err(io)?;
        }
        sync_dir(dir)
            .and_then(|()| stage.verify(path))
            .map_err(|e| {
                CommandError::new(
                    "unconfirmed",
                    format!("本机恢复记录发布后无法核对。{}", e.message),
                )
            })?;
        Ok(verified)
    })();
    if stage.verify(&tmp).is_ok()
        && let Err(e) = fs::remove_file(tmp)
    {
        log::warn!("无法清理本次恢复暂存文件: {e}");
    }
    result
}
