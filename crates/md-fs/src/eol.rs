//! 行尾符探测与**逐行**保留。
//!
//! 大多数工具的处理方式是"探测出主流行尾符，全文件统一"。这对 MarkdownBuddy
//! 是不能接受的：一个文件里只要有两行是 `LF`、其余是 `CRLF`（合并冲突、跨平台
//! 协作、`.gitattributes` 配错都会造成），统一化就会把这两行也改掉。
//!
//! 用户的 diff 会因此变红一片，而用户什么都没编辑过。
//!
//! 所以这里记的是**每一个换行对应的原始行尾**，写回时逐个还原。新增的行才用主流行尾。

/// 行尾符。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum LineEnding {
    /// `\n` —— Unix 系。
    #[default]
    Lf,
    /// `\r\n` —— Windows 系。
    CrLf,
    /// `\r` —— Classic Mac（OS 9 及更早）。罕见，但绝不能写坏。
    Cr,
}

impl LineEnding {
    /// 全部变体，按探测优先级排列（并列时取靠前者）。
    pub const ALL: [Self; 3] = [Self::Lf, Self::CrLf, Self::Cr];

    /// 行尾符**本身**，例如 `"\n"`。
    ///
    /// 这是要写进文件的东西，不是给人看的。要展示给用户请看
    /// [`LineEnding::label`]（`LF`）或 [`LineEnding::escaped`]（`\n`）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
            Self::Cr => "\r",
        }
    }

    /// 转义后的字面量，例如 `"\\n"`。用于日志与断言消息。
    ///
    /// 直接把真实换行打进日志会让一条记录变成两行，反而看不清。
    #[must_use]
    pub const fn escaped(self) -> &'static str {
        match self {
            Self::Lf => "\\n",
            Self::CrLf => "\\r\\n",
            Self::Cr => "\\r",
        }
    }

    /// 行尾符对应的字节。
    #[must_use]
    pub const fn as_bytes(self) -> &'static [u8] {
        match self {
            Self::Lf => b"\n",
            Self::CrLf => b"\r\n",
            Self::Cr => b"\r",
        }
    }

    /// 人类可读的名字，用于状态栏与设置项。
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Lf => "LF",
            Self::CrLf => "CRLF",
            Self::Cr => "CR",
        }
    }
}

impl core::fmt::Display for LineEnding {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.label())
    }
}

/// 把任意行尾统一成 `\n`。
///
/// `\r\n` 与单独的 `\r` 都会变成 `\n`。编辑内核（CodeMirror 6）按 `\n` 工作，
/// 这样它对行号的认知才不会出错。
#[must_use]
pub fn normalize_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            // CRLF 只发一个 \n
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

/// 记录每个换行符原始行尾的映射表。
///
/// 与规范化后的文本配合使用：规范化文本里第 `k` 个 `\n` 的行尾，
/// 就是本表第 `k` 项。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LineEndingMap {
    per_break: Vec<LineEnding>,
    dominant: LineEnding,
}

impl LineEndingMap {
    /// 造一张"全部换行都是同一种行尾"的映射表。
    ///
    /// 只给用户**显式**执行"转换行尾"时使用。正常打开 / 保存流程永远不会
    /// 造出统一映射 —— 那正是会毁掉混合行尾文件的行为。
    #[must_use]
    pub fn uniform(eol: LineEnding, breaks: usize) -> Self {
        Self {
            per_break: vec![eol; breaks],
            dominant: eol,
        }
    }

    /// 解析原文，返回规范化文本与行尾映射。
    #[must_use]
    pub fn parse(text: &str) -> (String, Self) {
        let mut normalized = String::with_capacity(text.len());
        let mut per_break = Vec::new();
        let mut counts = Counts::default();

        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            let eol = match c {
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                        LineEnding::CrLf
                    } else {
                        LineEnding::Cr
                    }
                }
                '\n' => LineEnding::Lf,
                _ => {
                    normalized.push(c);
                    continue;
                }
            };
            counts.bump(eol);
            per_break.push(eol);
            normalized.push('\n');
        }

        let map = Self {
            per_break,
            dominant: counts.dominant(),
        };
        (normalized, map)
    }

    /// 主流行尾符。文件不含任何换行时返回 [`LineEnding::Lf`]。
    #[must_use]
    pub const fn dominant(&self) -> LineEnding {
        self.dominant
    }

    /// 记录的换行个数。
    #[must_use]
    pub fn break_count(&self) -> usize {
        self.per_break.len()
    }

    /// 文件是否为混合行尾（存在一种以上）。
    ///
    /// 状态栏用它提示用户 —— 但**绝不主动"帮"用户统一**。
    #[must_use]
    pub fn is_mixed(&self) -> bool {
        let Some(first) = self.per_break.first().copied() else {
            return false;
        };
        self.per_break.iter().any(|eol| *eol != first)
    }

    /// 把规范化文本还原成原始行尾。
    ///
    /// 第 `k` 个换行用第 `k` 项原始行尾；超出记录范围（用户新增了行）才用 `fallback`。
    /// 传入的文本会先做一次 [`normalize_newlines`]，因此即便调用方漏了规范化也不会写坏。
    #[must_use]
    pub fn reline(&self, text: &str, fallback: LineEnding) -> String {
        let normalized = normalize_newlines(text);
        let mut out = String::with_capacity(normalized.len() + normalized.len() / 16);
        let mut break_index = 0usize;

        for c in normalized.chars() {
            if c == '\n' {
                let eol = self.per_break.get(break_index).copied().unwrap_or(fallback);
                out.push_str(eol.as_str());
                break_index += 1;
            } else {
                out.push(c);
            }
        }
        out
    }

    /// 单文件的主流行尾探测。用于展示，不用于写回。
    #[must_use]
    pub fn detect(text: &str) -> LineEnding {
        Self::parse(text).1.dominant
    }
}

#[derive(Default)]
struct Counts {
    lf: usize,
    crlf: usize,
    cr: usize,
}

impl Counts {
    fn bump(&mut self, eol: LineEnding) {
        match eol {
            LineEnding::Lf => self.lf += 1,
            LineEnding::CrLf => self.crlf += 1,
            LineEnding::Cr => self.cr += 1,
        }
    }

    fn of(&self, eol: LineEnding) -> usize {
        match eol {
            LineEnding::Lf => self.lf,
            LineEnding::CrLf => self.crlf,
            LineEnding::Cr => self.cr,
        }
    }

    /// 取出现次数最多的行尾；并列时取 [`LineEnding::ALL`] 中靠前的那个。
    fn dominant(&self) -> LineEnding {
        let mut best = LineEnding::Lf;
        let mut best_count = 0usize;
        for eol in LineEnding::ALL {
            let n = self.of(eol);
            if n > best_count {
                best_count = n;
                best = eol;
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use super::*;

    #[test]
    fn as_str_is_the_real_ending_and_escaped_is_the_visible_one() {
        // 这两者极易混淆：`as_str` 是要写进文件的真实字符，
        // `escaped` 是给人看的。"\\n" 是两个字符，"\n" 是一个。
        assert_eq!(LineEnding::Lf.as_str(), "\n");
        assert_eq!(LineEnding::CrLf.as_str(), "\r\n");
        assert_eq!(LineEnding::Cr.as_str(), "\r");

        assert_eq!(LineEnding::Lf.escaped(), "\\n");
        assert_eq!(LineEnding::CrLf.escaped(), "\\r\\n");
        assert_eq!(LineEnding::Cr.escaped(), "\\r");

        assert_eq!(LineEnding::Lf.escaped().len(), 2);
        assert_eq!(LineEnding::Lf.as_str().len(), 1);
    }

    #[test]
    fn as_bytes_agrees_with_as_str() {
        for eol in LineEnding::ALL {
            assert_eq!(eol.as_str().as_bytes(), eol.as_bytes());
        }
    }

    #[test]
    fn uniform_map_produces_a_single_style() {
        let map = LineEndingMap::uniform(LineEnding::CrLf, 2);
        assert_eq!(map.dominant(), LineEnding::CrLf);
        assert!(!map.is_mixed());
        assert_eq!(map.reline("a\nb\n", LineEnding::Lf), "a\r\nb\r\n");
    }

    #[test]
    fn normalize_handles_all_three_styles() {
        assert_eq!(normalize_newlines("a\r\nb\nc\rd"), "a\nb\nc\nd");
        assert_eq!(normalize_newlines("a\r\r\nb"), "a\n\nb");
        assert_eq!(normalize_newlines(""), "");
    }

    #[test]
    fn parse_then_reline_is_byte_exact() {
        for original in [
            "a\nb\nc\n",
            "a\r\nb\r\nc\r\n",
            "a\rb\rc\r",
            "a\r\nb\nc\rd\r\n",
            "",
            "\n",
            "no trailing newline",
        ] {
            let (normalized, map) = LineEndingMap::parse(original);
            let restored = map.reline(&normalized, map.dominant());
            assert_eq!(restored, original, "round-trip failed for {original:?}");
        }
    }

    #[test]
    fn mixed_endings_survive_roundtrip() {
        // 一个合并冲突文件：第一行 LF，其余 CRLF。
        let original = "line one\nline two\r\nline three\r\n";
        let (normalized, map) = LineEndingMap::parse(original);

        assert!(map.is_mixed());
        assert_eq!(map.dominant(), LineEnding::CrLf);
        assert_eq!(map.break_count(), 3);

        assert_eq!(map.reline(&normalized, map.dominant()), original);
    }

    #[test]
    fn new_lines_inherit_the_dominant_ending() {
        let (_, map) = LineEndingMap::parse("a\r\nb\r\n");
        // 用户在末尾新增了一行。
        let edited = "a\nb\nc";
        assert_eq!(map.reline(edited, map.dominant()), "a\r\nb\r\nc");
    }

    #[test]
    fn removed_lines_drop_their_recorded_endings() {
        let (_, map) = LineEndingMap::parse("a\r\nb\r\nc\r\n");
        // 删掉了中间一行：只剩两个换行，第三个原始行尾被丢弃。
        assert_eq!(map.reline("a\nc", map.dominant()), "a\r\nc");
    }

    #[test]
    fn reline_tolerates_un_normalized_input() {
        let (_, map) = LineEndingMap::parse("a\r\nb\r\n");
        // 调用方没规范化就直接传进来，也必须写对。
        assert_eq!(map.reline("a\r\nb\r\n", map.dominant()), "a\r\nb\r\n");
    }

    #[test]
    fn dominant_picks_the_majority() {
        assert_eq!(LineEndingMap::detect("a\r\nb\r\nc\n"), LineEnding::CrLf);
        assert_eq!(LineEndingMap::detect("a\nb\nc\r\n"), LineEnding::Lf);
        // 无换行时退化为 LF，避免写出空文件时凭空引入 CR
        assert_eq!(LineEndingMap::detect("single line"), LineEnding::Lf);
        // 并列时取 ALL 中靠前的 LF
        assert_eq!(LineEndingMap::detect("a\nb\r\n"), LineEnding::Lf);
    }

    #[test]
    fn lone_cr_is_preserved() {
        let original = "old\rclassic\rmac\r";
        let (normalized, map) = LineEndingMap::parse(original);
        assert_eq!(map.dominant(), LineEnding::Cr);
        assert_eq!(normalized, "old\nclassic\nmac\n");
        assert_eq!(map.reline(&normalized, map.dominant()), original);
    }
}
