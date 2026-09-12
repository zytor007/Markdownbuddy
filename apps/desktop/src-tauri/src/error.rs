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

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn a_plain_error_has_no_path_and_no_detected_encoding() {
        let error = IpcError::new("file_changed_on_disk", "changed on disk");

        assert_eq!(error.code, "file_changed_on_disk");
        assert!(error.path.is_none());
        assert!(error.detected.is_none());
    }

    #[test]
    fn an_io_failure_keeps_the_code_and_the_path() {
        let error = IpcError::io(
            "read_failed",
            &std::io::Error::new(std::io::ErrorKind::NotFound, "no such file"),
            Path::new("/tmp/note.md"),
        );

        assert_eq!(error.code, "read_failed");
        assert_eq!(error.path.as_deref(), Some("/tmp/note.md"));
        assert!(!error.message.is_empty());
    }

    #[test]
    fn file_layer_errors_are_translated_rather_than_reinvented() {
        // 码必须来自 `md_fs::Error::code()`。在这一层 match 变体自己编一套，
        // 等于让同一个失败语义有两个实现，而只有文件层那边被测过。
        let read = IpcError::from(FsError::Read {
            path: PathBuf::from("/tmp/a.md"),
            source: std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied"),
        });
        assert_eq!(read.code, "read_failed");
        assert_eq!(read.path.as_deref(), Some("/tmp/a.md"));

        let non_utf8 = IpcError::from(FsError::NonUtf8 {
            detected: "GBK".to_owned(),
        });
        assert_eq!(non_utf8.code, "non_utf8");
        // 这个错误与具体路径无关（文件在哪都一样要用户确认编码），
        // 前端拿 `detected` 去拼提示语。
        assert!(non_utf8.path.is_none());
        assert_eq!(non_utf8.detected.as_deref(), Some("GBK"));

        let lossy = IpcError::from(FsError::LossyDecode {
            path: PathBuf::from("/tmp/b.md"),
        });
        assert_eq!(lossy.code, "lossy_decode");
        assert!(lossy.detected.is_none());
    }

    #[test]
    fn a_serialize_failure_is_not_reported_as_a_write_failure() {
        // 这两者要分开：序列化不了是程序 bug，写不下去是环境问题。
        // 混成一个码，前端就会把"数据坏了"显示成"磁盘满了"，
        // 而后者看起来像是用户自己能解决的事。
        let broken =
            serde_json::from_str::<serde_json::Value>("{").expect_err("这个 JSON 本来就该解析失败");

        let serialize = IpcError::from(SessionError::Serialize(broken));
        let write = IpcError::from(SessionError::Write(FsError::Write {
            path: PathBuf::from("/tmp/a.md"),
            source: std::io::Error::other("disk full"),
        }));

        assert_eq!(serialize.code, "session_serialize_failed");
        assert_eq!(write.code, "write_failed");
    }

    #[test]
    fn the_display_form_pairs_the_code_with_the_diagnostic() {
        let error = IpcError::new("file_changed_on_disk", "changed on disk");

        assert_eq!(error.to_string(), "file_changed_on_disk: changed on disk");
    }
}
