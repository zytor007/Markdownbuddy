//! # md-typst —— 导出引擎的取件层
//!
//! 这一层回答一个问题：**怎么把一个可用的 Typst 可执行文件弄到用户机器上，
//! 而且知道它就是我们要的那一个。**
//!
//! ## 为什么不随包
//!
//! 导出 PDF 用的是 [Typst](https://typst.app)。它每个平台的二进制解出来
//! 30–53MB（实测：最小的 macOS arm64 是 42.9MB，最大的 Linux x86_64 是 53.2MB），
//! 而实施方案 §6.3 给安装包定的门槛是 **< 15MB**。随包会把门槛破掉两三倍，
//! 而这个门槛是产品自己写下来的东西 —— 破了就要**显式地**破（改门槛、写理由、
//! 记成与方案的偏离），不能默默破。
//!
//! 所以选的是**按需下载**：安装包保持小，首次导出时取一次，之后一直用本地那一份。
//! 代价是首次导出要联网，而"网络被挡住时怎么办"必须**如实**写进
//! `docs/04` §2.3 —— 这一层能做的是把失败讲清楚（见 [`Error::reason`]），
//! 不是假装它不会发生。
//!
//! ## 唯一真源
//!
//! 要取哪个版本、它的字节长什么样，全在 [`manifest::EMBEDDED`]（编译期嵌入的
//! `vendor.json`）。版本号还必须与 `packages/md-export/src/export/typst-facts.json`
//! 里记的那个一致 —— 那张表是探针拿**真二进制**跑出来的转义规则与符号名，
//! 记的是"这些结论是在哪个版本上验的"。两边一分叉，就意味着我们可能正在取一个
//! **没验过**的编译器，而全套测试照旧全绿。
//!
//! ## 一次取件的六步
//!
//! ```text
//! 清单（编译期嵌入）
//!   → 选平台三元组
//!   → 下载归档          Fetcher（整条链路上唯一需要真网络的接口）
//!   → 校验归档 sha256    守传输链路
//!   → 解包取出成员       纯内存，成员名不接触文件系统
//!   → 校验二进制 sha256  守解包这一步
//!   → 原子落位           可执行文件最后写
//! ```
//!
//! ## 为什么是独立 crate
//!
//! 外壳不做任何字节判断（架构红线 8），而"哈希对不对"正是字节判断。
//! 放进来之后，`cargo test -p md-typst` 能在几秒内跑完全套 —— 包括
//! "起一个本地 HTTP 服务当真源"的端到端取件用例，不需要外网、不需要 Tauri。

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod archive;
pub mod compile;
pub mod engine;
pub mod error;
pub mod fetch;
pub mod manifest;
pub mod target;
pub mod verify;

pub use compile::{CompileError, CompileOptions, CompileReport, DEFAULT_TIMEOUT, compile_pdf};
pub use engine::{Engine, EnsureOptions, LocalArchive, OfflineFirst, ensure, ensure_with};
pub use error::{Error, Reason, Result};
pub use fetch::{Fetcher, HttpFetcher};
pub use manifest::{ArchiveFormat, Manifest, Target};
pub use target::{archive_root, attribution_file_name, binary_file_name, host_triple, triple_for};
pub use verify::sha256_hex;
