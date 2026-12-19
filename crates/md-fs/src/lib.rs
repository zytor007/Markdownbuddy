//! # md-fs —— Markdown 文件层
//!
//! 这一层存在的唯一理由，是让下面这条红线在工程上**无法被绕过**：
//!
//! > **原始 Markdown 是唯一真源。**
//!
//! MarkdownBuddy 会做很多视图层加工 —— 表格排序、筛选、折叠、装饰、重新缩进。
//! 这些加工**永远不落盘**。用户按下保存时，写回磁盘的字节必须与"用户没改过的
//! 那些行"完全一致，包括：
//!
//! * **行尾符**：`CRLF` / `LF` / `CR`，**逐行保留**，而不是统一成"主流那一种"
//! * **BOM**：探测到就原样写回，不擅自添加，也不擅自删除
//! * **编码**：先严格试 UTF-8，失败才探测；非 UTF-8 文件默认**禁止自动保存**
//!
//! 这三条正是 Windows 上最容易毁掉用户文件的地方（实施方案 §3.2 的 W1/W2/W3），
//! 所以它们必须在 M0 就实现，并由字节级测试守着。
//!
//! ## 保证
//!
//! 对 UTF-8（含 BOM）与 UTF-16（含 BOM）文件：
//!
//! ```text
//! encode(decode(bytes)) == bytes      // 逐字节相等
//! ```
//!
//! 对非 UTF-8 的传统编码（GBK / GB18030 / Big5 …），解码是尽力而为的。
//! 若无法无损还原（例如文件中存在非法字节序列），[`Document`] 会直接**拒绝写入**，
//! 而不是把 U+FFFD 替换字符写回去毁掉原文件。此时用 [`Document::save_as_utf8`]
//! 显式另存为新文件。
//!
//! ## 为什么是独立 crate
//!
//! 这一层零 Tauri 依赖、零 UI 依赖，因此 `cargo test -p md-fs` 几秒就能跑完。
//! 一条"永不损坏用户文件"的红线如果只能靠跑整个桌面应用来验证，它迟早会被绕过。

#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod atomic;
mod bom;
mod document;
mod encoding;
mod eol;
mod error;

// 本 crate 自己的测试要用它；本仓库内的其它 crate 通过 `test-util` feature 打开。
// `pub` 是必须的（要能 re-export 出去），但默认不编译，所以不会出现在外部使用者的
// 依赖面上。
#[cfg(any(test, feature = "test-util"))]
pub mod testutil;

pub use atomic::{install_output, output_revision, preflight_output, write_bytes, write_output};
pub use bom::Bom;
pub use document::{Document, SaveOptions, SaveOutcome};
pub use encoding::{Decoded, FileEncoding, decode, encode, is_lossless, round_trips};
pub use eol::{LineEnding, LineEndingMap, normalize_newlines};
pub use error::Error;

/// 本 crate 的结果类型别名。
pub type Result<T> = core::result::Result<T, Error>;
