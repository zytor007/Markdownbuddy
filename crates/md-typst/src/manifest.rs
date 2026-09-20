//! 清单：**我们要取哪个 Typst、它的字节长什么样**。
//!
//! 数据在 `crates/md-typst/vendor.json`，编译期用 `include_str!` 嵌进二进制 ——
//! 于是"运行期照什么下载"与"仓库里那一份"**不可能**分叉（它们是同一串字节）。
//! 开发期取件与离线复核走**同一个 crate 的** `typst-fetch` bin，逐字相同的代码路径。
//!
//! ## 为什么清单要自带校验，而不是"相信它是手写的所以是对的"
//!
//! 这份文件是**手写的**（哈希由一次实测产出，但结构与版本号是人填的），
//! 而它写错的下场不是报错，是**悄悄取错东西**：
//!
//! * 版本号写成上一个版本 → 归档名里**没有**版本号（上游把版本放在 URL 路径里），
//!   于是"取错版本"这件事在文件名上完全看不出来；
//! * `sha256` 少写一位 → 校验永远失败，但失败信息会指向"下载被换了"，
//!   而真正的原因是我们抄错了一个字符；
//! * `attribution` 指到了归档外 → 解包时静默少一个文件。
//!
//! 所以这里把每一条不变量都写成**会拒绝**的检查，并且每条都带**具体是哪一条**，
//! 而不是一句"清单格式错误"。

use std::collections::BTreeMap;

use serde::Deserialize;

use crate::error::{Error, Result};
use crate::target::{archive_root, attribution_file_name};

/// 编译期嵌进二进制的那一份清单原文。
///
/// 与磁盘上 `crates/md-typst/vendor.json` 是**同一个文件** —— 这是"唯一真源"的实现方式，
/// 不是一句约定（`tests/manifest.rs` 里有一格专门盯这件事）。
pub const EMBEDDED: &str = include_str!("../vendor.json");

/// 归档的封装形态。清单里的 `format` 字段。
///
/// ⚠️ 这里刻意**没有** `as_str()`。曾经有过一个，注释说"错误信息与测试断言都用它"
/// —— 实际上一个调用点都没有，于是它变成一段改错了也没人会知道的代码。
/// 需要它的时候（比如外壳要把 `format` 显示出来）再加回来，那时它自然会有判据。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum ArchiveFormat {
    /// `.tar.xz`（macOS / Linux 的产物）。
    #[serde(rename = "tar.xz")]
    TarXz,
    /// `.zip`（Windows 的产物）。
    #[serde(rename = "zip")]
    Zip,
}

/// 一个平台的取件方式。
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    /// 归档文件名。⚠️ 上游的归档名里**没有版本号** —— 版本在 URL 路径里。
    pub asset: String,
    /// 归档的 sha256（64 位小写 hex）。
    pub sha256: String,
    /// 归档的封装形态。
    pub format: ArchiveFormat,
    /// 可执行文件在归档里的成员路径。
    pub binary: String,
    /// **解出来之后**的可执行文件的 sha256（64 位小写 hex）。
    #[serde(rename = "binarySha256")]
    pub binary_sha256: String,
    /// 要一并取出、落在引擎目录里的归属文件（`LICENSE` / `NOTICE`）的成员路径。
    pub attribution: Vec<String>,
    /// 这一条的说明。可选，只为人读。
    #[serde(rename = "_note", default)]
    pub note: Option<String>,
}

/// 整份清单。
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    /// 文件头的说明。
    #[serde(rename = "_note", default)]
    pub note: Option<String>,
    /// 归档哈希的出处。
    #[serde(rename = "_digestSource", default)]
    pub digest_source: Option<String>,
    /// 二进制哈希的出处。
    #[serde(rename = "_binarySha256Source", default)]
    pub binary_sha256_source: Option<String>,
    /// 归属文件的说明。
    #[serde(rename = "_attributionNote", default)]
    pub attribution_note: Option<String>,
    /// 版本号，`x.y.z`。
    pub version: String,
    /// 下载地址前缀，**以 `/` 结尾**；拼上 `v{version}/{asset}` 才是完整地址。
    #[serde(rename = "releaseBase")]
    pub release_base: String,
    /// 平台三元组 → 取件方式。
    pub targets: BTreeMap<String, Target>,
}

impl Manifest {
    /// 从 JSON 原文解析并校验。
    ///
    /// # 错误
    ///
    /// JSON 语法错误、缺字段、类型不对，以及任何一条不变量不满足，
    /// 都返回 [`Error::Manifest`]，`detail` 里写清**具体是哪一条**。
    pub fn parse(text: &str) -> Result<Self> {
        let manifest: Self = serde_json::from_str(text)
            .map_err(|e| Error::manifest(format!("不是合法的清单 JSON：{e}")))?;
        manifest.validate()?;
        Ok(manifest)
    }

    /// 嵌入的那一份（编译期已经确定，运行期只是解析一次）。
    ///
    /// # 错误
    ///
    /// 嵌入的清单不合规。这在开发期就该被 `cargo test` 抓住；
    /// 运行期真发生，说明发出去的二进制里带着一份坏清单。
    pub fn embedded() -> Result<Self> {
        Self::parse(EMBEDDED)
    }

    /// 取某个平台的取件方式。
    ///
    /// # 错误
    ///
    /// 清单里没有这个三元组时返回 [`Error::UnknownTarget`]。
    pub fn target(&self, triple: &str) -> Result<&Target> {
        self.targets
            .get(triple)
            .ok_or_else(|| Error::UnknownTarget {
                triple: triple.to_owned(),
            })
    }

    /// 某个平台的完整下载地址。
    ///
    /// ⚠️ 版本号在这里才第一次出现 —— 上游的归档名里没有它。
    #[must_use]
    pub fn download_url(&self, target: &Target) -> String {
        format!("{}v{}/{}", self.release_base, self.version, target.asset)
    }

    /// 逐条核对不变量。**每一条都要有会红的用例**（见 `tests/manifest.rs`）。
    fn validate(&self) -> Result<()> {
        // 1. 版本号形态。写成 `0.15` 或 `v0.15.1` 都会让拼出来的地址指向 404。
        if !is_dotted_triple(&self.version) {
            return Err(Error::manifest(format!(
                "version 不是 x.y.z 形态：{:?}",
                self.version
            )));
        }

        // 2. 前缀必须以 `/` 结尾，否则会拼出 `.../download/v0.15.1typst-....tar.xz`。
        if self.release_base.is_empty() || !self.release_base.ends_with('/') {
            return Err(Error::manifest(format!(
                "releaseBase 必须非空且以 `/` 结尾：{:?}",
                self.release_base
            )));
        }

        // 3. 一个平台都没有的清单是"什么都取不到"，不是"还没配好"。
        if self.targets.is_empty() {
            return Err(Error::manifest("targets 是空的"));
        }

        for (triple, target) in &self.targets {
            // 4. 两个哈希都必须是 64 位小写 hex。
            //    抄错一个字符的下场是"校验永远失败"，而错误信息会指向下载方 ——
            //    所以形态检查必须发生在用它之前。
            if !is_lower_hex64(&target.sha256) {
                return Err(Error::manifest(format!(
                    "{triple}: sha256 不是 64 位小写 hex：{:?}",
                    target.sha256
                )));
            }
            if !is_lower_hex64(&target.binary_sha256) {
                return Err(Error::manifest(format!(
                    "{triple}: binarySha256 不是 64 位小写 hex：{:?}",
                    target.binary_sha256
                )));
            }

            // 5. 三个"必须有"的字符串。
            if target.asset.is_empty() {
                return Err(Error::manifest(format!("{triple}: asset 是空的")));
            }
            if target.binary.is_empty() {
                return Err(Error::manifest(format!("{triple}: binary 是空的")));
            }
            if target.attribution.is_empty() {
                return Err(Error::manifest(format!(
                    "{triple}: attribution 是空的 —— 上游的归档里确实带着 LICENSE 与 NOTICE，\
                     空数组意味着解包时会把它们扔掉"
                )));
            }

            // 6. 归属件必须与可执行文件同处一个顶层目录 —— 它们来自同一个归档。
            //    指到别处意味着解包时静默少一个文件。
            let root = archive_root(&target.binary);
            for member in &target.attribution {
                if archive_root(member) != root {
                    return Err(Error::manifest(format!(
                        "{triple}: attribution 里的 {member:?} 与 binary {:?} 不在同一个顶层目录",
                        target.binary
                    )));
                }
            }

            // 7. 归属件的**文件名**必须互不相同。
            //    引擎按文件名把它们落进同一个目录（`LICENSE` / `NOTICE`），
            //    重名 = 后一个静默盖掉前一个。
            let mut names: Vec<&str> = target
                .attribution
                .iter()
                .map(|m| attribution_file_name(m))
                .collect();
            let total = names.len();
            names.sort_unstable();
            names.dedup();
            if names.len() != total {
                return Err(Error::manifest(format!(
                    "{triple}: attribution 里有重名的文件，落盘时会互相覆盖：{:?}",
                    target.attribution
                )));
            }

            // 8. `format` 必须与 `asset` 的后缀一致。
            //    加平台时最容易犯的错是**复制一段然后只改一半** —— 文件名改了、
            //    `format` 忘了改。而它的症状是一条把人引向错误方向的报错：
            //    "xz 解压失败（清单里的 format 是 tar.xz）"，看起来像解包器坏了。
            //    两种形态在**文件名的后缀**上是有区别的，所以这一条查得出来。
            let suffix = match target.format {
                ArchiveFormat::TarXz => ".tar.xz",
                ArchiveFormat::Zip => ".zip",
            };
            if !target.asset.ends_with(suffix) {
                return Err(Error::manifest(format!(
                    "{triple}: asset {:?} 的后缀与 format 对不上 —— \
                     这一条的 format 决定它该以 {suffix} 结尾",
                    target.asset
                )));
            }
        }

        Ok(())
    }
}

/// `x.y.z`，三段都是十进制数字。
fn is_dotted_triple(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// 64 位小写十六进制。**不接受**大写 —— 清单里两份哈希都是小写，
/// 混进一个大写就意味着有人手抄过。
fn is_lower_hex64(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
