pub mod error;
pub mod font_file;
pub mod ipc;
pub mod path;
pub mod text;

pub use error::CoreError;
pub use font_file::{FontError, FontFormat, MAX_FONT_BYTES, StoredFont};
pub use ipc::OpenChapterMeta;
pub use path::{
    ChapterLocation, chapter_location, format_numeral, is_numeral, md_stem, natural_cmp,
    parse_numeral, title_from_content,
};
pub use text::{
    NewlineKind, Normalization, SaveResult, TextFile, mtime_ms, read_text_file, read_title,
    write_bytes_atomic, write_text_atomic, write_text_new,
};
