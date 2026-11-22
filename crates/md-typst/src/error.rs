//! 取件会怎么失败，以及**谁该为它负责**。
//!
//! 这个模块的存在理由只有一条：把「失败了」拆成「**谁能修**」。
//!
//! 取件这条路上会坏的东西分三类，而它们的处置方式完全不同：
//!
//! * **网络**：用户断网、公司防火墙、GitHub 抽风。用户能自己做点什么
//!   （连上、换网、过会儿再试），所以界面该说"下载失败，重试"。
//! * **清单**：我们自己的 `vendor.json` 写错了，或者上游换了归档布局。
//!   用户做什么都没用，这是**我们的** bug，界面该说"请反馈"。
//! * **字节**：下载到的东西与清单不符。要么传输被换了，要么上游重发了
//!   同一个版本号。这条**必须**让用户看见 —— 静默地用一个来源不明的
//!   可执行文件去排版用户的文档，是这条链路上最坏的一种失败。
//!
//! 把这三类压成一个 `"下载失败"` 字符串，等于把"用户能修"和"我们能修"
//! 混成一件事 —— 于是用户会去重试一个永远不会好的东西。

use core::fmt;

/// 一次取件失败**归谁管**。
///
/// 调用方按这个分类决定怎么说话，而不是按 `Error` 的具体变体 ——
/// 变体是给日志看的，分类是给用户看的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// 调用方取消了取件。
    Cancelled,
    /// 网络那一段出了问题。**用户能修**：联网、换网络、稍后重试。
    Network,
    /// 清单本身不合规，或上游的产物形态与清单不符。**我们能修**，用户不能。
    Manifest,
    /// 拿到的字节与清单不符。**谁都不能修**，但必须让用户知道。
    Integrity,
    /// 本地磁盘、目录权限、可执行位。
    Io,
}

impl Reason {
    /// 一个稳定的短码。它进日志、进 IPC、也进测试断言 ——
    /// **不要**拿它当界面文案（文案会改，短码不该跟着改）。
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::Network => "network",
            Self::Manifest => "manifest",
            Self::Integrity => "integrity",
            Self::Io => "io",
        }
    }

    /// 这条失败**重试一次有没有意义**。
    ///
    /// 只有网络那一条是"过一会儿可能就好了"。其余的重试一万次也是同一个结果 ——
    /// 界面把"重试"按钮摆在一个永远不会好的错误旁边，比不摆更糟。
    #[must_use]
    pub const fn is_retryable(self) -> bool {
        matches!(self, Self::Network)
    }
}

impl fmt::Display for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

/// 取件失败的完整描述。
///
/// 每一个变体都带**足够复现的信息**（期望值 / 实得值 / 涉及的路径），
/// 而不是一句"失败了" —— 这一类错误一旦发生，日志里往往只剩这一行。
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// 在发出请求或读取响应时收到取消。
    #[error("Typst 下载已取消")]
    Cancelled,

    /// 清单不合规。`detail` 是**具体哪一条**不满足，不是"格式错误"。
    #[error("清单不合规：{detail}")]
    Manifest {
        /// 具体是哪一条不变量没满足。
        detail: String,
    },

    /// 这台机器（或调用方点名的那个平台）不在清单里。
    #[error("清单里没有 {triple} 这个平台")]
    UnknownTarget {
        /// 认不出的平台三元组（本机认不出时是 `平台-架构` 的原始组合）。
        triple: String,
    },

    /// 归档里找不到要取的那个成员。
    ///
    /// 带上归档里**实际有什么**：这一条几乎总是"上游换了归档布局"，
    /// 而那份成员清单就是修清单所需要的全部信息。
    #[error("归档里没有 {member}；这个归档里实际有：{members}")]
    MemberMissing {
        /// 清单里要取、但归档里没有的成员路径。
        member: String,
        /// 归档里实际存在的成员（用 `, ` 连接；过长时截断）。
        members: String,
    },

    /// 下载没成功。
    #[error("下载 {url} 失败：{detail}")]
    Download {
        /// 下载地址。
        url: String,
        /// 传输层或 HTTP 层的原始描述。
        detail: String,
    },

    /// 归档的字节与清单不符。
    #[error("归档哈希不符：清单说 {expected}，实得 {got}")]
    ArchiveHashMismatch {
        /// 清单里记的 sha256。
        expected: String,
        /// 实际算出来的 sha256。
        got: String,
    },

    /// 归档哈希对，但**解出来的可执行文件**与清单不符。
    ///
    /// 与上一条分开的理由：这一条意味着"归档没被动过，但里面的东西不是我们
    /// 量过的那一个"（归档布局变了 / 成员指到了别的文件），处置完全不同。
    #[error("可执行文件哈希不符：清单说 {expected}，实得 {got}")]
    BinaryHashMismatch {
        /// 清单里记的 binarySha256。
        expected: String,
        /// 实际算出来的 sha256。
        got: String,
    },

    /// 本地文件系统上的操作失败（建目录、写临时文件、改名、设可执行位）。
    #[error("{path} 上的操作失败：{detail}")]
    Io {
        /// 出问题的路径。
        path: String,
        /// 操作系统给的原始描述。
        detail: String,
    },
}

impl Error {
    /// 这条失败归谁管。
    #[must_use]
    pub fn reason(&self) -> Reason {
        match self {
            Self::Cancelled => Reason::Cancelled,
            Self::Download { .. } => Reason::Network,
            Self::Manifest { .. } | Self::UnknownTarget { .. } | Self::MemberMissing { .. } => {
                Reason::Manifest
            }
            Self::ArchiveHashMismatch { .. } | Self::BinaryHashMismatch { .. } => Reason::Integrity,
            Self::Io { .. } => Reason::Io,
        }
    }

    /// 造一个 `Io` 错误的便捷构造器（带上路径）。
    pub(crate) fn io(path: &std::path::Path, source: &std::io::Error) -> Self {
        Self::Io {
            path: path.display().to_string(),
            detail: source.to_string(),
        }
    }

    /// 造一个 `Manifest` 错误的便捷构造器。
    pub(crate) fn manifest(detail: impl Into<String>) -> Self {
        Self::Manifest {
            detail: detail.into(),
        }
    }
}

/// 本 crate 的结果类型。
pub type Result<T> = core::result::Result<T, Error>;
