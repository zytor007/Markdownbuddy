//! Tauri 命令与前端之间的契约。
//!
//! 拆成两个模块，对应两类完全不同的东西：
//!
//! * [`document`] —— 与**文件字节**有关。真相全部来自 `md-fs`，这一层只翻译。
//! * [`session`]  —— 与**界面状态**有关（最近文件、主题、字号、滚动位置）。
//! * [`watch`]    —— 与**时间**有关：别人改了文件时通知前端（T9e）。
//!
//! 三者的错误语义也不一样：`document` 是"文件出了状况"，`session` 基本只是
//! "写不了配置"，`watch` 只在"平台后端建不起来"时才出错。
//! 混在一个文件里会让人分不清某个处理分支到底在保护什么。

// Tauri 的命令签名**必须**按值接收参数，这不是疏忽：
//
// * `AppHandle` 由运行时注入，只能按值拿
// * 其余参数要满足 `DeserializeOwned` —— 反序列化器会消费掉输入，
//   借用类型根本过不了这道关
//
// 所以 `clippy::needless_pass_by_value` 对这个模块整体不适用。
// 它是针对普通函数的合理建议，而这里是框架强制的 ABI 形状。
#![allow(clippy::needless_pass_by_value)]

pub mod document;
pub mod environment;
pub mod export;
pub mod pdf;
pub mod print;
pub mod recovery;
pub mod sample;
pub mod session;
pub mod updater;
pub mod watch;

use std::path::{Path, PathBuf};

// A new output may not exist yet. Resolve its parent in that case, so a
// directory alias still compares consistently with the document path.
fn comparison_path(path: &Path) -> Option<PathBuf> {
    if let Ok(canonical) = path.canonicalize() {
        return Some(canonical);
    }
    let parent = path.parent()?.canonicalize().ok()?;
    Some(parent.join(path.file_name()?))
}

fn same_document_path(source: &Path, target: &Path) -> bool {
    source == target
        || comparison_path(source)
            .zip(comparison_path(target))
            .is_some_and(|(left, right)| left == right)
}
