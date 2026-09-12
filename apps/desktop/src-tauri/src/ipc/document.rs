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
    })
}

/// 命令行里带的文件（`markdownbuddy notes.md`）。
///
/// 只取第一个"看起来像路径且确实存在"的参数，跳过以 `-` 开头的开关。
/// macOS 的双击走 `RunEvent::Opened`（见 `lib.rs`），不经过这里 ——
/// 两条路都要接上，只接一条的话另一个平台上的双击就会表现成"打开了空应用"。
#[tauri::command]
pub fn initial_document(app: AppHandle) -> Result<Option<DocumentSnapshot>, IpcError> {
    let candidate = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|path| !path.to_string_lossy().starts_with('-') && path.is_file());

    candidate.map_or(Ok(None), |path| {
        open_document(app, path.to_string_lossy().into_owned()).map(Some)
    })
}

/// 打开文档，返回它的全部字节层事实。
#[tauri::command]
pub fn open_document(app: AppHandle, path: String) -> Result<DocumentSnapshot, IpcError> {
    let path = PathBuf::from(path);
    let document = Document::open(&path)?;
    grant_asset_access(&app, &path);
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

    // 第一道闸：磁盘上的还是不是我们打开时那一份？
    //
    // 这不是完整的并发保护（比较的是长度 + 修改时间，而部分文件系统的
    // 时间精度只到秒），但它能挡住最常见的情况：用户在别的编辑器和这里
    // 同时开着同一个文件，那边先存了。宁可让用户重开一次，
    // 也不要把对方刚写的内容覆盖掉。
    let meta =
        std::fs::metadata(&path).map_err(|error| IpcError::io("read_failed", &error, &path))?;
    if meta.len() != request.expected_byte_len || modified_ms(&meta) != request.expected_modified_ms
    {
        return Err(IpcError::new(
            "file_changed_on_disk",
            format!(
                "{path} changed on disk since it was opened; refusing to overwrite",
                path = path.display()
            ),
        ));
    }

    let mut document = Document::open(&path)?;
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
        modified_ms: std::fs::metadata(&outcome.path).map_or(0, |meta| modified_ms(&meta)),
    })
}

/// 另存为 UTF-8。
///
/// 这是保存闸门的**逃生通道**：当文件是 GBK 且无法无损还原时，`save_document`
/// 会一直拒绝写入（这是对的 —— 强行写回会把非法字节变成 U+FFFD）。
/// 用户此时的选择不是"强行覆盖原文件"，而是"另存一份干净的 UTF-8"。
#[tauri::command]
pub fn save_as_utf8(path: String, target: String) -> Result<SaveReport, IpcError> {
    let path = PathBuf::from(path);
    let target = PathBuf::from(target);

    let mut document = Document::open(&path)?;
    let outcome = document.save_as_utf8(Some(&target))?;

    Ok(SaveReport {
        path: outcome.path.display().to_string(),
        bytes_written: outcome.bytes_written,
        encoding: EncodingInfo::of(outcome.encoding),
        encoding_changed: outcome.encoding_changed,
        modified_ms: std::fs::metadata(&outcome.path).map_or(0, |meta| modified_ms(&meta)),
    })
}
