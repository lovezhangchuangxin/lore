//! What an import reports: the facts about the source file that every
//! import gives.

use crate::model::ImportReport;

pub(super) fn base_report(
    file: &lore_core::TextFile,
    chapters: usize,
    volumes: usize,
    is_book: bool,
    fallback: bool,
) -> ImportReport {
    let mut warnings = Vec::new();
    if file.lossy {
        warnings
            .push("源文件存在无法可靠解码的字节，部分字符已替换为 �。源文件未被修改。".to_string());
    }
    ImportReport {
        source_encoding: file.encoding.clone(),
        source_newline: file.newline,
        source_bom: file.bom,
        lossy: file.lossy,
        chapters,
        volumes,
        is_book,
        used_fallback: fallback,
        warnings,
    }
}
