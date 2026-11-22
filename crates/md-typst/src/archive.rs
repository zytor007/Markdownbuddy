//! 从归档里把要的那几个成员取出来。
//!
//! ## 为什么是"取出字节"而不是"解包到目录"
//!
//! 解包到目录意味着**把归档里的路径交给文件系统** —— 于是 `../` 开头的成员名
//! 就有了意义（zip-slip），而归档是刚从网上取回来的东西。
//!
//! 这里的做法是：归档成员名**只用来做匹配**，一个字符都不会进入任何路径。
//! 落盘的文件名由我们自己算（见 [`crate::target::binary_file_name`] 与
//! [`crate::target::attribution_file_name`]）。于是"路径穿越"这一类问题
//! **在结构上不存在**，不需要靠一段过滤代码去守。
//!
//! ## 成员名按字节比，不按路径比
//!
//! 归档里的成员名是 `/` 分隔的字节串。把它当 `Path` 来比会在 Windows 上出岔子
//! （`Path` 会把 `\` 也当分隔符），而"在 Windows 上比不出来"这件事在 macOS 的
//! 测试里**永远看不见**。所以这里一律按原始字节比。
//!
//! ## 为什么不筛"只取普通文件"
//!
//! 上游的归档里有一条顶层目录条目（`typst-<triple>/`），它不是文件。
//! 筛它的那段代码**永远不会改变结果** —— 目录条目的名字带尾斜杠，与任何一个
//! 要取的成员名都不相等。一条没有区分输入的守卫留着，只会让人以为它守住了什么
//! （真按目录名撞上时，读出来的是空字节，而 `binarySha256` 会立刻报出来）。

use std::collections::BTreeMap;
use std::io::Cursor;

use crate::error::{Error, Result};
use crate::manifest::ArchiveFormat;

/// 按 `wanted` 取出成员，返回 `成员路径 → 字节`。
///
/// 返回的 map 里**每个 `wanted` 都有** —— 缺任何一个都是错误，不是"少一项"。
/// 少一项而继续走下去，症状是"引擎装好了但少了 `NOTICE`"这种静默缺失。
///
/// # 错误
///
/// * 归档解不开（不是合法的 xz / zip）→ [`Error::Manifest`]，因为它意味着
///   清单里的 `format` 与上游实际给的产物对不上；
/// * `wanted` 里有成员不在归档里 → [`Error::MemberMissing`]，带上归档里实际有的成员。
pub fn extract(
    archive: &[u8],
    format: ArchiveFormat,
    wanted: &[String],
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut found: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    match format {
        ArchiveFormat::TarXz => {
            let tar_bytes = decompress_xz(archive)?;
            let mut ar = tar::Archive::new(Cursor::new(tar_bytes));
            let entries = ar
                .entries()
                .map_err(|e| Error::manifest(format!("tar 归档读不出条目表：{e}")))?;
            for entry in entries {
                let mut entry =
                    entry.map_err(|e| Error::manifest(format!("tar 条目读不出来：{e}")))?;
                let name = entry.path_bytes().to_vec();
                let Some(name) = String::from_utf8(name).ok() else {
                    continue;
                };
                if !wanted.iter().any(|w| w == &name) {
                    continue;
                }
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut entry, &mut bytes)
                    .map_err(|e| Error::manifest(format!("tar 成员 {name} 读不出来：{e}")))?;
                let _ = found.insert(name, bytes);
            }
        }
        ArchiveFormat::Zip => {
            let mut zip = zip::ZipArchive::new(Cursor::new(archive))
                .map_err(|e| Error::manifest(format!("zip 归档读不出来：{e}")))?;
            // 成员名单**先取出来**：`by_name` 要可变借用整个归档，没法在它失败的
            // 那个闭包里再借一次。只读一次名单也顺带保证了报错里那份清单
            // 与"我们查过的那个归档"是同一个。
            let names = zip_names(&mut zip);
            for name in wanted {
                let mut file = zip.by_name(name).map_err(|_| missing(name, &names))?;
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut file, &mut bytes)
                    .map_err(|e| Error::manifest(format!("zip 成员 {name} 读不出来：{e}")))?;
                let _ = found.insert(name.clone(), bytes);
            }
        }
    }

    // tar 那一路是"遍历归档找匹配"，所以要在这里补上"没找到"的判断。
    // zip 那一路已经在上面的 `by_name` 里报了，但这里再兜一次也不重复：
    // 两条路都走同一个出口，缺成员的报错形态才是**一个**，不是两个。
    for name in wanted {
        if !found.contains_key(name) {
            return Err(missing(name, &list_members(archive, format)));
        }
    }

    Ok(found)
}

/// xz 解压。**纯 Rust**（`lzma-rs`），不链 liblzma —— 发布产物里有静态 musl 的
/// Linux 二进制，任何要链 C 库的解压器都会在交叉编译时变成一个新战场。
fn decompress_xz(archive: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    lzma_rs::xz_decompress(&mut Cursor::new(archive), &mut out)
        .map_err(|e| Error::manifest(format!("xz 解压失败（清单里的 format 是 tar.xz）：{e}")))?;
    Ok(out)
}

/// 归档里实际有哪些成员。**只在要报错时调用** —— 它要把归档再解一遍。
///
/// 全部列出来，不截断：真实归档只有 4 个成员，而报错里那份清单就是
/// 修 `vendor.json` 所需要的全部信息。截断阈值是一条量不出来的守卫
/// （夹具永远够不到那个长度），留着只会让人以为它守住了什么。
fn list_members(archive: &[u8], format: ArchiveFormat) -> Vec<String> {
    match format {
        ArchiveFormat::TarXz => {
            let Ok(bytes) = decompress_xz(archive) else {
                return Vec::new();
            };
            // `Archive` 必须活到 `entries()` 用完为止 —— 写成链式的话，
            // 归档会在一句话结束时就析构，而迭代器还指着它。
            let mut ar = tar::Archive::new(Cursor::new(bytes));
            let Ok(entries) = ar.entries() else {
                return Vec::new();
            };
            entries
                .filter_map(std::result::Result::ok)
                .filter_map(|e| String::from_utf8(e.path_bytes().to_vec()).ok())
                .collect()
        }
        ArchiveFormat::Zip => {
            let Ok(mut zip) = zip::ZipArchive::new(Cursor::new(archive)) else {
                return Vec::new();
            };
            zip_names(&mut zip)
        }
    }
}

fn zip_names(zip: &mut zip::ZipArchive<Cursor<&[u8]>>) -> Vec<String> {
    zip.file_names()
        .filter_map(std::result::Result::ok)
        .map(std::borrow::Cow::into_owned)
        .collect()
}

fn missing(member: &str, available: &[String]) -> Error {
    Error::MemberMissing {
        member: member.to_owned(),
        members: available.join(", "),
    }
}
