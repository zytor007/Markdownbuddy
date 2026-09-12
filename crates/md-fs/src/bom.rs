//! BOM（字节序标记）探测与保留。
//!
//! Windows 上带着 BOM 的 Markdown 文件并不少见（记事本"另存为 UTF-8"长期默认
//! 加 BOM，PowerShell 5 的 `Out-File` 也是）。
//!
//! 处理原则只有一条：**探测到什么就写回什么**。
//!
//! * 有 BOM 的文件，保存后仍然有 BOM —— 擅自删掉会让下一次 diff 显示第一行被改
//! * 没有 BOM 的文件，保存后仍然没有 —— 擅自加上会污染整个仓库
//!
//! 注意 UTF-16 的 BOM 同时承担另一个职责：它就是编码本身的第一手证据，
//! 比任何统计探测都可靠。

/// 文件开头的 BOM 种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Bom {
    /// 没有 BOM。
    #[default]
    None,
    /// UTF-8 BOM：`EF BB BF`。
    Utf8,
    /// UTF-16 小端 BOM：`FF FE`。
    Utf16Le,
    /// UTF-16 大端 BOM：`FE FF`。
    Utf16Be,
}

impl Bom {
    /// UTF-8 BOM 的字节序列。
    pub const UTF8: &'static [u8] = b"\xEF\xBB\xBF";
    /// UTF-16LE BOM 的字节序列。
    pub const UTF16_LE: &'static [u8] = b"\xFF\xFE";
    /// UTF-16BE BOM 的字节序列。
    pub const UTF16_BE: &'static [u8] = b"\xFE\xFF";

    /// 探测文件开头的 BOM。
    ///
    /// 先判 UTF-8 BOM：它更长，且 `EF BB BF` 不会被误判成其它编码。
    #[must_use]
    pub fn detect(bytes: &[u8]) -> Self {
        if bytes.starts_with(Self::UTF8) {
            Self::Utf8
        } else if bytes.starts_with(Self::UTF16_LE) {
            Self::Utf16Le
        } else if bytes.starts_with(Self::UTF16_BE) {
            Self::Utf16Be
        } else {
            Self::None
        }
    }

    /// BOM 的字节序列。[`Bom::None`] 返回空切片。
    #[must_use]
    pub const fn as_bytes(self) -> &'static [u8] {
        match self {
            Self::None => b"",
            Self::Utf8 => Self::UTF8,
            Self::Utf16Le => Self::UTF16_LE,
            Self::Utf16Be => Self::UTF16_BE,
        }
    }

    /// BOM 占用的字节数。
    ///
    /// 没有 `is_empty` 配套 —— 这个类型表达的是"哪种 BOM"，不是容器。
    /// 想问"有没有 BOM"请用 [`Bom::is_present`]，语义更贴切。
    #[must_use]
    #[allow(clippy::len_without_is_empty)]
    pub const fn len(self) -> usize {
        self.as_bytes().len()
    }

    /// 是否带 BOM。
    #[must_use]
    pub const fn is_present(self) -> bool {
        !matches!(self, Self::None)
    }

    /// 用于日志与状态栏的名字。
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Utf8 => "UTF-8 BOM",
            Self::Utf16Le => "UTF-16LE BOM",
            Self::Utf16Be => "UTF-16BE BOM",
        }
    }
}

impl core::fmt::Display for Bom {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.label())
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

    #[test]
    fn detects_each_variant() {
        assert_eq!(Bom::detect(b""), Bom::None);
        assert_eq!(Bom::detect(b"plain text"), Bom::None);
        assert_eq!(Bom::detect(b"\xEF\xBB\xBF# title"), Bom::Utf8);
        assert_eq!(Bom::detect(b"\xFF\xFEf\x00i\x00"), Bom::Utf16Le);
        assert_eq!(Bom::detect(b"\xFE\xFF\x00f\x00i"), Bom::Utf16Be);
    }

    #[test]
    fn utf8_bom_wins_over_utf16_prefixes() {
        // EF BB BF 不以 FF FE / FE FF 开头，两个分支互不干扰；
        // 这条用例锁住判定顺序不会被后人改反。
        assert_eq!(Bom::detect(Bom::UTF8), Bom::Utf8);
    }

    #[test]
    fn lengths_are_right() {
        assert_eq!(Bom::None.len(), 0);
        assert_eq!(Bom::Utf8.len(), 3);
        assert_eq!(Bom::Utf16Le.len(), 2);
        assert_eq!(Bom::Utf16Be.len(), 2);
    }

    #[test]
    fn partial_bom_is_not_a_bom() {
        // 截断的 BOM 不能算数，否则会把正文首字节吃掉
        assert_eq!(Bom::detect(b"\xEF\xBB"), Bom::None);
        assert_eq!(Bom::detect(b"\xFF"), Bom::None);
    }
}
