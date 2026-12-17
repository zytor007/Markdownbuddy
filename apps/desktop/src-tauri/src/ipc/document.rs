//! 文档相关命令。
//!
//! 这一层只做三件事：**翻译参数、调用 `md-fs`、把结果整理成前端好用的形状**。
//! 任何关于字节 / 编码 / 行尾的判断都不在这里做 —— 那是 `md-fs` 的职责，
//! 也正是它能被单独、快速测试的原因。在这里重新实现一遍，等于让那条红线
//! 出现第二个（没被测试覆盖的）实现。
//!
//! ## 为什么打开时返回的是"规范化后的文本"
//!
//! `md-fs` 内部的文本一律把换行统一成 `\n`，原始行尾由映射表记着。
//! 前端拿到的就是这个规范化文本；写回时 `md-fs` 会把每一行的原始行尾还原回去。
//! 所以前端**不需要**、也不应该关心 CRLF 还是 LF —— 它只处理 `\n`。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use md_fs::{Document, FileEncoding, SaveOptions};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _};

use crate::error::IpcError;

/// 打开文档时记录的修改时间（Unix 毫秒）。
///
/// 只在"保存前确认文件没被别的程序改过"时用，所以取不到就返回 0 —— 那会
/// 让比对退化成"只看字节数"，比误报"文件被改过"要好。
fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

/// 文件编码的展示信息。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodingInfo {
    /// 编码名，例如 `UTF-8`、`GBK`。
    pub label: String,
    /// 粗分类：`utf8` / `utf16` / `legacy`。
    ///
    /// 前端用它决定显示什么颜色的提示条：`legacy` 要提醒用户"自动保存已关闭"，
    /// 另外两类不用。**注意 `utf16` 不属于 `legacy`** —— 带 BOM 的 UTF-16
    /// 字节序是确定的、解码无猜测成分，一样可以安全写回。
    pub kind: &'static str,
    /// 是否带 BOM。带 BOM 的文件保存时必须把 BOM 原样写回去。
    pub has_bom: bool,
}

impl EncodingInfo {
    fn of(encoding: FileEncoding) -> Self {
        let kind = if encoding.is_legacy() {
            "legacy"
        } else if encoding.is_utf8() {
            "utf8"
        } else {
            "utf16"
        };

        Self {
            label: encoding.label().to_owned(),
            kind,
            has_bom: encoding.bom().is_present(),
        }
    }
}

/// 行尾信息。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineEndingInfo {
    /// 主流的那一种：`LF` / `CRLF` / `CR`。给状态栏显示用。
    pub label: &'static str,
    /// 换行总数。
    pub breaks: usize,
    /// 是否混合了多种行尾。
    ///
    /// 状态栏据此给个提示，但**绝不主动"帮"用户统一** —— 混合行尾是文件
    /// 现状的一部分，擅自统一会让整个文件在 diff 里全红。
    pub mixed: bool,
}

/// 保存被拦下的原因。
///
/// 这不是"出错了"，而是一种**需要用户确认的状态**：文件是 GBK、写回会改变字节，
/// 所以自动保存被停用。前端应当把它渲染成一条提示条，而不是一个红色错误弹窗。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBlocked {
    /// 稳定的错误码，取自 `md_fs::Error::code()`。
    pub code: &'static str,
    /// 诊断信息。
    pub message: String,
    /// 探测到的编码名（`non_utf8` 时才有）。
    pub detected: Option<String>,
}

/// 打开一个文档后，前端需要知道的全部字节层事实。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSnapshot {
    /// 绝对路径。
    pub path: String,
    /// 文件名，用于标题栏与最近文件列表。
    pub file_name: String,
    /// 所在目录。文档里的相对图片路径要基于它解析。
    pub directory: String,
    /// 文本内容，换行已统一为 `\n`。
    pub text: String,
    /// 编码信息。
    pub encoding: EncodingInfo,
    /// 行尾信息。
    pub line_endings: LineEndingInfo,
    /// 能否无损写回。`false` 表示保存会被拦下。
    pub lossless: bool,
    /// 是否允许**自动**保存。
    pub auto_save_allowed: bool,
    /// 不允许自动保存时的原因。
    pub save_blocked: Option<SaveBlocked>,
    /// 打开时的字节数。保存前用它判断文件是否被别的程序改过。
    pub byte_len: u64,
    /// 打开时的修改时间（Unix 毫秒）。
    pub modified_ms: u64,
    /// 磁盘原始字节的 SHA-256。
    pub content_hash: String,
    pub file_revision: String,
}

/// 保存请求。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    /// 编辑后的文本。换行用 `\n`，原始行尾由文件层还原。
    pub text: String,
    /// 打开时记录的字节数。
    pub expected_byte_len: u64,
    /// 打开时记录的修改时间（Unix 毫秒）。
    pub expected_modified_ms: u64,
    /// 打开或上一次保存时的字节摘要。
    pub expected_content_hash: String,
    pub expected_file_revision: Option<String>,
    /// 允许以非 UTF-8 编码写回。
    ///
    /// **只有当用户在编码对话框里明确选了某个传统编码时才该为真。**
    /// 默认关闭，这样"不小心把 GBK 文件按别的编码写回去"很难发生。
    #[serde(default)]
    pub allow_non_utf8: bool,
    /// 允许写入无法无损还原的内容。打开等于接受数据丢失。
    #[serde(default)]
    pub allow_lossy: bool,
}

/// 一次保存的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReport {
    /// 实际写入的路径。另存为时与打开时的路径不同。
    pub path: String,
    /// 写入的字节数。
    pub bytes_written: usize,
    /// 写入时使用的编码。
    pub encoding: EncodingInfo,
    /// 编码相对打开时是否变了。变了要提示用户。
    pub encoding_changed: bool,
    /// 写入后的修改时间，供前端刷新自己的快照。
    pub modified_ms: u64,
    /// 磁盘原始字节的 SHA-256。
    pub content_hash: String,
    pub file_revision: String,
}

/// 按「用户真的打开了这个文件」放行 asset 协议的目录。
///
/// 配置里 assetProtocol 的 scope 是空的，具体目录在这里逐个放行 ——
/// 而不是一开始就把整个磁盘交给 WebView。递归是必要的：文档里的图片
/// 常放在 `./images/` 这类子目录里。
///
/// 放行失败只影响本地图片显示，不该让"打开文档"整体失败，所以只报警。
fn grant_asset_access(app: &AppHandle, path: &Path) {
    let Some(directory) = path.parent() else {
        return;
    };
    if let Err(error) = app.asset_protocol_scope().allow_directory(directory, true) {
        eprintln!("无法为本地图片放行目录 {}：{error}", directory.display());
    }
}

/// 由已打开的文档整理出快照。
fn snapshot(document: &Document) -> Result<DocumentSnapshot, IpcError> {
    let path = document.path();
    let meta =
        std::fs::metadata(path).map_err(|error| IpcError::io("read_failed", &error, path))?;

    let file_name = path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    let directory = path
        .parent()
        .map_or_else(String::new, |dir| dir.display().to_string());

    // `save_blocked_reason()` 是"为什么不能自动保存"的唯一权威。
    // 不要在这里自己拼条件判断 —— 那正是文件层测试在守的那几条规则
    // （看 is_legacy() 而不是 !is_utf8()，等等）。
    let save_blocked = document.save_blocked_reason().map(|reason| SaveBlocked {
        code: reason.code(),
        message: reason.to_string(),
        detected: reason.detected().map(ToOwned::to_owned),
    });

    let text = document.text();

    Ok(DocumentSnapshot {
        path: path.display().to_string(),
        file_name,
        directory,
        // 规范化文本里每个换行就是一个原始换行，所以直接数 `\n` 即可。
        line_endings: LineEndingInfo {
            label: document.dominant_line_ending().label(),
            breaks: text.matches('\n').count(),
            mixed: document.has_mixed_line_endings(),
        },
        text: text.to_owned(),
        encoding: EncodingInfo::of(document.encoding()),
        lossless: document.is_lossless(),
        auto_save_allowed: document.auto_save_allowed(),
        save_blocked,
        byte_len: meta.len(),
        modified_ms: modified_ms(&meta),
        content_hash: document.content_hash().to_owned(),
        file_revision: document.revision().to_owned(),
    })
}

/// 命令行里带的文件路径（`markdownbuddy notes.md`）。正文由打开标签的命令读取。
///
/// 只取第一个"看起来像路径且确实存在"的参数，跳过以 `-` 开头的开关。
/// macOS 的双击走 `RunEvent::Opened`（见 `lib.rs`），不经过这里 ——
/// 两条路都要接上，只接一条的话另一个平台上的双击就会表现成"打开了空应用"。
#[tauri::command]
pub fn initial_document_path() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|path| !path.to_string_lossy().starts_with('-') && path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

/// 打开文档，返回它的全部字节层事实。
#[tauri::command]
pub fn open_document(app: AppHandle, path: String) -> Result<DocumentSnapshot, IpcError> {
    let path = PathBuf::from(path);
    let document = Document::open(&path)?;
    grant_asset_access(&app, &path);
    snapshot(&document)
}

/// 重新读一遍磁盘，看看这个文件现在是什么（T9e）。
///
/// 与 [`open_document`] 的差别全在**副作用**上，而这一点是载荷性的：
///
/// | | `open_document` | `read_document` |
/// |---|---|---|
/// | 记最近文件 | 是（前端接着调 `session_remember`） | 否 |
/// | 放行 asset 目录 | 是 | 否 |
///
/// 它服务的是"文件被外部改动了，我要看看现在是什么"，**不是**"用户打开了
/// 一个文件"。混用会让 AI 每改一次文件、最近文件列表就被刷一次；
/// 而 asset 目录在第一次打开时已经放行过了，再放一次没有意义。
///
/// 读失败（文件被删了、被挪走了）会以 `read_failed` 返回 ——
/// 调用方（`store`）把它转成一条普通的错误横幅，**不**编一个
/// "文件不见了"的专门状态出来。
#[tauri::command]
pub fn read_document(path: String) -> Result<DocumentSnapshot, IpcError> {
    let path = PathBuf::from(path);
    let document = Document::open(&path)?;
    snapshot(&document)
}

/// 保存文档。
///
/// 注意这里会**重新读一遍磁盘上的字节**，而不是相信前端传回来的文本：
/// 行尾映射与编码是文件本身的属性，前端手里只有文本，没有字节。
/// 前端传来的只是"用户改成了什么内容"。
#[tauri::command]
pub fn save_document(path: String, request: SaveRequest) -> Result<SaveReport, IpcError> {
    let path = PathBuf::from(path);

    // 先比较元数据，再校验本次实际读入的字节。时间戳精度不足时也能发现等长修改。
    // 这是乐观并发检查，无法锁住检查后到原子替换前的第三方写入。
    let changed = || {
        let mut error = IpcError::new(
            "file_changed_on_disk",
            "file changed on disk since it was opened; refusing to overwrite",
        );
        error.path = Some(path.display().to_string());
        error
    };
    let meta =
        std::fs::metadata(&path).map_err(|error| IpcError::io("read_failed", &error, &path))?;
    if meta.len() != request.expected_byte_len || modified_ms(&meta) != request.expected_modified_ms
    {
        return Err(changed());
    }

    let mut document = Document::open(&path)?;
    if document.content_hash() != request.expected_content_hash
        || request
            .expected_file_revision
            .as_deref()
            .is_some_and(|rev| rev != document.revision())
    {
        return Err(changed());
    }
    document.set_text(&request.text);

    let outcome = document.save_with(SaveOptions {
        verify: true,
        preserve_permissions: true,
        allow_non_utf8: request.allow_non_utf8,
        allow_lossy: request.allow_lossy,
    })?;

    Ok(SaveReport {
        path: outcome.path.display().to_string(),
        bytes_written: outcome.bytes_written,
        encoding: EncodingInfo::of(outcome.encoding),
        encoding_changed: outcome.encoding_changed,
        content_hash: document.content_hash().to_owned(),
        file_revision: document.revision().to_owned(),
        modified_ms: std::fs::metadata(&outcome.path).map_or(0, |meta| modified_ms(&meta)),
    })
}

/// Publish the complete UTF-8 snapshot once. A cancelled or failed write
/// must never expose an empty placeholder or replace a competing file.
#[tauri::command]
pub fn create_markdown_file(path: String, text: Option<String>) -> Result<(), IpcError> {
    use std::io::Write as _;
    let path = Path::new(&path);
    let write = || -> std::io::Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
        file.write_all(text.as_deref().unwrap_or_default().as_bytes())?;
        file.as_file().sync_all()?;
        file.persist_noclobber(path).map_err(|e| e.error)?;
        Ok(())
    };
    write().map_err(|error| {
        let code = if error.kind() == std::io::ErrorKind::AlreadyExists {
            "file_exists"
        } else {
            "write_failed"
        };
        IpcError::io(code, &error, path)
    })
}

/// 另存为 UTF-8。
///
/// 这是保存闸门的**逃生通道**：当文件是 GBK 且无法无损还原时，`save_document`
/// 会一直拒绝写入（这是对的 —— 强行写回会把非法字节变成 U+FFFD）。
/// 用户此时的选择不是"强行覆盖原文件"，而是"另存一份干净的 UTF-8"。
#[tauri::command]
pub fn save_as_utf8(
    path: String,
    target: String,
    text: Option<String>,
) -> Result<SaveReport, IpcError> {
    let path = PathBuf::from(path);
    let target = PathBuf::from(target);
    if super::same_document_path(&path, &target) {
        return Err(IpcError::new(
            "copy_source_overwrite",
            "UTF-8 copy would overwrite the source document",
        ));
    }

    // 原文件已移走时仍可从编辑器提供的完整文本救出一份副本。
    let mut document = match Document::open(&path) {
        Ok(document) => document,
        Err(md_fs::Error::Read { source, .. })
            if text.is_some() && source.kind() == std::io::ErrorKind::NotFound =>
        {
            Document::new(&path)
        }
        Err(error) => return Err(error.into()),
    };
    if let Some(text) = text {
        document.set_text(&text);
    }
    let outcome = document.save_as_utf8(Some(&target))?;

    Ok(SaveReport {
        path: outcome.path.display().to_string(),
        bytes_written: outcome.bytes_written,
        encoding: EncodingInfo::of(outcome.encoding),
        encoding_changed: outcome.encoding_changed,
        content_hash: document.content_hash().to_owned(),
        file_revision: document.revision().to_owned(),
        modified_ms: std::fs::metadata(&outcome.path).map_or(0, |meta| modified_ms(&meta)),
    })
}

// 为什么这些用例写在这个文件里，而不是 `tests/` 下的集成测试：
//
// * `snapshot` / `modified_ms` / `EncodingInfo::of` 是私有函数 —— 它们是
//   "把 md-fs 的事实整理成前端形状"的那一步，也正是这一层唯一的逻辑所在。
// * 集成测试只能碰到 `#[tauri::command]` 那几个入口，而 `open_document`
//   一族都要 `AppHandle`（要起真窗口），在 CI 的 headless runner 上跑不了。
//
// 所以用例全部落在"真实临时文件 + 真实 md-fs"上，不碰 Tauri 运行时。
// 这一层不自己实现任何字节判断，用例也就不需要伪造编码 —— 伪造出来的
// 语料只能证明我们和伪造者想到一块去了。
#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use super::*;
    use encoding_rs::GBK;
    use md_fs::testutil::TempDir;
    use std::fs;

    /// 一份典型的 Windows 中文 Markdown：CRLF + UTF-8。
    const WINDOWS_MD: &str = "# 标题\r\n\r\n正文第一段。\r\n\r\n正文第二段。\r\n";

    /// 拼一份"打开这个文件时会发出的保存请求"。
    ///
    /// 期望值都从磁盘现读。用例要证明的是"与磁盘一致就放行、不一致就
    /// 拦下"，而不是在测试里再抄一遍调用方的算法 —— 抄一遍只会得到一个
    /// 永远为真的断言。
    fn save_request(path: &Path, text: &str) -> SaveRequest {
        let meta = fs::metadata(path).unwrap();
        SaveRequest {
            text: text.to_owned(),
            expected_byte_len: meta.len(),
            expected_modified_ms: modified_ms(&meta),
            expected_content_hash: snapshot_of(path).content_hash,
            expected_file_revision: Some(snapshot_of(path).file_revision),
            allow_non_utf8: false,
            allow_lossy: false,
        }
    }

    /// 打开文件并取出快照 —— 所有 `open_*` 命令的公共后半截。
    fn snapshot_of(path: &Path) -> DocumentSnapshot {
        snapshot(&Document::open(path).unwrap()).unwrap()
    }

    /// GBK 字节，用于构造老文件场景。
    ///
    /// `Legacy(GBK)` 是"老编码"这一整类的代表；具体是 GBK 还是 GB18030
    /// 对上面这一层没有区别，它只认 `is_legacy()`。
    fn gbk_bytes(text: &str) -> Vec<u8> {
        md_fs::encode(text, FileEncoding::Legacy(GBK))
    }

    // ── 编码分类 ─────────────────────────────────────────────────────────

    #[test]
    fn encoding_info_maps_each_encoding_to_the_kind_the_ui_switches_on() {
        let cases = [
            (FileEncoding::Utf8, "utf8", "UTF-8", false),
            (FileEncoding::Utf8Bom, "utf8", "UTF-8 (BOM)", true),
            (FileEncoding::Utf16Le, "utf16", "UTF-16LE", true),
            (FileEncoding::Utf16Be, "utf16", "UTF-16BE", true),
            (FileEncoding::Legacy(GBK), "legacy", "GBK", false),
        ];

        for (encoding, kind, label, has_bom) in cases {
            let info = EncodingInfo::of(encoding);

            assert_eq!(info.kind, kind, "kind 判错的是 {label}");
            assert_eq!(info.label, label);
            assert_eq!(info.has_bom, has_bom, "has_bom 判错的是 {label}");
        }
    }

    #[test]
    fn utf16_is_not_reported_as_a_legacy_encoding() {
        // 这是这一层最容易写错的一处：拿 `!is_utf8()` 当"要不要提醒用户确认
        // 编码"的判据，会把带 BOM 的 UTF-16 也算成老编码 —— 于是这些文件被
        // 无谓地禁掉自动保存，而它们的字节序是确定的、解码没有任何猜测成分。
        // 判据只能是 `is_legacy()`。
        for encoding in [FileEncoding::Utf16Le, FileEncoding::Utf16Be] {
            assert!(!encoding.is_utf8(), "前提：UTF-16 不是 UTF-8");
            assert!(!encoding.is_legacy(), "前提：UTF-16 不是猜出来的");

            let info = EncodingInfo::of(encoding);
            assert_eq!(info.kind, "utf16");
            assert!(info.has_bom, "UTF-16 必然带 BOM，否则无从判断字节序");
        }
    }

    // ── 修改时间 ─────────────────────────────────────────────────────────

    #[test]
    fn modified_ms_is_not_always_zero() {
        // 这个函数把整条取值链上的错误都吞成 0。吞掉本身是对的（宁可退化成
        // "只看字节数"，也不要误报"文件被改过"），但它**不能总是** 0 ——
        // 那样 `save_document` 的并发闸门就只剩一半，而且没有任何症状。
        let dir = TempDir::new("doc-mtime");
        let path = dir.join("note.md");
        fs::write(&path, b"x").unwrap();

        assert!(modified_ms(&fs::metadata(&path).unwrap()) > 0);
    }

    // ── 快照 ─────────────────────────────────────────────────────────────

    #[test]
    fn a_crlf_utf8_file_is_described_byte_for_byte() {
        let dir = TempDir::new("doc-snap-utf8");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.path, path.display().to_string());
        assert_eq!(snap.file_name, "note.md");
        assert_eq!(snap.directory, dir.path().display().to_string());
        // 前端只处理 `\n`；原始行尾由文件层在写回时逐行还原。
        assert_eq!(snap.text, "# 标题\n\n正文第一段。\n\n正文第二段。\n");

        assert_eq!(snap.encoding.kind, "utf8");
        assert_eq!(snap.encoding.label, "UTF-8");
        assert!(!snap.encoding.has_bom);

        assert_eq!(snap.line_endings.label, "CRLF");
        assert_eq!(snap.line_endings.breaks, 5);
        assert!(!snap.line_endings.mixed);

        assert!(snap.lossless);
        assert!(snap.auto_save_allowed);
        assert!(snap.save_blocked.is_none());

        assert_eq!(snap.byte_len, fs::metadata(&path).unwrap().len());
        assert_eq!(snap.modified_ms, modified_ms(&fs::metadata(&path).unwrap()));
    }

    #[test]
    fn a_mixed_line_ending_file_is_flagged_but_never_rewritten() {
        let dir = TempDir::new("doc-snap-mixed");
        let path = dir.join("mixed.md");
        let original = "a\nb\r\nc\r";
        fs::write(&path, original.as_bytes()).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.line_endings.breaks, 3);
        assert!(snap.line_endings.mixed);
        // 三种各有一次，并列时取 LF。
        assert_eq!(snap.line_endings.label, "LF");

        // 快照只报告，不动文件：混合行尾是文件现状的一部分，
        // 擅自统一会让整个文件在 diff 里全红。
        assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
    }

    #[test]
    fn a_legacy_file_is_auto_save_blocked_and_says_which_encoding_it_is() {
        let dir = TempDir::new("doc-snap-gbk");
        let path = dir.join("legacy.md");
        let text = "# 标题\n\n这是一份老文件，写在很久以前的机器上，用的是那个年代的编辑器。\n";
        let original = gbk_bytes(text);
        fs::write(&path, &original).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.encoding.kind, "legacy");
        assert_eq!(snap.encoding.label, "GBK");
        assert!(!snap.encoding.has_bom);
        // 拦下保存的理由是"编码是猜出来的"，不是"字节丢了" ——
        // 把这两件事混起来会让 GBK 文件被误报成有损。
        assert!(snap.lossless);
        assert!(!snap.auto_save_allowed);

        let blocked = snap.save_blocked.expect("老编码必须给出理由");
        assert_eq!(blocked.code, "non_utf8");
        assert_eq!(blocked.detected.as_deref(), Some("GBK"));
        assert!(!blocked.message.is_empty());

        assert_eq!(snap.text, text);
    }

    #[test]
    fn a_utf16_file_stays_auto_savable_end_to_end() {
        let dir = TempDir::new("doc-snap-utf16");
        let path = dir.join("note.md");

        // 刻意手写字节而不走 `md_fs::encode`：这条用例要证明的是"外壳读出来
        // 是什么"，用被测代码造语料会让两边一起错、还一起绿。
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "# 标题\n".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&path, &bytes).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.encoding.kind, "utf16");
        assert_eq!(snap.encoding.label, "UTF-16LE");
        assert!(snap.encoding.has_bom);
        assert!(snap.lossless);
        assert!(
            snap.auto_save_allowed,
            "带 BOM 的 UTF-16 字节序确定，不该被当成老编码禁掉"
        );
        assert!(snap.save_blocked.is_none());
    }

    #[test]
    fn an_undecodable_file_reports_lossy_decode_rather_than_non_utf8() {
        let dir = TempDir::new("doc-snap-lossy");
        let path = dir.join("broken.md");

        // UTF-8 BOM 把编码钉死，探测环节根本不介入 —— 于是这三个非法字节
        // 只能变成 U+FFFD，文件不可能再逐字节还原。
        let mut original = vec![0xEF, 0xBB, 0xBF];
        original.extend_from_slice(b"# Title\n\xFF\xFF\xFF\n");
        fs::write(&path, &original).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.encoding.kind, "utf8");
        assert_eq!(snap.encoding.label, "UTF-8 (BOM)");
        assert!(!snap.lossless);
        assert!(!snap.auto_save_allowed);
        assert!(snap.text.contains('\u{FFFD}'));

        // 两个拒绝理由同时成立时先报更严重的那个：字节都还原不了，
        // "换个编码"救不回来，写下去就是把替换字符固化进文件。
        let blocked = snap.save_blocked.expect("有损文件必须给出理由");
        assert_eq!(blocked.code, "lossy_decode");
    }

    #[test]
    fn snapshotting_a_file_that_vanished_reports_read_failed() {
        let dir = TempDir::new("doc-snap-gone");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let document = Document::open(&path).unwrap();
        fs::remove_file(&path).unwrap();

        let error = snapshot(&document).unwrap_err();

        assert_eq!(error.code, "read_failed");
        let expected = path.display().to_string();
        assert_eq!(error.path.as_deref(), Some(expected.as_str()));
    }

    #[test]
    fn a_chinese_file_name_survives_the_trip_to_the_frontend() {
        let dir = TempDir::new("doc-snap-name");
        let path = dir.join("中文笔记.md");
        fs::write(&path, "# 标题\n".as_bytes()).unwrap();

        let snap = snapshot_of(&path);

        assert_eq!(snap.file_name, "中文笔记.md");
        assert_eq!(snap.directory, dir.path().display().to_string());
        assert!(snap.path.ends_with("中文笔记.md"));
    }

    // ── 保存 ─────────────────────────────────────────────────────────────

    #[test]
    fn saving_writes_the_edited_text_and_keeps_the_recorded_line_endings() {
        let dir = TempDir::new("doc-save-utf8");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let report = save_document(
            path.display().to_string(),
            save_request(&path, "# 标题\n\n改过的段落。\n"),
        )
        .unwrap();

        assert_eq!(report.path, path.display().to_string());
        assert_eq!(report.encoding.kind, "utf8");
        // `save_document` 永远按文件自己的编码写回，所以编码不可能变 ——
        // 换编码只有 `save_as_utf8` 那一条显式通道。
        assert!(!report.encoding_changed);

        let on_disk = fs::read(&path).unwrap();
        // 新文本里没有 CRLF，写出来却是 CRLF：行尾来自映射表，不来自文本。
        assert_eq!(on_disk, "# 标题\r\n\r\n改过的段落。\r\n".as_bytes());
        assert_eq!(report.bytes_written, on_disk.len());
        assert!(report.modified_ms > 0);
    }

    #[test]
    fn saving_is_refused_when_the_file_grew_on_disk() {
        let dir = TempDir::new("doc-save-stale");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        // 打开时看到的期望值。
        let request = save_request(&path, "# 标题\n\n我改的。\n");

        // 别的编辑器抢先存了一份。
        let other = "# 标题\n\n另一个程序写的，比原来长一点。\n";
        fs::write(&path, other.as_bytes()).unwrap();

        let error = save_document(path.display().to_string(), request).unwrap_err();

        assert_eq!(error.code, "file_changed_on_disk");
        assert_eq!(
            fs::read(&path).unwrap(),
            other.as_bytes(),
            "拒绝保存时绝不能动磁盘上的内容"
        );
    }

    #[test]
    fn saving_detects_same_size_rewrites_with_identical_timestamps() {
        let dir = TempDir::new("doc-equal-mtime");
        let path = dir.join("note.md");
        fs::write(&path, b"old\r\n").unwrap();
        let mut request = save_request(&path, "mine\n");
        fs::write(&path, b"new\r\n").unwrap();
        // 模拟低精度文件系统，元数据全部匹配。
        request.expected_modified_ms = modified_ms(&fs::metadata(&path).unwrap());
        let error = save_document(path.display().to_string(), request).unwrap_err();
        assert_eq!(error.code, "file_changed_on_disk");
        assert_eq!(fs::read(&path).unwrap(), b"new\r\n");
    }

    #[test]
    fn hash_tracks_raw_line_endings_and_successful_writes() {
        let dir = TempDir::new("doc-hash-eol");
        let path = dir.join("note.md");
        fs::write(&path, b"a\r\nb\n").unwrap();
        let before = snapshot_of(&path);
        fs::write(&path, b"a\nb\r\n").unwrap();
        let after = snapshot_of(&path);
        assert_eq!(before.text, after.text);
        assert_ne!(before.content_hash, after.content_hash);
        let request = save_request(&path, "edited\n");
        let report = save_document(path.display().to_string(), request).unwrap();
        assert_eq!(report.content_hash, snapshot_of(&path).content_hash);
        assert_ne!(report.content_hash, after.content_hash);
    }

    #[test]
    fn saving_is_refused_when_only_the_modified_time_moved() {
        let dir = TempDir::new("doc-save-mtime");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let mut request = save_request(&path, "# 标题\n\n我改的。\n");
        // 字节数一致，但时间戳不是打开时记下的那个。
        request.expected_modified_ms += 60_000;

        let error = save_document(path.display().to_string(), request).unwrap_err();

        assert_eq!(error.code, "file_changed_on_disk");
        assert_eq!(fs::read(&path).unwrap(), WINDOWS_MD.as_bytes());
    }

    #[test]
    fn saving_a_file_that_is_no_longer_there_reports_read_failed() {
        let dir = TempDir::new("doc-save-missing");
        let path = dir.join("gone.md");

        let error = save_document(
            path.display().to_string(),
            SaveRequest {
                text: "x".to_owned(),
                expected_byte_len: 0,
                expected_modified_ms: 0,
                expected_content_hash: String::new(),
                expected_file_revision: None,
                allow_non_utf8: false,
                allow_lossy: false,
            },
        )
        .unwrap_err();

        assert_eq!(error.code, "read_failed");
        let expected = path.display().to_string();
        assert_eq!(error.path.as_deref(), Some(expected.as_str()));
    }

    #[test]
    fn overwriting_a_legacy_file_needs_explicit_permission() {
        let dir = TempDir::new("doc-save-gbk");
        let path = dir.join("legacy.md");
        let original = gbk_bytes("# 标题\n\n这是一份老文件。\n");
        fs::write(&path, &original).unwrap();

        let text = "# 标题\n\n改好的内容。\n";

        // 默认不放行 —— 这正是"不小心把 GBK 按别的编码写回去"很难发生的原因。
        let refused = save_document(path.display().to_string(), save_request(&path, text));
        assert_eq!(refused.unwrap_err().code, "non_utf8");
        assert_eq!(fs::read(&path).unwrap(), original);

        // 用户在编码对话框里确认过之后才放行。
        let mut permitted = save_request(&path, text);
        permitted.allow_non_utf8 = true;

        let report = save_document(path.display().to_string(), permitted).unwrap();
        assert_eq!(report.encoding.kind, "legacy");
        assert!(!report.encoding_changed);
        assert_eq!(report.bytes_written, fs::read(&path).unwrap().len());

        let reread = Document::open(&path).unwrap();
        assert_eq!(reread.text(), text);
        assert!(
            reread.encoding().is_legacy(),
            "写回时用的仍是文件原来的编码"
        );
    }

    #[test]
    fn a_lossy_file_needs_permission_that_covers_the_data_loss_itself() {
        let dir = TempDir::new("doc-save-lossy");
        let path = dir.join("broken.md");

        let mut original = vec![0xEF, 0xBB, 0xBF];
        original.extend_from_slice(b"# Title\n\xFF\xFF\xFF\n");
        fs::write(&path, &original).unwrap();

        // 只放行"非 UTF-8 编码"是不够的：这里的问题不是编码，是字节已经丢了。
        let mut only_encoding = save_request(&path, "# Title\n\n重写一遍。\n");
        only_encoding.allow_non_utf8 = true;
        let error = save_document(path.display().to_string(), only_encoding).unwrap_err();
        assert_eq!(error.code, "lossy_decode");
        assert_eq!(fs::read(&path).unwrap(), original);

        // 要写，就得连"接受数据丢失"一起勾上。
        let mut accepted = save_request(&path, "# Title\n\n重写一遍。\n");
        accepted.allow_lossy = true;
        let report = save_document(path.display().to_string(), accepted).unwrap();

        assert_eq!(report.encoding.kind, "utf8");
        // BOM 与行尾都原样保留：`save_document` 只换文本，不动字节层的约定。
        // 三个 U+FFFD 就是这次保存永久失去的东西 —— 用户勾了那个框，这就是代价。
        let mut expected = vec![0xEF, 0xBB, 0xBF];
        expected.extend_from_slice("# Title\n\n重写一遍。\n".as_bytes());
        assert_eq!(fs::read(&path).unwrap(), expected);
    }

    // ── 另存为 UTF-8（逃生通道） ──────────────────────────────────────────

    #[test]
    fn trial_is_published_complete_and_never_overwrites_or_leaks_a_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("试写.md");
        let create =
            |value: &str| create_markdown_file(path.display().to_string(), Some(value.into()));
        create("# 柳树林 13\n").unwrap();
        assert_eq!(create("other").unwrap_err().code, "file_exists");
        assert_eq!(fs::read_to_string(&path).unwrap(), "# 柳树林 13\n");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn creating_a_markdown_file_never_truncates_an_existing_document() {
        let dir = TempDir::new("new-markdown");
        let path = dir.join("文档.md");
        create_markdown_file(path.display().to_string(), None).unwrap();
        assert_eq!(snapshot_of(&path).byte_len, 0);
        fs::write(&path, "user text").unwrap();
        let error = create_markdown_file(path.display().to_string(), None).unwrap_err();
        assert_eq!(error.code, "file_exists");
        assert_eq!(fs::read_to_string(&path).unwrap(), "user text");
    }

    #[test]
    fn utf8_copy_rejects_the_original_even_through_a_directory_alias() {
        let dir = TempDir::new("copy-original");
        let original = dir.join("原文.md");
        let bytes = gbk_bytes("原文\n");
        fs::write(&original, &bytes).unwrap();
        fs::create_dir(dir.join("nested")).unwrap();
        for target in [&original, &dir.join("nested/../原文.md")] {
            let error = save_as_utf8(
                original.display().to_string(),
                target.display().to_string(),
                Some("edited draft".to_owned()),
            )
            .unwrap_err();
            assert_eq!(error.code, "copy_source_overwrite");
            assert_eq!(fs::read(&original).unwrap(), bytes);
        }
    }

    #[test]
    fn converting_an_edited_document_preserves_the_unsaved_text_in_the_copy() {
        let dir = TempDir::new("edited-utf8");
        let original = dir.join("legacy.md");
        let copy = dir.join("copy.md");
        let bytes = gbk_bytes("原文\n");
        fs::write(&original, &bytes).unwrap();
        save_as_utf8(
            original.display().to_string(),
            copy.display().to_string(),
            Some("新内容\n".to_owned()),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(copy).unwrap(), "新内容\n");
        assert_eq!(fs::read(original).unwrap(), bytes);
    }

    #[test]
    fn deleted_source_can_be_rescued_only_with_an_explicit_buffer() {
        let dir = TempDir::new("doc-rescue");
        let path = dir.join("missing.md");
        let copy = dir.join("copy.md");
        let source = path.display().to_string();
        let target = copy.display().to_string();
        assert_eq!(
            save_as_utf8(source.clone(), target.clone(), None)
                .unwrap_err()
                .code,
            "read_failed"
        );
        assert!(!copy.exists());
        save_as_utf8(source, target, Some("草稿\n".into())).unwrap();
        assert_eq!(fs::read_to_string(copy).unwrap(), "草稿\n");
        assert!(!path.exists());
    }

    #[test]
    fn save_as_utf8_writes_a_new_file_and_leaves_the_original_alone() {
        let dir = TempDir::new("doc-as-utf8");
        let path = dir.join("legacy.md");
        let target = dir.join("clean.md");
        let original = gbk_bytes("# 标题\n\n这是一份老文件。\n");
        fs::write(&path, &original).unwrap();

        let report = save_as_utf8(
            path.display().to_string(),
            target.display().to_string(),
            None,
        )
        .unwrap();

        assert_eq!(report.path, target.display().to_string());
        assert_eq!(report.encoding.kind, "utf8");
        assert_eq!(report.encoding.label, "UTF-8");
        assert!(report.encoding_changed, "这是一次用户知情的显式转换");

        // 原文件一个字节都没动 —— 逃生通道的全部意义就在这里。
        assert_eq!(fs::read(&path).unwrap(), original);

        let written = fs::read(&target).unwrap();
        assert_eq!(report.bytes_written, written.len());
        // 不带 BOM：写出去的是干净的 UTF-8，而不是"GBK 转过来的那个东西"。
        assert_eq!(written.first(), Some(&b'#'));
        assert_eq!(
            String::from_utf8(written).unwrap(),
            "# 标题\n\n这是一份老文件。\n"
        );

        let reread = Document::open(&target).unwrap();
        assert_eq!(reread.encoding(), FileEncoding::Utf8);
        assert_eq!(reread.text(), "# 标题\n\n这是一份老文件。\n");
    }

    #[test]
    fn save_as_utf8_rejects_the_original_without_touching_it() {
        let dir = TempDir::new("doc-as-utf8-inplace");
        let path = dir.join("legacy.md");
        fs::write(&path, gbk_bytes("# 标题\n\n这是一份老文件。\n")).unwrap();

        assert!(
            !snapshot_of(&path).auto_save_allowed,
            "前提：GBK 文件不能自动保存"
        );

        let original = fs::read(&path).unwrap();
        let error =
            save_as_utf8(path.display().to_string(), path.display().to_string(), None).unwrap_err();
        assert_eq!(error.code, "copy_source_overwrite");
        assert_eq!(fs::read(&path).unwrap(), original);

        // 需要另存为独立副本，用户确认文件内容无损后再手动替换原文。
        let snap = snapshot_of(&path);
        assert_eq!(snap.encoding.kind, "legacy");
        assert!(!snap.auto_save_allowed);
        assert!(snap.save_blocked.is_some());
    }

    #[test]
    fn save_as_utf8_makes_the_lost_bytes_visible_instead_of_hiding_them() {
        let dir = TempDir::new("doc-as-utf8-lossy");
        let path = dir.join("broken.md");
        let target = dir.join("rescued.md");

        let mut original = vec![0xEF, 0xBB, 0xBF];
        original.extend_from_slice(b"# Title\n\xFF\xFF\xFF\n");
        fs::write(&path, &original).unwrap();

        let report = save_as_utf8(
            path.display().to_string(),
            target.display().to_string(),
            None,
        )
        .unwrap();

        assert!(report.encoding_changed);

        // 解码阶段丢掉的字节找不回来：写出去的就是三个 U+FFFD。
        // 这条断言不是在赞美这个结果，而是在锁住"我们不会假装它没发生"。
        let written = fs::read(&target).unwrap();
        assert_eq!(
            String::from_utf8(written).unwrap(),
            "# Title\n\u{FFFD}\u{FFFD}\u{FFFD}\n"
        );
        // 原文件仍然原封不动 —— 想反悔还来得及。
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    // ── IPC 形状（前端直接依赖的契约） ────────────────────────────────────

    #[test]
    fn the_snapshot_json_shape_is_camel_case() {
        let dir = TempDir::new("doc-json-shape");
        let path = dir.join("note.md");
        fs::write(&path, WINDOWS_MD.as_bytes()).unwrap();

        let value = serde_json::to_value(snapshot_of(&path)).unwrap();
        let object = value.as_object().unwrap();

        for key in [
            "path",
            "fileName",
            "directory",
            "text",
            "encoding",
            "lineEndings",
            "lossless",
            "autoSaveAllowed",
            "saveBlocked",
            "byteLen",
            "modifiedMs",
            "contentHash",
        ] {
            assert!(object.contains_key(key), "快照少了字段 {key}");
        }

        // 少一个 `rename_all` 就会退化成蛇形，而前端读的是驼峰 ——
        // 症状是"状态栏全是 undefined"，不是编译错误。
        assert!(!object.contains_key("file_name"));
        assert!(!object.contains_key("auto_save_allowed"));

        assert_eq!(value["encoding"]["hasBom"], serde_json::Value::Bool(false));
        assert_eq!(value["lineEndings"]["breaks"], serde_json::Value::from(5));
        assert!(value["saveBlocked"].is_null());
    }

    #[test]
    fn a_blocked_save_serializes_the_code_the_ui_switches_on() {
        let dir = TempDir::new("doc-json-blocked");
        let path = dir.join("legacy.md");
        fs::write(&path, gbk_bytes("# 标题\n\n老内容。\n")).unwrap();

        let value = serde_json::to_value(snapshot_of(&path)).unwrap();

        // 前端按 `code` 查 i18n，不解析 `message` —— 所以这个码是对外契约。
        assert_eq!(value["saveBlocked"]["code"], "non_utf8");
        assert_eq!(value["saveBlocked"]["detected"], "GBK");
        assert_eq!(value["encoding"]["kind"], "legacy");
        assert_eq!(value["autoSaveAllowed"], serde_json::Value::Bool(false));
    }

    #[test]
    fn the_save_request_requires_camel_case_and_defaults_to_the_safe_side() {
        let strict: SaveRequest =
            serde_json::from_str(r#"{"text":"x","expectedByteLen":3,"expectedModifiedMs":7,"expectedContentHash":"abc"}"#)
                .unwrap();

        assert_eq!(strict.text, "x");
        assert_eq!(strict.expected_byte_len, 3);
        assert_eq!(strict.expected_modified_ms, 7);
        assert_eq!(strict.expected_content_hash, "abc");
        assert!(
            serde_json::from_str::<SaveRequest>(
                r#"{"text":"x","expectedByteLen":3,"expectedModifiedMs":7}"#
            )
            .is_err()
        );
        // 默认必须是**安全的那一档**：前端忘了传，就什么危险动作都做不了。
        assert!(!strict.allow_non_utf8);
        assert!(!strict.allow_lossy);

        // 放行必须显式写出来。
        let loose: SaveRequest = serde_json::from_str(
            r#"{"text":"x","expectedByteLen":3,"expectedModifiedMs":7,"expectedContentHash":"abc","allowNonUtf8":true}"#,
        )
        .unwrap();
        assert!(loose.allow_non_utf8);

        // 蛇形字段名不再被接受 —— 前端必须发驼峰，写错了要立刻炸，
        // 而不是静默取默认值、把一次"放行"变成一次"没放行"。
        assert!(
            serde_json::from_str::<SaveRequest>(
                r#"{"text":"x","expected_byte_len":3,"expected_modified_ms":7}"#
            )
            .is_err()
        );
    }
}
