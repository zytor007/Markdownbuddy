//! 把「清单 → 下载 → 校验 → 解包 → 落位」串成**一个**动作。
//!
//! 调用方（桌面外壳）只需要回答一个问题：**引擎在不在**。剩下的都在这里，
//! 而且每一步的判断都能在裸进程里断言。
//!
//! ## 落位布局
//!
//! ```text
//! <home>/typst-<version>/
//!     typst-<triple>[.exe]     ← 可执行文件（落位动作的"提交点"）
//!     LICENSE                  ← 上游归档里的那一份，原样
//!     NOTICE                   ← 同上
//! ```
//!
//! 版本号进目录名，于是升级引擎时新版本落在新目录里，旧的那一份**不会**
//! 被半覆盖（用户下一次导出要么用旧的、要么用新的，不存在中间态）。
//!
//! ## 两次哈希比较，守的是两件不同的事
//!
//! * **归档哈希**：下载到的字节与官方那一份一致 —— 守传输链路；
//! * **二进制哈希**：解出来的可执行文件是我们量过的那一个 —— 守解包这一步。
//!
//! 第二次比较不是冗余：归档没被动过、但归档里那个成员**不是**我们量过的东西
//! （上游换了布局、`member` 指到了别的文件）是完全可能的，而它唯一的症状是
//! "排版出来的东西不对"。
//!
//! ## 为什么先写归属文件、最后写可执行文件
//!
//! 可执行文件的存在就是"装好了"的判据（下一次调用会先找它）。把它放在**最后**
//! 写，于是一次崩在中途的安装不会留下一个"看起来装好了、其实没有"的目录 ——
//! 下一次调用会重新装一遍，而不是对着一个残缺的引擎发呆。

use std::collections::BTreeMap;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use crate::archive;
use crate::error::{Error, Result};
use crate::fetch::Fetcher;
use crate::manifest::{Manifest, Target};
use crate::target::{attribution_file_name, binary_file_name, host_triple};
use crate::verify::sha256_hex;

/// 一次取件的选项。
#[derive(Debug, Clone, Default)]
pub struct EnsureOptions {
    /// 取哪个平台的产物。`None` = 本机。
    ///
    /// 之所以可指定：发布流程要给**别的平台**预置引擎，而"站在那台机器上"
    /// 不是总能做到的。指定一个清单里没有的三元组会返回
    /// [`Error::UnknownTarget`]。
    pub triple: Option<String>,
    /// 即使磁盘上已经有一份、哈希也相符，也重新取一遍。
    pub force: bool,
}

/// 一次成功取件的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Engine {
    /// 取的是哪个版本。
    pub version: String,
    /// 取的是哪个平台的产物。
    pub triple: String,
    /// 引擎目录（`<home>/typst-<version>`）。
    pub dir: PathBuf,
    /// 可执行文件的完整路径。
    pub binary: PathBuf,
    /// 一并落下的归属文件（`LICENSE` / `NOTICE`），按清单顺序。
    pub attribution: Vec<PathBuf>,
    /// `true` = **没有联网**，用的是磁盘上已经装好的那一份。
    ///
    /// 界面靠它决定要不要说"首次导出需要下载引擎"。`force` 为真时它一定是 `false`。
    pub from_cache: bool,
}

/// 确保引擎可用，返回它的位置。用的是**编译期嵌入的那一份清单**。
///
/// `home` 由调用方决定（外壳传的是应用数据目录下的一个子目录）—— 这一层
/// **不认识 Tauri**，也不认识任何平台约定的目录，于是它能在裸进程里被测。
///
/// # 错误
///
/// 见 [`crate::Error`]。调用方该按 [`crate::Error::reason`] 分类，而不是按变体 ——
/// 变体是给日志看的，分类是给用户看的。
pub fn ensure(home: &Path, fetcher: &dyn Fetcher, options: &EnsureOptions) -> Result<Engine> {
    let manifest = Manifest::embedded()?;
    ensure_with(&manifest, home, fetcher, options)
}

/// 同 [`ensure`]，但清单由调用方给。
///
/// 存在的理由是**测试**：真实清单指向 github.com，而"下载 → 校验 → 解包 → 落位"
/// 这条链路上的每一格判断都该能在不联网的前提下验。测试于是造一份指向本地
/// HTTP 服务的清单，走的是**逐字相同的代码路径**。
///
/// # 错误
///
/// 同 [`ensure`]。
pub fn ensure_with(
    manifest: &Manifest,
    home: &Path,
    fetcher: &dyn Fetcher,
    options: &EnsureOptions,
) -> Result<Engine> {
    let triple = match &options.triple {
        Some(t) => t.clone(),
        None => host_triple()?.to_owned(),
    };
    let target = manifest.target(&triple)?.clone();

    let dir = home.join(format!("typst-{}", manifest.version));
    let binary = dir.join(binary_file_name(&triple));
    let attribution: Vec<PathBuf> = target
        .attribution
        .iter()
        .map(|m| dir.join(attribution_file_name(m)))
        .collect();

    let layout = Engine {
        version: manifest.version.clone(),
        triple: triple.clone(),
        dir: dir.clone(),
        binary: binary.clone(),
        attribution: attribution.clone(),
        from_cache: false,
    };

    // 快路径：磁盘上已经有一份，而且**哈希相符**、归属文件也都在。
    //
    // 每次都对 45MB 的文件算一遍哈希，看起来是浪费。但它挡的是"上次安装崩在
    // 中途 / 磁盘出过问题 / 有人手动动过这个目录"这三件事，而它们的症状都是
    // "引擎跑起来才报错"，且报在用户导出文档的那一刻。
    if !options.force && is_installed(&binary, &attribution, &target)? {
        return Ok(Engine {
            from_cache: true,
            ..layout
        });
    }

    let url = manifest.download_url(&target);
    let archive_bytes = fetcher.fetch(&url)?;

    let got = sha256_hex(&archive_bytes);
    if got != target.sha256 {
        return Err(Error::ArchiveHashMismatch {
            expected: target.sha256.clone(),
            got,
        });
    }

    let mut wanted = vec![target.binary.clone()];
    wanted.extend(target.attribution.iter().cloned());
    let mut files = archive::extract(&archive_bytes, target.format, &wanted)?;

    let binary_bytes = take(&mut files, &target.binary)?;
    let got = sha256_hex(&binary_bytes);
    if got != target.binary_sha256 {
        return Err(Error::BinaryHashMismatch {
            expected: target.binary_sha256.clone(),
            got,
        });
    }

    std::fs::create_dir_all(&dir).map_err(|e| Error::io(&dir, &e))?;

    // 归属文件先写，可执行文件最后写（见文件头那条注释）。
    for (member, path) in target.attribution.iter().zip(attribution.iter()) {
        let bytes = take(&mut files, member)?;
        write_atomic(path, &bytes)?;
    }
    write_atomic(&binary, &binary_bytes)?;
    make_executable(&binary)?;

    Ok(layout)
}

/// 磁盘上那一份是不是完好的一份。
fn is_installed(binary: &Path, attribution: &[PathBuf], target: &Target) -> Result<bool> {
    if !binary.is_file() {
        return Ok(false);
    }
    if attribution.iter().any(|p| !p.is_file()) {
        return Ok(false);
    }
    let bytes = std::fs::read(binary).map_err(|e| Error::io(binary, &e))?;
    Ok(sha256_hex(&bytes) == target.binary_sha256)
}

/// 从解出来的成员里取走一个。
///
/// 缺成员在这里**不可能**发生 —— `archive::extract` 已经保证每个要的成员都在。
/// 真发生了，说明两处的 `wanted` 口径分叉了，那是我们自己的 bug。
fn take(files: &mut BTreeMap<String, Vec<u8>>, member: &str) -> Result<Vec<u8>> {
    files.remove(member).ok_or_else(|| Error::MemberMissing {
        member: member.to_owned(),
        members: files.keys().cloned().collect::<Vec<_>>().join(", "),
    })
}

/// 先写临时文件、再改名 —— 于是目标路径要么是**旧的完整内容**，要么是
/// **新的完整内容**，不存在"写了一半"。
///
/// 临时文件与目标在同一个目录里（改名只在同一个文件系统内是原子的）。
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let name = path.file_name().map_or_else(
        || String::from("engine"),
        |n| n.to_string_lossy().into_owned(),
    );
    let tmp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));

    std::fs::write(&tmp, bytes).map_err(|e| Error::io(&tmp, &e))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        // 改名失败就把临时文件清掉：留一堆 `.typst-....tmp` 在用户的数据目录里
        // 是那种"没人知道能不能删"的垃圾。
        let _ = std::fs::remove_file(&tmp);
        Error::io(path, &e)
    })
}

/// 给可执行文件加执行位。Windows 上没有这个概念，这里是空操作。
#[cfg(unix)]
fn make_executable(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    let mode = 0o755;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .map_err(|e| Error::io(path, &e))
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) -> Result<()> {
    Ok(())
}

/// Load a provisioned official archive before attempting the normal download.
/// This transport never bypasses the manifest or executable checks in ensure.
pub struct OfflineFirst<'a> {
    /// Same engine directory passed to ensure.
    pub home: &'a Path,
    /// Used only when the requested local archive is absent.
    pub fallback: &'a dyn Fetcher,
}

impl Fetcher for OfflineFirst<'_> {
    fn fetch(&self, url: &str) -> Result<Vec<u8>> {
        let manifest = Manifest::embedded()?;
        let Some(asset) = manifest
            .targets
            .values()
            .find(|target| manifest.download_url(target) == url)
            .map(|target| &target.asset)
        else {
            return self.fallback.fetch(url);
        };
        // Optional site-provisioned archive for the first export on an offline
        // machine. The file name is pinned, never supplied by a Markdown document.
        // A broken local pack must fail visibly, without a silent network fallback.
        let pack = self.home.join("offline").join(asset);
        match std::fs::symlink_metadata(&pack) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => self.fallback.fetch(url),
            _ => LocalArchive(&pack).fetch(url),
        }
    }
}

impl std::fmt::Debug for OfflineFirst<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OfflineFirst")
            .field("home", &self.home)
            .finish_non_exhaustive()
    }
}

/// A user-selected local archive. No network fallback is available. Pass
/// this to ensure with force=true to verify even if an engine is installed.
#[derive(Debug)]
pub struct LocalArchive<'a>(pub &'a Path);

impl Fetcher for LocalArchive<'_> {
    fn fetch(&self, _url: &str) -> Result<Vec<u8>> {
        const MAX: u64 = 64 * 1024 * 1024;
        let path = self.0;
        let invalid = || Error::io(path, &std::io::Error::other("invalid offline archive"));
        let metadata = std::fs::symlink_metadata(path).map_err(|e| Error::io(path, &e))?;
        if !metadata.is_file() || metadata.len() > MAX {
            return Err(invalid());
        }
        let mut bytes = Vec::with_capacity(usize::try_from(metadata.len()).map_err(|_| invalid())?);
        std::fs::File::open(path)
            .and_then(|file| file.take(MAX + 1).read_to_end(&mut bytes))
            .map_err(|e| Error::io(path, &e))?;
        if bytes.len() as u64 > MAX {
            return Err(invalid());
        }
        Ok(bytes)
    }
}
