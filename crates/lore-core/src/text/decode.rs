//! Finding out a file's encoding and decoding it to UTF-8 with LF line
//! endings.

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE};

use super::NewlineKind;

pub(super) struct DecodedText {
    pub(super) text: String,
    pub(super) encoding: String,
    pub(super) bom: bool,
    pub(super) lossy: bool,
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut lossy = !bytes.len().is_multiple_of(2);
    let usable = bytes.len() - bytes.len() % 2;
    let units = bytes[..usable].as_chunks::<2>().0.iter().map(|pair| {
        if little_endian {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        }
    });
    let mut text = String::new();
    for decoded in char::decode_utf16(units) {
        match decoded {
            Ok(ch) => text.push(ch),
            Err(_) => {
                lossy = true;
                text.push('\u{FFFD}');
            }
        }
    }
    if text.contains('\0') {
        lossy = true;
    }
    (text, lossy)
}

fn decode_utf32(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut lossy = !bytes.len().is_multiple_of(4);
    let usable = bytes.len() - bytes.len() % 4;
    let mut text = String::new();
    for chunk in bytes[..usable].as_chunks::<4>().0 {
        let value = if little_endian {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        };
        match char::from_u32(value) {
            Some(ch) => text.push(ch),
            None => {
                lossy = true;
                text.push('\u{FFFD}');
            }
        }
    }
    if text.contains('\0') {
        lossy = true;
    }
    (text, lossy)
}

/// Detect BOM-less UTF-16 by where NUL bytes fall: ASCII and newlines in
/// UTF-16LE have their zero high byte at odd offsets, and vice versa for BE.
fn guess_bomless_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let sample_len = bytes.len().min(4096) & !1;
    let mut even_zeros = 0usize;
    let mut odd_zeros = 0usize;
    for (index, &byte) in bytes[..sample_len].iter().enumerate() {
        if byte == 0 {
            if index % 2 == 0 {
                even_zeros += 1;
            } else {
                odd_zeros += 1;
            }
        }
    }
    if odd_zeros > even_zeros {
        Some(UTF_16LE)
    } else if even_zeros > odd_zeros {
        Some(UTF_16BE)
    } else {
        None
    }
}

/// A UTF-8 text with a few damaged bytes, as a file broken in transfer or
/// saved with a stray byte in it is: fewer than a tenth of its 100-byte
/// windows hold an invalid sequence, and the valid text has characters beyond
/// ASCII, which every encoding reads alike.
fn mostly_utf8(bytes: &[u8]) -> bool {
    const WINDOW: usize = 100;
    let windows = bytes.len().div_ceil(WINDOW);
    let mut damaged = 0usize;
    // Every window before this one is counted.
    let mut counted_to = 0usize;
    let mut multibyte = 0usize;
    let mut at = 0usize;
    while at < bytes.len() {
        let error = match std::str::from_utf8(&bytes[at..]) {
            Ok(text) => {
                multibyte += text.chars().filter(|ch| !ch.is_ascii()).count();
                break;
            }
            Err(error) => error,
        };
        let valid = at + error.valid_up_to();
        multibyte += bytes[at..valid]
            .iter()
            .filter(|&&byte| byte >= 0x80)
            .count();
        let invalid = valid + error.error_len().unwrap_or(bytes.len() - valid);
        let first = (valid / WINDOW).max(counted_to);
        let last = (invalid - 1) / WINDOW;
        if last >= first {
            damaged += last - first + 1;
            counted_to = last + 1;
        }
        // Text in another encoding fails early and often: once a tenth of all
        // windows is damaged the file cannot pass, so stop reading it.
        if damaged * 10 >= windows {
            return false;
        }
        at = invalid;
    }
    damaged * 10 < windows && multibyte >= 16
}

pub(super) fn decode_bytes(bytes: &[u8]) -> DecodedText {
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        let (text, lossy) = decode_utf32(&bytes[4..], true);
        return DecodedText {
            text,
            encoding: "UTF-32LE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        let (text, lossy) = decode_utf32(&bytes[4..], false);
        return DecodedText {
            text,
            encoding: "UTF-32BE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (text, lossy) = match std::str::from_utf8(&bytes[3..]) {
            Ok(text) => (text.to_string(), text.contains('\0')),
            Err(_) => (String::from_utf8_lossy(&bytes[3..]).into_owned(), true),
        };
        return DecodedText {
            text,
            encoding: "UTF-8".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, lossy) = decode_utf16(&bytes[2..], true);
        return DecodedText {
            text,
            encoding: "UTF-16LE".to_string(),
            bom: true,
            lossy,
        };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, lossy) = decode_utf16(&bytes[2..], false);
        return DecodedText {
            text,
            encoding: "UTF-16BE".to_string(),
            bom: true,
            lossy,
        };
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return DecodedText {
            text: text.to_string(),
            encoding: "UTF-8".to_string(),
            bom: false,
            lossy: text.contains('\0'),
        };
    }
    if mostly_utf8(bytes) {
        return DecodedText {
            text: String::from_utf8_lossy(bytes).into_owned(),
            encoding: "UTF-8".to_string(),
            bom: false,
            lossy: true,
        };
    }
    if let Some(encoding) = guess_bomless_utf16(bytes) {
        let (text, lossy) = if encoding == UTF_16LE {
            decode_utf16(bytes, true)
        } else {
            decode_utf16(bytes, false)
        };
        return DecodedText {
            text,
            encoding: encoding.name().to_string(),
            bom: false,
            lossy,
        };
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    let encoding = detector.guess(None, chardetng::Utf8Detection::Allow);
    let (decoded, had_errors) = encoding.decode_without_bom_handling(bytes);
    let lossy = had_errors || decoded.contains('\0');
    DecodedText {
        text: decoded.into_owned(),
        encoding: encoding.name().to_string(),
        bom: false,
        lossy,
    }
}

pub(super) fn normalize_newlines(text: &str) -> (String, NewlineKind) {
    let has_crlf = text.contains("\r\n");
    let without_crlf = text.replace("\r\n", "\n");
    if without_crlf.contains('\r') {
        (without_crlf.replace('\r', "\n"), NewlineKind::Cr)
    } else if has_crlf {
        (without_crlf, NewlineKind::Crlf)
    } else {
        (without_crlf, NewlineKind::Lf)
    }
}
