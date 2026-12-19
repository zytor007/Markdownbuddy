//! 错误类型。
//!
//! **约定**：`Display` 文本一律用英文。
//!
//! 理由不是"崇洋"，而是这两类文本的读者不同：
//!
//! * **错误文本**会被写进日志、贴进 GitHub issue。英文能让国际贡献者检索到
//!   同一个问题，也让 issue 标题可搜索。
//! * **界面文案**由前端 i18n 层负责，从 [`Error`] 的**变体**映射，不解析这里的字符串。
//!
//! 所以这里的字符串是"给开发者看的诊断信息"，不是 UI 文本。

use std::path::{Path, PathBuf};

/// `md-fs` 的错误集合。
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// 读取文件失败。
    #[error("failed to read {path}: {source}")]
    Read {
        /// 出问题的文件。
        path: PathBuf,
        /// 底层 IO 错误。
        #[source]
        source: std::io::Error,
    },

    /// 写入文件失败。写入是原子的：失败时原文件保持不变。
    #[error("failed to write {path}: {source}")]
    Write {
        /// 目标文件。
        path: PathBuf,
        /// 底层 IO 错误。
        #[source]
        source: std::io::Error,
    },

    /// 文档打开后磁盘版本发生变化，拒绝覆盖。
    #[error("refusing to replace {path}: file changed on disk since it was opened")]
    FileChanged {
        /// 出现并发变化的文件。
        path: PathBuf,
    },

    /// A concurrent writer won the final race. Its entry remains at this path.
    #[error("concurrent replacement preserved at {path}")]
    Displaced {
        /// Recovery path in the destination directory.
        path: PathBuf,
    },

    /// The filesystem does not provide the safe publish primitive required for
    /// a guarded replacement. No document bytes were written before this was
    /// returned.
    #[error(
        "refusing to write {path}: the filesystem does not support a safe atomic publish: {source}"
    )]
    SafePublishUnavailable {
        /// Destination path.
        path: PathBuf,
        /// The filesystem error returned by the capability probe.
        #[source]
        source: std::io::Error,
    },

    /// 写后回读校验失败。
    ///
    /// 这是最后一道防线：写下去的字节与预期不符时立刻报错，
    /// 而不是让用户以为保存成功了。
    #[error("verification failed for {path}: bytes on disk differ from what was written")]
    VerifyMismatch {
        /// 目标文件。
        path: PathBuf,
    },

    /// 文件不是 UTF-8，自动保存已被禁用。
    #[error("file is not UTF-8 (detected {detected}); automatic saving is disabled")]
    NonUtf8 {
        /// 探测到的编码名，例如 `GBK`。
        detected: String,
    },

    /// 该文件无法无损解码，因此拒绝写入。
    ///
    /// 强行写入会把非法字节变成 U+FFFD 替换字符，等于毁掉内容。
    /// 逃生通道是 [`crate::Document::save_as_utf8`]。
    #[error("refusing to save {path}: the file cannot be decoded losslessly")]
    LossyDecode {
        /// 目标文件。
        path: PathBuf,
    },
}

impl Error {
    /// 稳定的机器可读错误码。
    ///
    /// 界面文案由前端按这个码查 i18n 表 —— **不要解析 [`Display`](core::fmt::Display) 的文本**。
    /// 上面那些字符串是给开发者看诊断信息的，措辞随时可能调整；这些码不是，
    /// 它们是**对外契约**，改名等于破坏兼容性。
    ///
    /// 之所以放在这里而不是外壳层：失败语义是 `md-fs` 定的，码就该跟着语义走。
    /// 让应用层去 `match` 变体自己编一套码，等于把同一个判断写两遍。
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::Read { .. } => "read_failed",
            Self::Write { .. } => "write_failed",
            Self::FileChanged { .. } => "file_changed_on_disk",
            Self::Displaced { .. } => "displaced_file",
            Self::SafePublishUnavailable { .. } => "safe_publish_unavailable",
            Self::VerifyMismatch { .. } => "verify_mismatch",
            // 注意是"非 UTF-8 所以拒绝自动保存"，不是"读取失败"。前端据此弹
            // 「需要你确认编码」的提示条，而不是一个红色错误。
            Self::NonUtf8 { .. } => "non_utf8",
            Self::LossyDecode { .. } => "lossy_decode",
        }
    }

    /// 出问题的文件。与具体路径无关的错误返回 `None`。
    #[must_use]
    pub fn path(&self) -> Option<&Path> {
        match self {
            Self::Read { path, .. }
            | Self::Write { path, .. }
            | Self::Displaced { path }
            | Self::SafePublishUnavailable { path, .. }
            | Self::FileChanged { path }
            | Self::VerifyMismatch { path }
            | Self::LossyDecode { path } => Some(path),
            Self::NonUtf8 { .. } => None,
        }
    }

    /// 探测到的编码名，仅 [`Error::NonUtf8`] 有。
    ///
    /// 前端拿它拼提示语（"这个文件是 GBK"），所以它是界面文案的一部分来源。
    #[must_use]
    pub fn detected(&self) -> Option<&str> {
        match self {
            Self::NonUtf8 { detected } => Some(detected),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

    /// 错误码是对外契约。这条测试的用途不是"验证行为"，而是逼改名的人
    /// 停下来想一秒：前端与文档都按这些字符串在匹配。
    #[test]
    fn error_codes_are_stable() {
        let cases = [
            (
                Error::Read {
                    path: PathBuf::from("/a.md"),
                    source: std::io::Error::other("boom"),
                },
                "read_failed",
            ),
            (
                Error::Write {
                    path: PathBuf::from("/a.md"),
                    source: std::io::Error::other("boom"),
                },
                "write_failed",
            ),
            (
                Error::FileChanged {
                    path: PathBuf::from("/a.md"),
                },
                "file_changed_on_disk",
            ),
            (
                Error::VerifyMismatch {
                    path: PathBuf::from("/a.md"),
                },
                "verify_mismatch",
            ),
            (
                Error::SafePublishUnavailable {
                    path: PathBuf::from("/a.md"),
                    source: std::io::Error::other("unsupported"),
                },
                "safe_publish_unavailable",
            ),
            (
                Error::NonUtf8 {
                    detected: "GBK".to_owned(),
                },
                "non_utf8",
            ),
            (
                Error::LossyDecode {
                    path: PathBuf::from("/a.md"),
                },
                "lossy_decode",
            ),
        ];

        for (error, expected) in cases {
            assert_eq!(error.code(), expected, "错误码改了就等于改了对外契约");
        }
    }

    #[test]
    fn only_non_utf8_carries_a_detected_encoding() {
        let non_utf8 = Error::NonUtf8 {
            detected: "GB18030".to_owned(),
        };
        assert_eq!(non_utf8.detected(), Some("GB18030"));
        assert_eq!(non_utf8.path(), None, "这个错误跟具体路径无关");

        let read = Error::Read {
            path: PathBuf::from("/a.md"),
            source: std::io::Error::other("boom"),
        };
        assert_eq!(read.detected(), None);
        assert_eq!(read.path(), Some(Path::new("/a.md")));
    }
}
