use std::cmp::Ordering;
use std::path::{Component, Path};

/// Where a chapter lives under `正文/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChapterLocation {
    /// Volume folder name, if the chapter is inside a volume.
    pub volume: Option<String>,
    /// File name without extension, as it appears on disk.
    pub file_stem: String,
}

/// Classify a book-relative path as a chapter path.
///
/// Only `正文/*.md` and `正文/<卷>/*.md` are chapters (ADR-0007). Paths with
/// deeper nesting, other extensions, or traversal components return `None`.
pub fn chapter_location(rel_path: &Path) -> Option<ChapterLocation> {
    let mut names: Vec<String> = Vec::new();
    for component in rel_path.components() {
        match component {
            Component::Normal(os) => names.push(os.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    if names.len() < 2 || names.len() > 3 || names[0] != "正文" {
        return None;
    }
    let (volume, file) = if names.len() == 3 {
        (Some(names[1].clone()), &names[2])
    } else {
        (None, &names[1])
    };
    if file.starts_with('.') {
        return None;
    }
    let stem = md_stem(file)?;
    Some(ChapterLocation {
        volume,
        file_stem: stem,
    })
}

/// Return the file stem if `file_name` has a `.md` extension (case-insensitive).
pub fn md_stem(file_name: &str) -> Option<String> {
    let lower = file_name.to_ascii_lowercase();
    if !lower.ends_with(".md") || lower == ".md" {
        return None;
    }
    Some(file_name[..file_name.len() - 3].to_string())
}

/// Digit value of an ASCII, full-width or Chinese numeral character.
fn numeral_digit(ch: char) -> Option<u64> {
    match ch {
        '0'..='9' => Some(u64::from(ch as u32 - '0' as u32)),
        '０'..='９' => Some(u64::from(ch as u32 - '０' as u32)),
        '零' | '〇' => Some(0),
        '一' => Some(1),
        '二' | '两' => Some(2),
        '三' => Some(3),
        '四' => Some(4),
        '五' => Some(5),
        '六' => Some(6),
        '七' => Some(7),
        '八' => Some(8),
        '九' => Some(9),
        _ => None,
    }
}

/// Multiplier of `十` / `百` / `千` inside one 万 section.
fn numeral_unit(ch: char) -> Option<u64> {
    match ch {
        '十' => Some(10),
        '百' => Some(100),
        '千' => Some(1_000),
        _ => None,
    }
}

/// Multiplier of `万` / `亿`, which close the current section.
fn numeral_group(ch: char) -> Option<u64> {
    match ch {
        '万' => Some(10_000),
        '亿' => Some(100_000_000),
        _ => None,
    }
}

/// Whether `ch` takes part in a number: a digit or one of `十百千万亿`.
pub fn is_numeral(ch: char) -> bool {
    numeral_digit(ch).is_some() || numeral_unit(ch).is_some() || numeral_group(ch).is_some()
}

/// Value of a run of numeral characters: `十六`, `一百零五`, `二〇二六`, `1万2千`, `129`.
///
/// Returns `None` for an empty run, a character that is not a numeral, or a
/// value that does not fit in `u64`.
pub fn parse_numeral(text: &str) -> Option<u64> {
    if text.is_empty() {
        return None;
    }
    let mut total = 0u64;
    let mut section = 0u64;
    let mut digits = 0u64;
    for ch in text.chars() {
        if let Some(digit) = numeral_digit(ch) {
            digits = digits.checked_mul(10)?.checked_add(digit)?;
        } else if let Some(unit) = numeral_unit(ch) {
            section = section.checked_add(digits.max(1).checked_mul(unit)?)?;
            digits = 0;
        } else if ch == '万' {
            // `万` scales the section before it: `二千五百万` is 2500 万.
            section = section.checked_add(digits)?.checked_mul(10_000)?;
            digits = 0;
        } else if ch == '亿' {
            // `亿` closes everything before it: `三亿二千五百万` is 3 亿 and 2500 万.
            total = total
                .checked_add(section)?
                .checked_add(digits)?
                .checked_mul(100_000_000)?;
            section = 0;
            digits = 0;
        } else {
            // Anything else is not a numeral, so it cannot be part of a run.
            return None;
        }
    }
    total.checked_add(section)?.checked_add(digits)
}

const NUMERAL_DIGITS: [char; 10] = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/// Append one 0–9999 section; `leading` omits `一` before a leading `十`.
fn write_numeral_section(value: u64, leading: bool, out: &mut String) {
    let mut place = 1_000u64;
    let mut started = false;
    let mut pending_zero = false;
    while place > 0 {
        let digit = value / place % 10;
        if digit == 0 {
            pending_zero |= started;
        } else {
            if pending_zero {
                out.push('零');
                pending_zero = false;
            }
            if !(leading && !started && place == 10 && digit == 1) {
                out.push(NUMERAL_DIGITS[usize::try_from(digit).unwrap_or(0)]);
            }
            if place == 10 {
                out.push('十');
            } else if place == 100 {
                out.push('百');
            } else if place == 1_000 {
                out.push('千');
            }
            started = true;
        }
        place /= 10;
    }
}

/// Chinese numerals for a value: `10` → `十`, `21` → `二十一`, `105` → `一百零五`.
pub fn format_numeral(value: u32) -> String {
    if value == 0 {
        return "零".to_string();
    }
    let mut out = String::new();
    write_numeral(value, true, &mut out);
    out
}

/// Write `value > 0`; `leading` omits `一` before a leading `十` (`十`, not `一十`).
fn write_numeral(value: u32, leading: bool, out: &mut String) {
    let (high, rest, group) = if value >= 100_000_000 {
        (value / 100_000_000, value % 100_000_000, '亿')
    } else if value >= 10_000 {
        (value / 10_000, value % 10_000, '万')
    } else {
        write_numeral_section(u64::from(value), leading, out);
        return;
    };
    write_numeral(high, leading, out);
    out.push(group);
    if rest > 0 {
        // An empty 千 (after 万) or 千万 (after 亿) place reads as 零.
        let occupied_from = if group == '亿' { 10_000_000 } else { 1_000 };
        if rest < occupied_from {
            out.push('零');
        }
        write_numeral(rest, false, out);
    }
}

/// Split off the leading run of numeral characters.
fn numeral_run(text: &str) -> (&str, &str) {
    let end = text
        .char_indices()
        .find(|(_, ch)| !is_numeral(*ch))
        .map_or(text.len(), |(index, _)| index);
    text.split_at(end)
}

fn numeral_run_cmp(left: &str, right: &str) -> Ordering {
    match (parse_numeral(left), parse_numeral(right)) {
        (Some(lv), Some(rv)) if lv != rv => return lv.cmp(&rv),
        // Only an overflowing run fails to parse, and it is larger than any value.
        (None, Some(_)) => return Ordering::Greater,
        (Some(_), None) => return Ordering::Less,
        _ => {}
    }
    left.chars()
        .count()
        .cmp(&right.chars().count())
        .then_with(|| left.cmp(right))
}

/// Where a numeral run ranks among the other characters it is compared with.
///
/// Every run ranks at `0`, whatever script it is written in. The code points of
/// Chinese numerals do not follow their values, so ranking a run by its first
/// character would order `十字路口` < `五万元` by value but `五万元` < `刷题` <
/// `十字路口` by code point. ASCII digits keep their bytewise order, since every
/// other character ranks below `0` or above `9` either way.
const NUMERAL_RANK: char = '0';

fn rank(ch: char) -> char {
    if is_numeral(ch) { NUMERAL_RANK } else { ch }
}

/// Compare two names so that `第2章` sorts before `第10章` and `第七章` before `第十六章`.
///
/// Runs of numerals (ASCII digits, full-width digits and Chinese numerals such
/// as `十六` or `一百二十九`) are compared by value, so `一` through `四十五`
/// keep their order. Equal numbers put the shorter run first (`第1章` before
/// `第01章`), then compare bytewise; everything else compares bytewise (UTF-8
/// byte order matches code point order), a numeral run counting as `0`. Original
/// strings break remaining ties.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut left = a;
    let mut right = b;

    while let (Some(lc), Some(rc)) = (left.chars().next(), right.chars().next()) {
        if is_numeral(lc) && is_numeral(rc) {
            let (ln, lrest) = numeral_run(left);
            let (rn, rrest) = numeral_run(right);
            let numeric = numeral_run_cmp(ln, rn);
            if numeric != Ordering::Equal {
                return numeric;
            }
            left = lrest;
            right = rrest;
            continue;
        }
        let order = rank(lc).cmp(&rank(rc));
        if order != Ordering::Equal {
            return order;
        }
        left = &left[lc.len_utf8()..];
        right = &right[rc.len_utf8()..];
    }

    left.len().cmp(&right.len()).then_with(|| a.cmp(b))
}

/// First line `# 标题` wins; otherwise the file stem is the title.
pub fn title_from_content(content: &str, file_stem: &str) -> String {
    if let Some(first_line) = content.lines().next()
        && let Some(rest) = first_line.strip_prefix("# ")
    {
        let title = rest.trim();
        if !title.is_empty() {
            return title.to_string();
        }
    }
    file_stem.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_two_chapter_shapes() {
        assert_eq!(
            chapter_location(Path::new("正文/第1章 初入.md")),
            Some(ChapterLocation {
                volume: None,
                file_stem: "第1章 初入".into()
            })
        );
        assert_eq!(
            chapter_location(Path::new("正文/第一卷 起势/第3章 xxx.MD")),
            Some(ChapterLocation {
                volume: Some("第一卷 起势".into()),
                file_stem: "第3章 xxx".into()
            })
        );
        assert!(chapter_location(Path::new("正文/第一卷/深入/第4章.md")).is_none());
        assert!(chapter_location(Path::new("设定/人物.md")).is_none());
        assert!(chapter_location(Path::new("正文/笔记.txt")).is_none());
        assert!(chapter_location(Path::new("正文/../第1章.md")).is_none());
        assert!(chapter_location(Path::new("正文/.隐藏.md")).is_none());
    }

    #[test]
    fn natural_order() {
        let mut names = vec!["第10章", "第2章", "第1章", "第01章", "序章", "第3章"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            vec!["序章", "第1章", "第01章", "第2章", "第3章", "第10章"]
        );
    }

    #[test]
    fn natural_order_compares_chinese_numerals_by_value() {
        let mut names = vec![
            "第四十一章 第十四章 海岛上的战斗",
            "第十二章 第四章 真仙",
            "第九章 接连突破",
            "第十卷 第十章 这是藏宝殿",
            "第七章 定是动了情",
            "第十章 最强二人组",
            "第十六章 纪宁师弟",
            "第十二卷 第八章 玄武大神通",
            "第四十五章 梅花香",
            "第十一章 天仙的藏宝",
            "第六卷 破茧成蝶",
            "第二十五章 开辟紫府",
        ];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            vec![
                "第六卷 破茧成蝶",
                "第七章 定是动了情",
                "第九章 接连突破",
                "第十卷 第十章 这是藏宝殿",
                "第十章 最强二人组",
                "第十一章 天仙的藏宝",
                "第十二卷 第八章 玄武大神通",
                "第十二章 第四章 真仙",
                "第十六章 纪宁师弟",
                "第二十五章 开辟紫府",
                "第四十一章 第十四章 海岛上的战斗",
                "第四十五章 梅花香",
            ]
        );
    }

    #[test]
    fn natural_order_mixes_numeral_styles() {
        let mut names = vec!["第十章", "第9章", "第１０章", "第九章", "第10章"];
        names.sort_by(|a, b| natural_cmp(a, b));
        // Same value: the shorter run first, then bytewise.
        assert_eq!(
            names,
            vec!["第9章", "第九章", "第十章", "第10章", "第１０章"]
        );
        // A numeral on one side only keeps the bytewise order.
        assert_eq!(natural_cmp("a1", "ab"), Ordering::Less);
        assert_eq!(natural_cmp("第2章", "第2章x"), Ordering::Less);
    }

    #[test]
    fn natural_order_is_total_across_scripts() {
        // Every numeral run ranks at `0`, so a run never comes out on both
        // sides of the same character, and the result does not depend on the
        // order the names were in.
        let sorted = [
            "!important.md",
            "九型人格.md",
            "十字路口.md",
            "55条笔记.md",
            "五万元.md",
            "A整理法.md",
            "到货清单.md",
        ];
        let mut names = sorted;
        names.reverse();
        names.rotate_left(2);
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, sorted);
        assert_eq!(natural_cmp("九型人格.md", "55条笔记.md"), Ordering::Less);
        assert_eq!(natural_cmp("A整理法.md", "九型人格.md"), Ordering::Greater);
    }

    #[test]
    fn numerals_round_trip() {
        for (text, value) in [
            ("0", 0),
            ("129", 129),
            ("二〇二六", 2026),
            ("十", 10),
            ("十六", 16),
            ("二十", 20),
            ("两万", 20_000),
            ("一百零五", 105),
            ("一百二十九", 129),
            ("三千五百", 3_500),
            ("1万2千", 12_000),
            ("十万", 100_000),
            ("一万亿", 1_000_000_000_000),
            ("一亿零一万", 100_010_000),
            ("三亿二千五百万", 325_000_000),
        ] {
            assert_eq!(parse_numeral(text), Some(value), "{text}");
        }
        assert_eq!(parse_numeral(""), None);
        assert_eq!(parse_numeral("十六章"), None);
        assert_eq!(parse_numeral("99999999999999999999"), None);

        for value in 0..=2000 {
            let text = format_numeral(value);
            assert_eq!(parse_numeral(&text), Some(u64::from(value)), "{text}");
        }
        // Both 万 and 亿 in one number.
        for value in [100_010_000u32, 325_000_000, u32::MAX] {
            let text = format_numeral(value);
            assert_eq!(parse_numeral(&text), Some(u64::from(value)), "{text}");
        }
        for (value, text) in [
            (0, "零"),
            (10, "十"),
            (11, "十一"),
            (20, "二十"),
            (21, "二十一"),
            (100, "一百"),
            (105, "一百零五"),
            (110, "一百一十"),
            (1001, "一千零一"),
            (1010, "一千零一十"),
            (10_000, "一万"),
            (10_001, "一万零一"),
            (10_010, "一万零一十"),
            (11_000, "一万一千"),
            (100_000_001, "一亿零一"),
            (100_010_000, "一亿零一万"),
            (110_000_000, "一亿一千万"),
            (u32::MAX, "四十二亿九千四百九十六万七千二百九十五"),
        ] {
            assert_eq!(format_numeral(value), text);
        }
    }

    #[test]
    fn title_rules() {
        assert_eq!(title_from_content("# 初入\n\n正文", "第1章 初入"), "初入");
        assert_eq!(title_from_content("没有标题\n", "第2章"), "第2章");
        assert_eq!(title_from_content("#   \n", "第3章"), "第3章");
        assert_eq!(title_from_content("## 小节\n", "第4章"), "第4章");
        assert_eq!(title_from_content("  # 缩进标题\n", "第5章"), "第5章");
    }
}
