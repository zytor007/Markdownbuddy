//! 一份打开中的 Markdown 文档。
//!
//! [`Document`] 是"原始 Markdown 是唯一真源"这条红线的**执行者**。
//! 它把 [`crate::encoding`]、[`crate::eol`]、[`crate::bom`]、[`crate::atomic`]
//! 四层缝在一起，对外只暴露一件事：
//!
//! > 用户在编辑器里改了什么，磁盘上就只有什么变了；其余字节原样不动。
//!
//! ## 文本的三副面孔
//!
//! 同一个文档在生命周期里有三种表示，混淆它们就是 bug 的来源：
//!
//! | 表示 | 行尾 | BOM | 用途 |
//! |---|---|---|---|
//! | 磁盘字节 | 原样 | 原样 | 真源，永不丢失 |
//! | [`Document::text`] | 全 `\n` | 已剥离 | 编辑内核（CodeMirror 6）按行号工作 |
//! | 写回字节 | 逐行还原 | 原样 | 见 [`Document::to_bytes`] |
//!
//! 编辑内核只认 `\n`，否则它对行号的认知会错位；而行尾映射
//! （[`LineEndingMap`]）负责在写回时把每一行的原行尾还回去。
//!
//! ## 什么时候**拒绝**保存
//!
//! 有两种情况宁可报错也不写盘：
//!
//! * **非 UTF-8 编码**（GBK / Big5 ……）：解码是一次猜测。写回猜错的编码，
//!   轻则乱码重则毁文件。默认禁止，用户显式选择编码后才放行。
//! * **无法无损还原**：文件里有非法字节序列，解码时已变成 U+FFFD。
//!   把这些替换字符写回去，等于永久毁掉原始字节。此时唯一出路是
//!   [`Document::save_as_utf8`] —— 一次用户知情的、显式的格式转换。
//!
//! 这个取舍是有意的：**宁可让用户多点一次"另存为"，也不让任何一个字节悄悄消失。**

use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::Result;
use crate::atomic::{
    TargetExpectation, WriteOptions, same_document_path, write_atomic_with_expectation,
};
use crate::encoding::{FileEncoding, decode, encode, is_lossless, round_trips};
use crate::eol::{LineEnding, LineEndingMap, normalize_newlines};
use crate::error::Error;

/// 保存时的行为开关。
///
/// [`Default`] 是**安全的那一档**：校验开着，非 UTF-8 与有损写入都关着。
/// 想要别的行为，必须显式改字段 —— 这样"不小心放行了传统编码"很难发生。
//
// 四个 bool 各自独立，不是可以用枚举折叠的状态机：`allow_non_utf8` 管
// "用哪个编码写"，`allow_lossy` 管"明知不可逆还写不写"，两者可以单独成立
// （例如一个完全可逆的 GBK 文件只需要前者）。拆成枚举反而会让调用方多绕一层。
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Copy)]
pub struct SaveOptions {
    /// 写完立刻回读并逐字节比对。默认 `true`。
    ///
    /// 关掉可以省一次全文件读，代价是失去最后一道防线。只在批量处理
    /// 一次性生成的文件时考虑关它。
    pub verify: bool,

    /// 保留原文件的权限位。默认 `true`。
    ///
    /// `chmod 600` 的私密笔记被保存后变成 644，是很烦人且容易被忽视的问题。
    pub preserve_permissions: bool,

    /// 允许以非 UTF-8 编码写回。默认 `false`。
    ///
    /// **只有当用户在"编码"对话框里明确选了某个传统编码时才该置为 `true`**，
    /// 绝不要因为"文件本来就是 GBK"就自动打开。
    pub allow_non_utf8: bool,

    /// 允许写入无法无损还原的内容。默认 `false`。
    ///
    /// 打开意味着接受数据丢失：解码阶段产生的 U+FFFD 替换字符会被真正写进文件，
    /// 原始字节从此不可恢复。只有 [`Document::save_as_utf8`] 这种
    /// "用户已经知情并确认"的路径才应该开它。
    pub allow_lossy: bool,
}

impl Default for SaveOptions {
    fn default() -> Self {
        Self {
            verify: true,
            preserve_permissions: true,
            allow_non_utf8: false,
            allow_lossy: false,
        }
    }
}

impl From<SaveOptions> for WriteOptions {
    fn from(opts: SaveOptions) -> Self {
        Self {
            verify: opts.verify,
            preserve_permissions: opts.preserve_permissions,
        }
    }
}

/// 一次保存的结果，供状态栏与提示条使用。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaveOutcome {
    /// 实际写入的路径。另存为时与打开时的路径不同。
    pub path: PathBuf,
    /// 写入的字节数。
    pub bytes_written: usize,
    /// 写入时使用的编码。
    pub encoding: FileEncoding,
    /// 相对打开时的编码是否发生了变化。
    ///
    /// 为 `true` 说明这是一次**显式转换**（例如"另存为 UTF-8"），
    /// 界面上应该给用户一个明确的提示，而不是悄无声息地改掉编码。
    pub encoding_changed: bool,
}

/// 一份打开中的 Markdown 文档。
///
/// 字段全是私有的：能绕过红线的地方一个都不留。
#[derive(Debug, Clone)]
pub struct Document {
    /// 磁盘上的位置。
    path: PathBuf,
    /// 规范化（行尾全为 `\n`）的文本，编辑内核的唯一真源。
    text: String,
    /// 首次替换时移入旧缓冲区。未编辑的文档只需保留一份正文。
    original: Option<String>,
    /// 打开或上次写盘时的原始字节摘要，包括 BOM 和行尾。
    content_hash: String,
    /// 这份摘要代表的磁盘状态。`from_bytes` 不知道目标路径是否存在。
    disk_state: DiskState,
    // A symlink can be redirected to an identical copy while a tab is open.
    opened_target: Option<PathBuf>,
    revision: Option<String>,
    /// 每个换行对应的原始行尾。
    eol: LineEndingMap,
    /// 文件编码。
    encoding: FileEncoding,
    /// 当前文本能否字节级还原成磁盘上的字节。
    lossless: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DiskState {
    /// 文档由内存字节构造，路径状态未知。
    Unknown,
    /// 新建文档时目标路径尚不存在。
    Missing,
    /// 文档从磁盘打开或刚成功写入。
    Present,
}

impl Document {
    /// 最近一次打开或成功写盘时的 SHA-256。编辑缓冲区的变化不影响它。
    #[must_use]
    pub fn content_hash(&self) -> &str {
        &self.content_hash
    }

    /// Identity of the opened file, including the original content digest.
    #[must_use]
    pub fn revision(&self) -> &str {
        self.revision.as_deref().unwrap_or(&self.content_hash)
    }

    /// 新建一份空文档，尚未落盘。
    ///
    /// 用 UTF-8 + `LF`，这是新文件最合理的默认；用户随时可以显式转换。
    #[must_use]
    pub fn new(path: impl Into<PathBuf>) -> Self {
        let text = String::new();
        Self {
            path: path.into(),
            original: None,
            content_hash: format!("{:x}", Sha256::digest([])),
            opened_target: None,
            revision: None,
            disk_state: DiskState::Missing,
            text,
            eol: LineEndingMap::default(),
            encoding: FileEncoding::Utf8,
            lossless: true,
        }
    }

    /// 从磁盘打开一个文件。
    ///
    /// 只读：这一步绝不修改文件，哪怕文件是 GBK 或有非法字节。
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let resolved = fs::canonicalize(path).map_err(|source| Error::Read {
            path: path.to_path_buf(),
            source,
        })?;
        let meta = fs::metadata(&resolved).map_err(|source| Error::Read {
            path: path.to_owned(),
            source,
        })?;
        let bytes = fs::read(&resolved).map_err(|source| Error::Read {
            path: path.to_path_buf(),
            source,
        })?;
        let mut document = Self::from_bytes(path, &bytes);
        let token = crate::atomic::revision_token(&meta, document.content_hash());
        let now = fs::metadata(path).map_err(|source| Error::Read {
            path: path.to_owned(),
            source,
        })?;
        if crate::atomic::revision_token(&now, document.content_hash()) != token
            || meta.modified().ok() != now.modified().ok()
        {
            return Err(Error::FileChanged {
                path: path.to_owned(),
            });
        }
        document.revision = Some(token);
        document.opened_target = Some(resolved);
        document.disk_state = DiskState::Present;
        Ok(document)
    }

    /// 从内存中的字节构造文档。
    ///
    /// 不碰磁盘，因此可以在测试与"从剪贴板/网络打开"的场景里复用同一套逻辑。
    #[must_use]
    pub fn from_bytes(path: &Path, bytes: &[u8]) -> Self {
        let decoded = decode(bytes);
        let lossless = is_lossless(bytes, &decoded);
        let (text, eol) = LineEndingMap::parse(&decoded.text);

        Self {
            path: path.to_path_buf(),
            original: None,
            content_hash: format!("{:x}", Sha256::digest(bytes)),
            opened_target: None,
            revision: None,
            disk_state: DiskState::Unknown,
            text,
            eol,
            encoding: decoded.encoding,
            lossless,
        }
    }

    /// 磁盘上的位置。
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 规范化（行尾全为 `\n`）的文本。
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// 只读快照消费文档后直接接管规范化正文。
    #[must_use]
    pub fn into_text(self) -> String {
        self.text
    }

    /// 替换整份文本。
    ///
    /// 传入的文本会先规范化行尾 —— 用户从浏览器粘贴一段 CRLF 内容进来是很常见的。
    ///
    /// **注意**：行尾映射是按"第几个换行"记录的，整份替换会让它对不上号。
    /// 编辑内核应该按 range 增量编辑；这里保留原映射是为了让"改动很小"
    /// 的替换（绝大多数情况）仍然能对齐。超出映射范围的新行会继承主流行尾。
    pub fn set_text(&mut self, text: &str) {
        let prior = std::mem::replace(&mut self.text, normalize_newlines(text));
        self.original.get_or_insert(prior);
    }

    /// 文件编码。
    #[must_use]
    pub fn encoding(&self) -> FileEncoding {
        self.encoding
    }

    /// 主流行尾符，用于状态栏展示。
    #[must_use]
    pub fn dominant_line_ending(&self) -> LineEnding {
        self.eol.dominant()
    }

    /// 文件是否为混合行尾。
    ///
    /// 界面上值得提示用户一句，但**永远不要**替他统一。
    #[must_use]
    pub fn has_mixed_line_endings(&self) -> bool {
        self.eol.is_mixed()
    }

    /// 打开时的内容能否被逐字节还原。
    ///
    /// 为 `false` 说明文件里有非法字节序列，已经在解码时变成 U+FFFD。
    #[must_use]
    pub fn is_lossless(&self) -> bool {
        self.lossless
    }

    /// 相对上次打开 / 保存，内容有没有被改过。
    #[must_use]
    pub fn is_dirty(&self) -> bool {
        self.original
            .as_ref()
            .is_some_and(|original| original != &self.text)
    }

    /// 自动保存（不打断用户的那种）是否安全。
    ///
    /// 两个条件都要满足：
    ///
    /// * 字节可无损还原（否则写回去就是毁文件）
    /// * 编码不是统计猜出来的（否则可能把文件写成另一种编码）
    ///
    /// UTF-8、UTF-8 BOM、UTF-16 都满足第一条时直接放行 —— 它们的解码是
    /// 确定的，没有猜测成分。[`FileEncoding::Legacy`] 一律要求用户确认。
    #[must_use]
    pub fn auto_save_allowed(&self) -> bool {
        self.save_blocked_reason().is_none()
    }

    /// 保存被禁止的原因；允许保存时返回 `None`。
    ///
    /// 界面用它来决定"Cannot save"按钮的提示文案，而不用去解析错误字符串。
    #[must_use]
    pub fn save_blocked_reason(&self) -> Option<Error> {
        // 先报更严重的：字节都还原不了，写下去就是毁文件。
        if !self.lossless {
            return Some(Error::LossyDecode {
                path: self.path.clone(),
            });
        }
        // 再看编码是不是猜出来的。UTF-16 不在此列 —— 它不是猜的。
        if self.encoding.is_legacy() {
            return Some(Error::NonUtf8 {
                detected: self.encoding.label().to_owned(),
            });
        }
        None
    }

    /// 把整份文档的行尾显式改成统一的一种。
    ///
    /// 这是**用户主动**触发的转换（编辑器菜单里的"转换为 CRLF"）。
    /// 与"保存时自动统一行尾"是两件完全不同的事 —— 后者永远不会发生。
    pub fn convert_line_endings(&mut self, eol: LineEnding) {
        let breaks = self.text.bytes().filter(|byte| *byte == b'\n').count();
        self.eol = LineEndingMap::uniform(eol, breaks);
    }

    /// 预览"如果现在保存，会写出什么字节"。不触碰磁盘。
    ///
    /// 用途有二：给用户看 diff，以及在保存前先确认这条路走得通。
    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        self.render(self.encoding, SaveOptions::default())
    }

    /// 保存到当前路径，使用默认（最严格）的选项。
    pub fn save(&mut self) -> Result<SaveOutcome> {
        self.save_with(SaveOptions::default())
    }

    /// 保存到当前路径，使用指定选项。
    pub fn save_with(&mut self, opts: SaveOptions) -> Result<SaveOutcome> {
        let path = self.path.clone();
        self.write_to(&path, self.encoding, opts)
    }

    /// 另存为：换路径，编码与行尾映射保持不变。
    pub fn save_to(&mut self, path: impl AsRef<Path>) -> Result<SaveOutcome> {
        let path = path.as_ref().to_path_buf();
        self.write_to(&path, self.encoding, SaveOptions::default())
    }

    /// 以 UTF-8 另存（默认覆盖当前文件）。
    ///
    /// 这是非 UTF-8 文件的**逃生通道**：一次用户知情的格式转换。
    ///
    /// 注意解码阶段已经丢失的字节无法找回 —— 如果原文里有非法字节序列，
    /// 它们现在是 U+FFFD，写出去就是 U+FFFD。所以这个动作必须由用户
    /// 明确发起，不能由程序自动触发。
    pub fn save_as_utf8(&mut self, path: Option<&Path>) -> Result<SaveOutcome> {
        let path = path.map_or_else(|| self.path.clone(), Path::to_path_buf);
        let opts = SaveOptions {
            allow_non_utf8: true,
            allow_lossy: true,
            ..SaveOptions::default()
        };
        self.write_to(&path, FileEncoding::Utf8, opts)
    }

    /// 唯一的写盘出口。
    ///
    /// 所有 `save*` 方法都收敛到这里，保证"渲染 → 校验 → 原子写 → 更新内部状态"
    /// 这套顺序只有一份实现，将来加新的保存入口也不会漏掉任何一步。
    fn write_to(
        &mut self,
        path: &Path,
        encoding: FileEncoding,
        opts: SaveOptions,
    ) -> Result<SaveOutcome> {
        let bytes = self.render(encoding, opts)?;
        let expectation = if same_document_path(path, &self.path) {
            match self.disk_state {
                DiskState::Unknown => TargetExpectation::Unconditional,
                DiskState::Missing => TargetExpectation::Missing,
                DiskState::Present => {
                    if let Some(expected) = &self.opened_target
                        && fs::canonicalize(path).as_ref().ok() != Some(expected)
                    {
                        return Err(Error::FileChanged {
                            path: path.to_owned(),
                        });
                    }
                    TargetExpectation::Sha256(self.revision())
                }
            }
        } else {
            TargetExpectation::Missing
        };
        write_atomic_with_expectation(path, &bytes, opts.into(), expectation)?;

        let encoding_changed = self.encoding != encoding;

        // 刚写下去的字节就是"当前真源"。重新验一次双向可逆，因为写出去不等于
        // 存得住：传统编码遇到表示不了的字符时，编码器会悄悄把它换成
        // `&#12345;` 实体 —— 字节方向完全正常，但字符已经没了。
        // 这里立刻把 `lossless` 置为 `false`，于是下一次保存必须由用户确认，
        // 而不是让替换无声无息地固化下来。
        let relined = self.eol.reline(&self.text, self.eol.dominant());
        let lossless = round_trips(&bytes, &relined, encoding);

        self.path = path.to_path_buf();
        self.encoding = encoding;
        self.lossless = lossless;
        self.original = None;
        self.content_hash = format!("{:x}", Sha256::digest(&bytes));
        self.revision = fs::metadata(path)
            .ok()
            .map(|meta| crate::atomic::revision_token(&meta, &self.content_hash));
        self.opened_target = fs::canonicalize(path).ok();
        self.disk_state = DiskState::Present;

        Ok(SaveOutcome {
            path: path.to_path_buf(),
            bytes_written: bytes.len(),
            encoding,
            encoding_changed,
        })
    }

    /// 渲染出即将写入的字节。**所有拒绝保存的判断都在这里。**
    fn render(&self, encoding: FileEncoding, opts: SaveOptions) -> Result<Vec<u8>> {
        if !self.lossless && !opts.allow_lossy {
            return Err(Error::LossyDecode {
                path: self.path.clone(),
            });
        }
        if encoding.is_legacy() && !opts.allow_non_utf8 {
            return Err(Error::NonUtf8 {
                detected: encoding.label().to_owned(),
            });
        }

        // 逐行还原原始行尾；超出映射范围的新行继承主流行尾。
        let relined = self.eol.reline(&self.text, self.eol.dominant());
        Ok(encode(&relined, encoding))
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
    use crate::bom::Bom;
    use crate::testutil::TempDir;
    use encoding_rs::GBK;

    /// 一份典型的 Windows 中文 Markdown：CRLF + UTF-8。
    const WINDOWS_MD: &str = "# 标题\r\n\r\n正文第一段。\r\n\r\n正文第二段。\r\n";

    /// 独立拼出 UTF-16 文件字节，不经过被测的 [`encode`]。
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

    /// GBK 字节，用于构造老文件场景。
    fn gbk_bytes(text: &str) -> Vec<u8> {
        let (encoded, _, _) = GBK.encode(text);
        encoded.into_owned()
    }

    #[test]
    fn first_replacement_keeps_the_clean_buffer_until_save() {
        let mut doc = Document::from_bytes(Path::new("test.md"), b"first\r\n");
        let initial = doc.text().as_ptr();
        assert!(doc.original.is_none());
        doc.set_text("second");
        assert_eq!(doc.original.as_ref().unwrap().as_ptr(), initial);
        doc.set_text("third");
        assert!(doc.is_dirty());
        doc.set_text("first\n");
        assert!(!doc.is_dirty());
        let current = doc.text().as_ptr();
        let owned = doc.into_text();
        assert_eq!(owned.as_ptr(), current);
    }

    #[test]
    fn opening_and_saving_without_edits_is_byte_exact() {
        let dir = TempDir::new("doc-utf8-noop");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.text(), "# 标题\n\n正文第一段。\n\n正文第二段。\n");
        assert_eq!(doc.encoding(), FileEncoding::Utf8);
        assert!(!doc.is_dirty());
        assert!(doc.auto_save_allowed());

        doc.save().unwrap();

        assert_eq!(
            fs::read(&path).unwrap(),
            WINDOWS_MD.as_bytes(),
            "an untouched save must not change a single byte"
        );
    }

    #[test]
    fn save_refuses_to_replace_a_disk_version_changed_since_open() {
        let dir = TempDir::new("doc-external-change");
        let path = dir.join("note.md");
        fs::write(&path, b"opened version\n").unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("my edited version\n");
        let external = b"external editor version\n";
        fs::write(&path, external).unwrap();

        let error = doc.save().unwrap_err();

        assert_eq!(error.code(), "file_changed_on_disk");
        assert_eq!(fs::read(&path).unwrap(), external);
        assert!(
            doc.is_dirty(),
            "a refused save must keep the user's edit dirty"
        );
    }

    #[test]
    fn to_bytes_matches_the_file_for_an_untouched_document() {
        for original in [
            "a\nb\n",
            "a\r\nb\r\n",
            "a\rb\r",
            "mixed\nendings\r\nyes\r",
            "",
            "no trailing newline",
        ] {
            let doc = Document::from_bytes(Path::new("virtual.md"), original.as_bytes());
            assert_eq!(
                doc.to_bytes().unwrap(),
                original.as_bytes(),
                "round-trip failed for {original:?}"
            );
        }
    }

    #[test]
    fn editing_one_line_keeps_every_other_line_ending() {
        let dir = TempDir::new("doc-mixed-edit");
        let path = dir.join("note.md");

        // 故意混合：第二行是 LF，其余是 CRLF（合并冲突的典型样貌）。
        let original = "# Title\r\n\r\npara one\n\r\npara two\r\n";
        fs::write(&path, original.as_bytes()).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.dominant_line_ending(), LineEnding::CrLf);
        assert!(doc.has_mixed_line_endings());

        doc.set_text("# Title\n\npara ONE\n\npara two\n");
        assert!(doc.is_dirty());
        doc.save().unwrap();

        // 只有 "para one" 那一行的内容变了；它原来的 LF 行尾也必须保留。
        assert_eq!(
            fs::read(&path).unwrap(),
            b"# Title\r\n\r\npara ONE\n\r\npara two\r\n"
        );
    }

    #[test]
    fn utf8_bom_is_preserved_across_a_save() {
        let dir = TempDir::new("doc-bom");
        let path = dir.join("note.md");

        let mut original = Bom::UTF8.to_vec();
        original.extend_from_slice("hello\n".as_bytes());
        fs::write(&path, &original).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.encoding(), FileEncoding::Utf8Bom);
        assert_eq!(doc.text(), "hello\n", "the BOM must not enter the text");

        doc.set_text("hello world\n");
        doc.save().unwrap();

        let mut expected = Bom::UTF8.to_vec();
        expected.extend_from_slice("hello world\n".as_bytes());
        assert_eq!(fs::read(&path).unwrap(), expected);
    }

    #[test]
    fn a_utf8_file_without_a_bom_does_not_gain_one() {
        let dir = TempDir::new("doc-nobom");
        let path = dir.join("note.md");
        fs::write(&path, b"hello\n").unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("hello again\n");
        doc.save().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"hello again\n");
    }

    #[test]
    fn utf16_round_trips_and_survives_an_edit() {
        let dir = TempDir::new("doc-utf16");
        let path = dir.join("note.md");

        let original = utf16_bytes("# 标题\n\n正文\n", true);
        fs::write(&path, &original).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.encoding(), FileEncoding::Utf16Be);
        assert_eq!(doc.text(), "# 标题\n\n正文\n");
        assert!(doc.is_lossless());
        assert!(doc.auto_save_allowed());

        doc.set_text("# 标题\n\n正文改了\n");
        let outcome = doc.save().unwrap();

        assert_eq!(outcome.encoding, FileEncoding::Utf16Be);
        assert!(!outcome.encoding_changed);
        assert_eq!(
            fs::read(&path).unwrap(),
            utf16_bytes("# 标题\n\n正文改了\n", true)
        );

        let reread = Document::open(&path).unwrap();
        assert_eq!(reread.text(), "# 标题\n\n正文改了\n");
        assert_eq!(reread.encoding(), FileEncoding::Utf16Be);
    }

    #[test]
    fn a_gbk_file_refuses_to_save_and_stays_untouched() {
        let dir = TempDir::new("doc-gbk");
        let path = dir.join("legacy.md");

        let original = gbk_bytes("# 标题\n\n这是一份老文件。\n");
        fs::write(&path, &original).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert!(doc.encoding().is_legacy(), "got {:?}", doc.encoding());
        assert!(!doc.auto_save_allowed(), "GBK must never auto-save");
        assert!(matches!(
            doc.save_blocked_reason(),
            Some(Error::NonUtf8 { .. })
        ));

        // 内容至少读出来了，用户可以看着它决定怎么办。
        assert!(doc.text().contains("这是一份老文件"));

        assert!(matches!(doc.save(), Err(Error::NonUtf8 { .. })));
        assert_eq!(
            fs::read(&path).unwrap(),
            original,
            "a refused save must not touch the file"
        );
    }

    #[test]
    fn a_gbk_file_can_be_converted_to_utf8_explicitly() {
        let dir = TempDir::new("doc-gbk-convert");
        let path = dir.join("legacy.md");

        let legacy_bytes = gbk_bytes("# 标题\n\n这是一份老文件。\n");
        fs::write(&path, &legacy_bytes).unwrap();

        let mut doc = Document::open(&path).unwrap();
        let outcome = doc.save_as_utf8(None).unwrap();

        assert!(outcome.encoding_changed);
        assert_eq!(outcome.encoding, FileEncoding::Utf8);
        assert_eq!(doc.encoding(), FileEncoding::Utf8);
        assert!(
            doc.auto_save_allowed(),
            "after conversion, saving is safe again"
        );

        let reread = Document::open(&path).unwrap();
        assert_eq!(reread.encoding(), FileEncoding::Utf8);
        assert_eq!(reread.text(), doc.text());
        assert_eq!(
            reread.text(),
            "# 标题\n\n这是一份老文件。\n",
            "the conversion must not mangle the content"
        );
    }

    #[test]
    fn forcing_a_legacy_save_flips_lossless_when_a_char_cannot_be_encoded() {
        let dir = TempDir::new("doc-legacy-entity");
        let path = dir.join("legacy.md");
        fs::write(&path, gbk_bytes("# 标题\n\n正常内容\n")).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert!(doc.is_lossless());

        // 用户在这个编码里敲了一个表示不了的字符。
        doc.set_text("# 标题\n\n正常内容 😀\n");

        let opts = SaveOptions {
            allow_non_utf8: true,
            ..SaveOptions::default()
        };
        doc.save_with(opts).unwrap();

        // 写是写成功了，但字符被换成了数字实体 —— 必须立刻标记为有损，
        // 这样下一次保存还会再问用户一次，而不是让替换无声固化。
        assert!(!doc.is_lossless(), "the emoji was replaced by an entity");
        assert!(!doc.auto_save_allowed());
        assert!(matches!(
            doc.save_blocked_reason(),
            Some(Error::LossyDecode { .. })
        ));

        let on_disk = String::from_utf8_lossy(&fs::read(&path).unwrap()).into_owned();
        assert!(
            on_disk.contains("&#"),
            "expected an entity, got {on_disk:?}"
        );
    }

    #[test]
    fn forcing_a_legacy_save_stays_lossless_when_every_char_fits() {
        let dir = TempDir::new("doc-legacy-clean");
        let path = dir.join("legacy.md");
        fs::write(&path, gbk_bytes("# 标题\n\n正常内容\n")).unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("# 标题\n\n改过的内容\n");

        let opts = SaveOptions {
            allow_non_utf8: true,
            ..SaveOptions::default()
        };
        doc.save_with(opts).unwrap();

        assert!(
            doc.is_lossless(),
            "every character is representable in GBK, so nothing was lost"
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            gbk_bytes("# 标题\n\n改过的内容\n")
        );
    }

    #[test]
    fn a_file_that_is_not_valid_utf8_is_never_auto_saved() {
        let dir = TempDir::new("doc-notutf8");
        let path = dir.join("broken.md");

        let original = b"# Title\n\xFF\xFE not utf-8 \xC0\xC1\n".to_vec();
        fs::write(&path, &original).unwrap();

        let mut doc = Document::open(&path).unwrap();

        // 探测器猜成什么（单字节编码 / UTF-16 / …）不是这里关心的。
        // 关心的是：它**不是** UTF-8，因此不允许自动保存。
        assert!(!doc.encoding().is_utf8(), "got {:?}", doc.encoding());
        assert!(!doc.auto_save_allowed());
        assert!(doc.save_blocked_reason().is_some());

        assert!(doc.save().is_err());
        assert_eq!(fs::read(&path).unwrap(), original, "file must stay intact");
    }

    #[test]
    fn a_utf8_file_with_undecodable_bytes_refuses_to_save() {
        let dir = TempDir::new("doc-undecodable");
        let path = dir.join("broken.md");

        // 编码已经由 BOM 确定，没有猜测余地 —— 文本里只会剩下 U+FFFD。
        let mut original = Bom::UTF8.to_vec();
        original.extend_from_slice(&[0xFF, 0xFF, 0xFF]);
        fs::write(&path, &original).unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.encoding(), FileEncoding::Utf8Bom);
        assert!(!doc.is_lossless());
        assert!(!doc.auto_save_allowed());
        assert!(matches!(
            doc.save_blocked_reason(),
            Some(Error::LossyDecode { .. })
        ));

        // 逃生通道是显式转换，绝不能是"顺手保存"。
        assert!(matches!(doc.save(), Err(Error::LossyDecode { .. })));
        assert_eq!(fs::read(&path).unwrap(), original, "file must stay intact");
    }

    #[test]
    fn utf8_copy_does_not_replace_an_existing_destination() {
        let dir = TempDir::new("copy-existing");
        let source = dir.path().join("source.md");
        let other = dir.path().join("other.md");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(&other, b"independent").unwrap();
        let mut doc = Document::open(&source).unwrap();
        doc.set_text("new text");
        assert!(doc.save_as_utf8(Some(&other)).is_err());
        assert_eq!(std::fs::read(&other).unwrap(), b"independent");
        assert_eq!(std::fs::read(&source).unwrap(), b"source");
        assert!(doc.is_dirty());
    }

    #[test]
    fn save_as_utf8_writes_to_a_new_path_without_touching_the_original() {
        let dir = TempDir::new("doc-save-as");
        let path = dir.join("legacy.md");
        let target = dir.join("converted.md");

        let legacy_bytes = gbk_bytes("# 标题\n\n老内容\n");
        fs::write(&path, &legacy_bytes).unwrap();

        let mut doc = Document::open(&path).unwrap();
        let outcome = doc.save_as_utf8(Some(&target)).unwrap();

        assert_eq!(outcome.path, target);
        assert_eq!(doc.path(), target);

        // 原文件一个字节都没动。
        assert_eq!(fs::read(&path).unwrap(), legacy_bytes);
        // 新文件是干净的 UTF-8，且能正常打开。
        let reread = Document::open(&target).unwrap();
        assert_eq!(reread.encoding(), FileEncoding::Utf8);
        assert_eq!(reread.text(), "# 标题\n\n老内容\n");
    }

    #[test]
    fn save_to_keeps_the_encoding() {
        let dir = TempDir::new("doc-save-to");
        let source = dir.join("a.md");
        let target = dir.join("b.md");

        fs::write(&source, WINDOWS_MD.as_bytes()).unwrap();

        let mut doc = Document::open(&source).unwrap();
        let outcome = doc.save_to(&target).unwrap();

        assert!(!outcome.encoding_changed);
        assert_eq!(fs::read(&target).unwrap(), WINDOWS_MD.as_bytes());
    }

    #[test]
    fn a_new_document_saves_as_plain_utf8() {
        let dir = TempDir::new("doc-new");
        let path = dir.join("fresh.md");

        let mut doc = Document::new(&path);
        assert!(!doc.is_dirty());
        assert!(doc.auto_save_allowed());

        doc.set_text("# 新文件\n");
        assert!(doc.is_dirty());

        doc.save().unwrap();
        assert!(!doc.is_dirty());
        assert_eq!(fs::read(&path).unwrap(), "# 新文件\n".as_bytes());
    }

    #[test]
    fn set_text_normalizes_pasted_line_endings() {
        let mut doc = Document::new("virtual.md");
        doc.set_text("a\r\nb\rc\n");
        assert_eq!(doc.text(), "a\nb\nc\n");
    }

    #[test]
    fn convert_line_endings_rewrites_the_whole_file() {
        let dir = TempDir::new("doc-convert-eol");
        let path = dir.join("note.md");
        fs::write(&path, b"a\nb\nc\n").unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.convert_line_endings(LineEnding::CrLf);
        assert!(!doc.has_mixed_line_endings());
        doc.save().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"a\r\nb\r\nc\r\n");
    }

    #[test]
    fn new_lines_added_by_the_user_inherit_the_dominant_ending() {
        let dir = TempDir::new("doc-append");
        let path = dir.join("note.md");
        fs::write(&path, b"a\r\nb\r\n").unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("a\nb\nc\n");
        doc.save().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"a\r\nb\r\nc\r\n");
    }

    #[test]
    fn opening_a_missing_file_reports_read() {
        let dir = TempDir::new("doc-missing");
        let path = dir.join("nope.md");

        assert!(matches!(Document::open(&path), Err(Error::Read { .. })));
    }

    #[test]
    fn an_empty_file_opens_and_saves_cleanly() {
        let dir = TempDir::new("doc-empty");
        let path = dir.join("empty.md");
        fs::write(&path, b"").unwrap();

        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.text(), "");
        assert!(doc.auto_save_allowed());
        doc.save().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"");
    }

    #[test]
    fn saving_twice_is_idempotent() {
        let dir = TempDir::new("doc-idempotent");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("# 标题\n\n改过了。\n");
        doc.save().unwrap();
        let first = fs::read(&path).unwrap();

        doc.save().unwrap();
        assert_eq!(fs::read(&path).unwrap(), first);
        assert!(!doc.is_dirty());
    }

    #[cfg(unix)]
    #[test]
    fn file_permissions_survive_a_save() {
        use std::os::unix::fs::PermissionsExt as _;

        let dir = TempDir::new("doc-perms");
        let path = dir.join("secret.md");
        fs::write(&path, b"private notes\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();

        let mut doc = Document::open(&path).unwrap();
        doc.set_text("still private\n");
        doc.save().unwrap();

        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
}
