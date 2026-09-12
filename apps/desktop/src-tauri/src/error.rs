//! 面向前端的错误表示。
//!
//! 与 `md-fs::Error` 的关系是**单向翻译**：这里不新增任何判断，只是把
//! 错误码、路径、探测到的编码名整理成 JSON 好传的形状。
//!
//! 错误码来自 `md_fs::Error::code()`，而不是在这个文件里 `match` 变体自己编一套 ——
//! 失败语义是文件层定的，码就该跟着语义走，否则同一个判断会被写两遍。

use md_fs::Error as FsError;
use serde::Serialize;

/// 传给前端的错误。
///
/// 前端**必须**按 `code` 查 i18n 文案，不要解析 `message` ——
/// 那是给开发者看的诊断信息（会被贴进 issue），措辞随时可能变。
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{code}: {message}")]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    /// 稳定的机器可读错误码，取值见 `md_fs::Error::code()` 与本文件的常量。
    pub code: &'static str,
    /// 诊断信息。英文，面向开发者，**不是界面文案**。
    pub message: String,
    /// 相关文件路径（若该错误与具体文件有关）。
    pub path: Option<String>,
    /// 探测到的编码名，仅 `non_utf8` 会带上。
    pub detected: Option<String>,
}

impl IpcError {
    /// 造一个不与具体文件关联的错误。
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
            detected: None,
        }
    }

    /// 把一次 IO 失败包装成错误。
    ///
    /// 用于命令层自己发起的 IO（读元数据、建目录），这类失败还没进到 `md-fs` 里，
    /// 拿不到它的错误类型。
    pub fn io(code: &'static str, error: &std::io::Error, path: &std::path::Path) -> Self {
        Self {
            code,
            message: error.to_string(),
            path: Some(path.display().to_string()),
            detected: None,
        }
    }
}

impl From<FsError> for IpcError {
    fn from(error: FsError) -> Self {
        Self {
            code: error.code(),
            message: error.to_string(),
            path: error.path().map(|path| path.display().to_string()),
            detected: error.detected().map(ToOwned::to_owned),
        }
    }
}

/// 会话文件的序列化失败。
///
/// 会话命令会同时遇到这一类与 `md-fs` 的写盘错误，两者用不同的码区分开：
/// 前者是程序 bug（数据结构序列化不了），后者是环境问题（磁盘、权限）。
#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    /// 会话数据无法序列化成 JSON。
    #[error("failed to serialize the session: {0}")]
    Serialize(#[source] serde_json::Error),

    /// 落盘失败。
    #[error(transparent)]
    Write(#[from] FsError),
}

impl From<SessionError> for IpcError {
    fn from(error: SessionError) -> Self {
        match error {
            SessionError::Serialize(source) => {
                Self::new("session_serialize_failed", source.to_string())
            }
            SessionError::Write(source) => Self::from(source),
        }
    }
}
