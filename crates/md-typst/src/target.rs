//! 平台身份 → 清单里的三元组。
//!
//! 这一层刻意拆成两个函数：
//!
//! * [`triple_for`] 是**纯的** —— 输入 `(os, arch)` 两个字符串，输出三元组。
//!   于是六个平台 × 若干认不出的组合可以在一次 `cargo test` 里全跑一遍，
//!   不需要真的站在那台机器上。
//! * [`host_triple`] 只是把 `std::env::consts` 递进去。它自己没有任何判断。
//!
//! 这么拆的理由是实测过的：平台判断写在 `cfg!` 里的话，"Windows arm64 该取哪个
//! 归档"这件事只有在 Windows arm64 机器上才验得了。而它恰恰是最容易写错的一格
//! —— 上游给的是 `aarch64-pc-windows-msvc`，不是 `arm64-pc-windows-msvc`。

use crate::error::{Error, Result};

/// 支持的平台组合。**顺序即清单里的顺序**（Windows 优先）。
const TABLE: &[(&str, &str, &str)] = &[
    ("windows", "x86_64", "x86_64-pc-windows-msvc"),
    ("windows", "aarch64", "aarch64-pc-windows-msvc"),
    ("macos", "aarch64", "aarch64-apple-darwin"),
    ("macos", "x86_64", "x86_64-apple-darwin"),
    ("linux", "x86_64", "x86_64-unknown-linux-gnu"),
    ("linux", "aarch64", "aarch64-unknown-linux-gnu"),
];

/// `std::env::consts::OS` 的取值 → 本表用的名字。
///
/// 之所以要这一层翻译：`consts::OS` 在 macOS 上是 `"macos"`，而三元组里那一段
/// 是 `apple-darwin`；Linux 上是 `"linux"`，三元组里是 `unknown-linux-gnu`。
/// 直接把 `consts::OS` 拼进三元组是拼不出来的。
fn os_name(os: &str) -> Option<&'static str> {
    match os {
        "windows" => Some("windows"),
        "macos" => Some("macos"),
        "linux" => Some("linux"),
        _ => None,
    }
}

/// `std::env::consts::ARCH` 的取值 → 本表用的名字。
///
/// `consts::ARCH` 给的是 `aarch64`（不是 `arm64`），与三元组一致；
/// 这一层存在只是为了把"认不出的架构"变成 `None` 而不是拼出一个不存在的三元组。
fn arch_name(arch: &str) -> Option<&'static str> {
    match arch {
        "x86_64" => Some("x86_64"),
        "aarch64" => Some("aarch64"),
        _ => None,
    }
}

/// `(操作系统, 架构)` → 平台三元组。认不出返回 `None`。
///
/// 入参是 `std::env::consts::OS` / `ARCH` 的字面值（`"macos"` / `"aarch64"`），
/// 不是三元组里那一段。
#[must_use]
pub fn triple_for(os: &str, arch: &str) -> Option<&'static str> {
    let os = os_name(os)?;
    let arch = arch_name(arch)?;
    TABLE
        .iter()
        .find(|(o, a, _)| *o == os && *a == arch)
        .map(|(_, _, triple)| *triple)
}

/// 本机该取哪一个三元组。
///
/// # 错误
///
/// 本机的平台组合不在清单里（例如 32 位 Windows、FreeBSD）时返回
/// [`Error::UnknownTarget`]，`triple` 里是 `平台-架构` 的原始组合 ——
/// 用户看得懂，而且它正好是往清单里加一条时需要的全部信息。
pub fn host_triple() -> Result<&'static str> {
    triple_for(std::env::consts::OS, std::env::consts::ARCH).ok_or_else(|| Error::UnknownTarget {
        triple: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
    })
}

/// 引擎目录里那个可执行文件叫什么。
///
/// 带上三元组而不是直接叫 `typst`：引擎目录可能同时躺着几个平台的产物
/// （开发机上就是这么用的），重名会让人对着一个跑不起来的二进制发呆。
///
/// ⚠️ Windows 上必须是 `.exe` —— 不是给系统看的（我们按完整路径 `spawn`），
/// 是给人看的：一个没有扩展名的 PE 文件在资源管理器里显示成"未知应用"。
#[must_use]
pub fn binary_file_name(triple: &str) -> String {
    if triple.contains("windows") {
        format!("typst-{triple}.exe")
    } else {
        format!("typst-{triple}")
    }
}

/// 归档成员路径里的第一段（顶层目录）。没有 `/` 时是整个字符串。
///
/// 用 `split_once` 而不是 `split('/').next()`：后者**永远**返回 `Some`
/// （哪怕空串也有一项），于是"没有 `/`"那个分支写不出来、也测不到 ——
/// 一条没有区分输入的分支留着只会让人以为它被守住了。
#[must_use]
pub fn archive_root(member: &str) -> &str {
    member.split_once('/').map_or(member, |(head, _)| head)
}

/// 归属文件（`LICENSE` / `NOTICE`）落进引擎目录时叫什么。
///
/// 取归档成员路径的最后一段，**不做改名**：上游那个文件叫 `NOTICE`，
/// 我们落盘就叫 `NOTICE`。改名会让"这就是上游给的那一份"这件事失去凭据。
///
/// 同样用 `rsplit_once`：没有 `/` 时它自己就是文件名（上游真把归档摊平了
/// 也不该崩）。
#[must_use]
pub fn attribution_file_name(member: &str) -> &str {
    member.rsplit_once('/').map_or(member, |(_, tail)| tail)
}
