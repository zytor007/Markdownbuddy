//! 编码探测与解码 / 编码。
//!
//! ## 探测顺序（不许调换）
//!
//! 1. **BOM**：UTF-16 的 BOM 就是编码本身的第一手证据，比任何统计猜测都可靠；
//!    UTF-8 BOM 同样直接把问题变成确定的
//! 2. **严格 UTF-8**：用 [`core::str::from_utf8`] 试。成功即 UTF-8，无需猜测
//! 3. **统计探测**：只有前两步都失败才动用 [`chardetng`]。此时结果**不保证正确**，
//!    因此一律标记为非 UTF-8，自动保存随之关闭
//!
//! 这个顺序的关键在于：**绝大多数文件在第 2 步就结束了**。统计探测只在真正的
//! 老文件上运行，不会有机会"猜错"一个本来完全正常的 UTF-8 文件。

use crate::bom::Bom;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE};

/// 探测到的文件编码。
#[derive(Clone, Copy)]
pub enum FileEncoding {
    /// UTF-8，无 BOM。
    Utf8,
    /// UTF-8，带 BOM。
    Utf8Bom,
    /// UTF-16 小端，带 BOM。
    Utf16Le,
    /// UTF-16 大端，带 BOM。
    Utf16Be,
    /// 非 UTF-8 的传统编码，例如 `GBK` / `GB18030` / `Big5` / `Shift_JIS`。
    ///
    /// 这个变体是"危险"信号：解码结果不保证能无损还原，因此
    /// [`crate::Document::auto_save_allowed`] 会返回 `false`。
    Legacy(&'static Encoding),
}

impl FileEncoding {
    /// 是否是 UTF-8（含带 BOM 的形式）。
    ///
    /// 注意：**不要拿它当"能否自动保存"的判据**。UTF-16 带 BOM 时字节序是
    /// 确定的，解码没有任何猜测成分，一样可以安全写回；拿这个判据会把
    /// UTF-16 文件误禁掉。要判断保存安全性请用 [`FileEncoding::is_legacy`]。
    #[must_use]
    pub const fn is_utf8(self) -> bool {
        matches!(self, Self::Utf8 | Self::Utf8Bom)
    }

    /// 是否是传统编码 —— 即"靠统计探测猜出来的"那一种。
    ///
    /// 这个变体是**唯一**需要用户确认才能保存的：
    ///
    /// * 解码结果不保证正确（猜错就是满屏乱码）
    /// * 写回不保证可逆（编码器遇到表示不了的字符会写成 `&#12345;` 实体）
    ///
    /// UTF-8 / UTF-8 BOM / UTF-16 都是确定性的，只要 [`crate::round_trips`]
    /// 通过就可以放心写回。
    #[must_use]
    pub const fn is_legacy(self) -> bool {
        matches!(self, Self::Legacy(_))
    }

    /// 该编码对应的 BOM 种类。
    #[must_use]
    pub const fn bom(self) -> Bom {
        match self {
            Self::Utf8 | Self::Legacy(_) => Bom::None,
            Self::Utf8Bom => Bom::Utf8,
            Self::Utf16Le => Bom::Utf16Le,
            Self::Utf16Be => Bom::Utf16Be,
        }
    }

    /// 底层 [`Encoding`]。
    #[must_use]
    pub const fn as_encoding(self) -> &'static Encoding {
        match self {
            Self::Utf8 | Self::Utf8Bom => encoding_rs::UTF_8,
            Self::Utf16Le => UTF_16LE,
            Self::Utf16Be => UTF_16BE,
            Self::Legacy(enc) => enc,
        }
    }

    /// 用于状态栏与日志的名字。
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Utf8 => "UTF-8",
            Self::Utf8Bom => "UTF-8 (BOM)",
            Self::Utf16Le => "UTF-16LE",
            Self::Utf16Be => "UTF-16BE",
            Self::Legacy(enc) => enc.name(),
        }
    }
}

impl core::fmt::Debug for FileEncoding {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.label())
    }
}

impl PartialEq for FileEncoding {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Utf8, Self::Utf8)
            | (Self::Utf8Bom, Self::Utf8Bom)
            | (Self::Utf16Le, Self::Utf16Le)
            | (Self::Utf16Be, Self::Utf16Be) => true,
            // encoding_rs 对每种编码只暴露一个静态实例，因此指针比较即可。
            (Self::Legacy(a), Self::Legacy(b)) => core::ptr::eq(*a, *b),
            _ => false,
        }
    }
}

impl Eq for FileEncoding {}

/// 解码结果。
#[derive(Debug, Clone)]
pub struct Decoded {
    /// 解码后的文本，行尾**未**规范化（此时还是原样）。
    pub text: String,
    /// 探测到的编码。
    pub encoding: FileEncoding,
    /// 解码过程中是否出现过非法字节（已被替换为 U+FFFD）。
    ///
    /// 为 `true` 意味着这个文件**不可能**字节级还原，必须拒绝写入。
    pub had_errors: bool,
}

/// 探测编码并解码。
///
/// 只读，不修改任何东西。返回的 `text` 保留原始行尾，交给
/// [`crate::LineEndingMap::parse`] 处理。
#[must_use]
pub fn decode(bytes: &[u8]) -> Decoded {
    match Bom::detect(bytes) {
        Bom::Utf8 => {
            let body = bytes.get(Bom::Utf8.len()..).unwrap_or_default();
            let (text, had_errors) = decode_as(encoding_rs::UTF_8, body);
            Decoded {
                text,
                encoding: FileEncoding::Utf8Bom,
                had_errors,
            }
        }
        Bom::Utf16Le => decode_with_bom(bytes, UTF_16LE, FileEncoding::Utf16Le),
        Bom::Utf16Be => decode_with_bom(bytes, UTF_16BE, FileEncoding::Utf16Be),
        Bom::None => decode_without_bom(bytes),
    }
}

/// 编码回字节。与 [`decode`] 成对，对 UTF-8 / UTF-16 保证可逆。
#[must_use]
pub fn encode(text: &str, encoding: FileEncoding) -> Vec<u8> {
    match encoding {
        FileEncoding::Utf8 => text.as_bytes().to_vec(),
        FileEncoding::Utf8Bom => {
            let mut out = Vec::with_capacity(Bom::Utf8.len() + text.len());
            out.extend_from_slice(Bom::UTF8);
            out.extend_from_slice(text.as_bytes());
            out
        }
        FileEncoding::Utf16Le => encode_utf16(text, false),
        FileEncoding::Utf16Be => encode_utf16(text, true),
        // 统计探测也可能猜出 UTF-16（例如无 BOM 的 UTF-16 文件），
        // 所以这里也走手工编码器，不能直接交给 `Encoding::encode`。
        FileEncoding::Legacy(enc) => encode_with(enc, text),
    }
}

/// 用任意 [`Encoding`] 编码，绕开 `Encoding::encode` 的 UTF-16 陷阱。
fn encode_with(enc: &'static Encoding, text: &str) -> Vec<u8> {
    if core::ptr::eq(enc, UTF_16LE) {
        return encode_utf16(text, false);
    }
    if core::ptr::eq(enc, UTF_16BE) {
        return encode_utf16(text, true);
    }
    let (body, _, _) = enc.encode(text);
    body.into_owned()
}

/// 判断「磁盘字节 ↔ 文本」这一对是否互为无损逆运算。
///
/// 这是 [`crate::Document`] 判定 `lossless` 的唯一依据，两个方向都要验：
///
/// 1. **文本 → 字节**：重新编码必须逐字节还原磁盘上的内容。
///    只验方向 2 会漏掉 BOM、行尾、编码器行为上的任何意外。
/// 2. **字节 → 文本**：重新解码必须逐字符还原文本，且解码器没报错。
///    只验方向 1 会漏掉传统编码的"数字实体替换" —— GBK 遇到表示不了的字符时
///    会写出 `&#12345;`，这串字节确实就是编码结果（方向 1 成立），
///    但读回来是字面文本，原字符已经没了。
///
/// 两个方向都成立，才谈得上"无损"。
#[must_use]
pub fn round_trips(bytes: &[u8], text: &str, encoding: FileEncoding) -> bool {
    // 方向 1：文本 → 字节。
    if encode(text, encoding) != bytes {
        return false;
    }

    // 方向 2：字节 → 文本。BOM 由 `encode` 负责，这里剥掉之后解正文。
    let bom = encoding.bom();
    let Some(body) = bytes.get(bom.len()..) else {
        return false;
    };
    let (decoded, had_errors) = encoding.as_encoding().decode_with_bom_removal(body);

    !had_errors && decoded == text
}

/// 判断一次解码是否真的可逆。**这是写盘前的最后一道判断。**
#[must_use]
pub fn is_lossless(bytes: &[u8], decoded: &Decoded) -> bool {
    round_trips(bytes, &decoded.text, decoded.encoding)
}

fn decode_with_bom(bytes: &[u8], enc: &'static Encoding, tag: FileEncoding) -> Decoded {
    let body = bytes.get(Bom::detect(bytes).len()..).unwrap_or_default();
    let (text, had_errors) = decode_as(enc, body);
    Decoded {
        text,
        encoding: tag,
        had_errors,
    }
}

fn decode_without_bom(bytes: &[u8]) -> Decoded {
    // 第 2 步：严格 UTF-8。走这条分支的文件占绝大多数，且不需要任何猜测。
    if let Ok(text) = core::str::from_utf8(bytes) {
        return Decoded {
            text: text.to_owned(),
            encoding: FileEncoding::Utf8,
            had_errors: false,
        };
    }

    // 第 3 步：统计探测。到这里文件已经不是合法 UTF-8 了。
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let guessed = detector.guess(None, false);

    let (text, had_errors) = decode_as(guessed, bytes);
    let encoding = if core::ptr::eq(guessed, encoding_rs::UTF_8) {
        FileEncoding::Utf8
    } else {
        FileEncoding::Legacy(guessed)
    };

    Decoded {
        text,
        encoding,
        // `had_errors` 只表示"解码器报了错"，即文本里已经有 U+FFFD。
        //
        // 不要在这里塞进"编码不是 UTF-8"之类的判断：那会让 GBK 文件被误标成
        // 有损（实测编码器报告的 had_errors 是 false，字节完全可逆）。
        // "不是 UTF-8"是另一件事，由 `FileEncoding::is_legacy` 表达，
        // 并且是**独立**的拒绝保存理由，不该混进这个字段。
        had_errors,
    }
}

fn decode_as(enc: &'static Encoding, bytes: &[u8]) -> (String, bool) {
    // 用 `decode_with_bom_removal` 而不是 `decode_without_bom_handling`：前者
    // 返回 `(文本, 是否有错)`，语义单一；后者返回两个布尔值，很容易把
    // "输入被截断" 和 "输入非法" 搞反，而这里只能接受后者。
    //
    // BOM 已经由 `decode` 在调用前剥掉了，所以"去 BOM"这一步不会误伤正文。
    let (text, had_errors) = enc.decode_with_bom_removal(bytes);
    (text.into_owned(), had_errors)
}

/// 手工编码 UTF-16，并补上对应字节序的 BOM。
///
/// **这里刻意不用 [`encoding_rs`] 的 `Encoding::encode`。** 那个 API 实现的是
/// WHATWG 规范的 "encode" 算法，而该算法明确规定：若编码是 `UTF-16LE` / `UTF-16BE`
/// 就改用 UTF-8 输出（因为它服务于 `TextEncoder`，永不产出 UTF-16）。
/// 拿它编码 UTF-16 会静默得到一堆 UTF-8 字节 —— 正是本项目踩过的坑。
///
/// UTF-16 本身足够简单，直接用 `str::encode_utf16` 手动拼字节反而更可靠：
/// 没有缓冲区管理、没有 BOM 嗅探、字节序完全由自己决定。
fn encode_utf16(text: &str, big_endian: bool) -> Vec<u8> {
    let bom = if big_endian {
        Bom::UTF16_BE
    } else {
        Bom::UTF16_LE
    };

    let mut out = Vec::with_capacity(bom.len() + text.len() * 2);
    out.extend_from_slice(bom);
    for unit in text.encode_utf16() {
        let bytes = if big_endian {
            unit.to_be_bytes()
        } else {
            unit.to_le_bytes()
        };
        out.extend_from_slice(&bytes);
    }
    out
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

    const CN: &str = "# 标题\n\n中文正文，含标点：、。《》\n";

    /// 独立拼出 UTF-16 文件字节：BOM + 逐单元按指定字节序排列。
    ///
    /// 刻意不调用被测代码的 [`encode`]，否则测试和被测量一起错就发现不了。
    /// 这里只用 `str::encode_utf16`（标准库）与手写字节序。
    fn utf16_bytes(text: &str, big_endian: bool) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(if big_endian {
            Bom::UTF16_BE
        } else {
            Bom::UTF16_LE
        });
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if big_endian {
                unit.to_be_bytes()
            } else {
                unit.to_le_bytes()
            });
        }
        out
    }

    #[test]
    fn encoding_rs_encode_is_unusable_for_utf16_output() {
        // 这条用例锁住"为什么 UTF-16 要手工编码"。
        //
        // `encoding_rs` 的 `Encoding::encode` 实现的是 WHATWG 规范的 "encode"
        // 算法，而该算法规定：编码是 UTF-16LE / UTF-16BE 时改用 UTF-8 输出
        // （因为它服务于永不产出 UTF-16 的 TextEncoder）。
        //
        // 曾因此写出"bytes 是 UTF-8 却挂着 FF FE 前缀"的文件，解码后全是乱码。
        // 将来若有人想"简化"掉 [`encode_utf16`]，这条用例会立刻炸给他看。
        let (out, returned, _) = UTF_16LE.encode("# 标");
        assert_eq!(returned, encoding_rs::UTF_8, "encode() reports UTF-8 back");
        assert_eq!(out.as_ref(), "# 标".as_bytes(), "and emits UTF-8 bytes");

        let ours = encode("# 标", FileEncoding::Utf16Le);
        assert_eq!(ours, utf16_bytes("# 标", false));
        assert_ne!(ours, out.as_ref());
    }

    #[test]
    fn utf8_roundtrip_is_exact() {
        let bytes = CN.as_bytes();
        let decoded = decode(bytes);

        assert_eq!(decoded.encoding, FileEncoding::Utf8);
        assert_eq!(decoded.text, CN);
        assert!(!decoded.had_errors);
        assert!(is_lossless(bytes, &decoded));
    }

    #[test]
    fn utf8_bom_is_preserved() {
        let mut bytes = Bom::UTF8.to_vec();
        bytes.extend_from_slice(CN.as_bytes());

        let decoded = decode(&bytes);
        assert_eq!(decoded.encoding, FileEncoding::Utf8Bom);
        assert_eq!(decoded.text, CN, "BOM must not leak into the text");

        assert_eq!(encode(&decoded.text, decoded.encoding), bytes);
        assert!(is_lossless(&bytes, &decoded));
    }

    #[test]
    fn utf16_variants_roundtrip() {
        for (big_endian, expect) in [
            (false, FileEncoding::Utf16Le),
            (true, FileEncoding::Utf16Be),
        ] {
            let bytes = utf16_bytes(CN, big_endian);

            let decoded = decode(&bytes);
            assert_eq!(decoded.encoding, expect);
            assert_eq!(decoded.text, CN, "UTF-16 body must decode back exactly");
            assert!(!decoded.had_errors);

            assert_eq!(encode(&decoded.text, decoded.encoding), bytes);
            assert!(is_lossless(&bytes, &decoded));
        }
    }

    #[test]
    fn utf16_output_really_is_two_bytes_per_unit() {
        // 一个 ASCII 字符在 UTF-16 里占 2 字节，加上 BOM 共 4 字节。
        // 若哪天又退回用 `Encoding::encode`，这里会变成 1 字节。
        assert_eq!(encode("a", FileEncoding::Utf16Le).len(), 2 + 2);
        assert_eq!(encode("a", FileEncoding::Utf16Be).len(), 2 + 2);
        assert_eq!(
            encode("a", FileEncoding::Utf16Le),
            vec![0xFF, 0xFE, 0x61, 0x00]
        );
        assert_eq!(
            encode("a", FileEncoding::Utf16Be),
            vec![0xFE, 0xFF, 0x00, 0x61]
        );
    }

    #[test]
    fn utf16_handles_a_surrogate_pair() {
        // 星形符号 U+1F600 在 UTF-16 里是一对代理项，共 4 字节。
        let text = "😀";
        let bytes = utf16_bytes(text, false);
        assert_eq!(bytes.len(), 2 + 4);

        let decoded = decode(&bytes);
        assert_eq!(decoded.text, text);
        assert!(is_lossless(&bytes, &decoded));
    }

    #[test]
    fn gbk_decodes_cleanly_and_its_bytes_are_recoverable() {
        let text = "# 标题\n\n这是一份老文件。\n";
        let (gbk, _, _) = encoding_rs::GBK.encode(text);
        let bytes = gbk.into_owned();

        let decoded = decode(&bytes);
        assert_eq!(decoded.encoding, FileEncoding::Legacy(encoding_rs::GBK));
        assert_eq!(decoded.text, text);
        assert!(
            !decoded.had_errors,
            "a well-formed GBK file decodes without errors; 'not UTF-8' is a \
             separate fact expressed by FileEncoding::is_legacy"
        );
        assert!(
            is_lossless(&bytes, &decoded),
            "these bytes are reproducible byte for byte"
        );
    }

    #[test]
    fn round_trips_detects_the_numeric_entity_substitution() {
        // GBK 表示不了 emoji，编码器会写出 `&#128512;` 这样的数字实体。
        // 这串字节**确实**是 GBK 编码的产物（方向 1 成立），但读回来是字面
        // 文本而不是 emoji —— 字符已经被换掉了。只比字节的检查发现不了，
        // 必须连方向 2 一起验。
        let text = "看这个 😀\n";
        let legacy = FileEncoding::Legacy(encoding_rs::GBK);
        let bytes = encode(text, legacy);

        let rendered = String::from_utf8_lossy(&bytes);
        assert!(
            rendered.contains("&#"),
            "expected an entity substitution, got {rendered:?}"
        );

        // 方向 1 成立……
        assert_eq!(encode(text, legacy), bytes);
        // ……但整体不是无损的。
        assert!(!round_trips(&bytes, text, legacy));
    }

    #[test]
    fn pure_ascii_is_utf8() {
        // 纯 ASCII 同时是合法 UTF-8 与合法 GBK，必须判成 UTF-8（否则会平白禁用保存）
        let bytes = b"# Title\n\nplain text\n";
        let decoded = decode(bytes);
        assert_eq!(decoded.encoding, FileEncoding::Utf8);
        assert!(is_lossless(bytes, &decoded));
    }

    #[test]
    fn bytes_that_are_not_valid_utf8_are_never_called_utf8() {
        // 0xFF 与 0xFE 在 UTF-8 里永远非法。
        let bytes = b"# Title\n\xFF\xFE bad\n";
        let decoded = decode(bytes);

        assert!(
            !decoded.encoding.is_utf8(),
            "these bytes are not valid UTF-8, got {:?}",
            decoded.encoding
        );
        // 探测器会给出一个"能解释这些字节"的编码。单字节编码（windows-1252 之类）
        // 对任意字节都有映射，所以它甚至可能字节可逆 —— 那也不算错，至少写回去
        // 不丢东西。但"能还原"不等于"我们知道这是什么"，所以必定是 legacy，
        // 保存必须由用户确认。
        assert!(decoded.encoding.is_legacy(), "got {:?}", decoded.encoding);

        // 兜底不变式：既然不是 UTF-8，就绝不能自动保存。
        assert!(!decoded.encoding.is_utf8());
    }

    #[test]
    fn a_utf8_bom_followed_by_garbage_is_lossy() {
        // 这条走的是另一条路径：BOM 已经确定编码就是 UTF-8，没什么可猜的，
        // 于是探测器根本不介入 —— 文本里直接出现 U+FFFD，写回去必然是毁文件。
        let mut bytes = Bom::UTF8.to_vec();
        bytes.extend_from_slice(&[0xFF, 0xFF, 0xFF]);

        let decoded = decode(&bytes);
        assert_eq!(decoded.encoding, FileEncoding::Utf8Bom);
        assert!(decoded.had_errors, "three illegal bytes must be reported");
        assert!(!is_lossless(&bytes, &decoded));
    }

    #[test]
    fn round_trips_rejects_a_text_that_does_not_match_the_bytes() {
        let bytes = "hello\n".as_bytes();
        let encoding = FileEncoding::Utf8;

        assert!(round_trips(bytes, "hello\n", encoding));
        assert!(!round_trips(bytes, "goodbye\n", encoding));
        assert!(!round_trips(b"hello\n\n", "hello\n", encoding));
    }

    #[test]
    fn legacy_guesses_that_are_utf16_still_encode_as_utf16() {
        // 统计探测也可能猜出 UTF-16。`Encoding::encode` 对 UTF-16 会静默返回
        // UTF-8 字节，所以 `Legacy` 分支必须绕开它，否则会写出错误编码。
        let enc = FileEncoding::Legacy(UTF_16LE);
        assert_eq!(encode("a", enc), vec![0xFF, 0xFE, 0x61, 0x00]);

        let enc = FileEncoding::Legacy(UTF_16BE);
        assert_eq!(encode("a", enc), vec![0xFE, 0xFF, 0x00, 0x61]);
    }

    #[test]
    fn bom_does_not_leak_into_text() {
        let cases: [(Bom, Vec<u8>); 3] = [
            (Bom::Utf8, {
                let mut v = Bom::UTF8.to_vec();
                v.extend_from_slice(b"x");
                v
            }),
            (Bom::Utf16Le, utf16_bytes("x", false)),
            (Bom::Utf16Be, utf16_bytes("x", true)),
        ];

        for (bom, bytes) in cases {
            assert_eq!(Bom::detect(&bytes), bom, "fixture must start with {bom:?}");

            let decoded = decode(&bytes);
            assert_eq!(decoded.text, "x", "BOM leaked into text for {bom:?}");
        }
    }
}
