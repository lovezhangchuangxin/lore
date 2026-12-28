use crate::VaultError;
use crate::paths::{is_real_file, resolve_path, validate_rel};
use std::fs::File;
use std::io::Read;
use std::path::Path;

pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

/// Resolve only supported raster attachments. Raw HTML, SVG and remote URLs
/// never become resources of the application WebView.
pub fn validate_image_path(rel: &str) -> Result<(), VaultError> {
    validate_rel(rel)?;
    let extension = rel
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    if rel.contains(':')
        || !matches!(
            extension.as_deref(),
            Some("png" | "jpg" | "jpeg" | "webp" | "gif")
        )
    {
        return Err(VaultError::UnsupportedFormat(rel.to_owned()));
    }
    Ok(())
}

pub fn read_document_image(root: &Path, rel: &str) -> Result<Vec<u8>, VaultError> {
    validate_image_path(rel)?;
    let (path, _) = resolve_path(root, rel)?;
    if !is_real_file(&path) {
        return Err(VaultError::NotFound(rel.to_owned()));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take((MAX_IMAGE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(VaultError::UnsupportedFormat("图片超过 8 MiB".into()));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_vault;
    use std::fs;

    #[test]
    fn reads_only_bounded_local_attachments() {
        let root = temp_vault("markdown-image");
        fs::create_dir(root.join("素材")).unwrap();
        let path = root.join("素材/窗.PNG");
        fs::write(&path, [1, 2, 3]).unwrap();
        assert_eq!(
            read_document_image(&root, "素材/窗.PNG").unwrap(),
            [1, 2, 3]
        );
        for invalid in [
            "../窗.png",
            "/窗.jpg",
            ".lore/窗.png",
            "https://example.org/a.png",
            "a.svg",
            "b.md",
            "file:img.png",
        ] {
            assert!(validate_image_path(invalid).is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&path, root.join("指向.png")).unwrap();
            assert!(read_document_image(&root, "指向.png").is_err());
        }
        File::create(&path)
            .unwrap()
            .set_len((MAX_IMAGE_BYTES + 1) as u64)
            .unwrap();
        assert!(read_document_image(&root, "素材/窗.PNG").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
