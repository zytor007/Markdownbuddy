//! 取件器的命令行入口。
//!
//! ```text
//! cargo run -p md-typst --bin typst-fetch                    # 取本机这一份
//! cargo run -p md-typst --bin typst-fetch -- --target <triple>
//! cargo run -p md-typst --bin typst-fetch -- --into <dir>
//! cargo run -p md-typst --bin typst-fetch -- --check         # 不联网，只复核磁盘上那一份
//! cargo run -p md-typst --bin typst-fetch -- --force         # 在位也重取
//! ```
//!
//! # 为什么要有这个入口，而不是"反正测试都过了"
//!
//! 测试里的取件源是**起在 `127.0.0.1` 上的极简 HTTP 服务**。它证明得了
//! "下载 → 校验 → 解包 → 落位"每一格都对，证明不了**真的能从 GitHub 取到**：
//! 重定向、TLS、`Content-Length`、代理、公司网络 —— 那些东西只在真连一次时
//! 才第一次出现。工作约定 5 那条"只在发版/CI 才跑的判据等于没跑过"在这里的
//! 具体形态就是它：**必须有一个能当场跑一遍的入口**。
//!
//! # 为什么不是一份 Node 脚本
//!
//! 一开始这里是 `tools/fetch-typst.mjs`。删掉的理由是：它把"读清单 → 校验
//! 哈希 → 解包 → 落位"在 JS 里**又写了一遍**，而同样的判断在 `md-typst` 里
//! 已经有了。两份实现不会同时错，但会**分别**错 —— 而症状是"脚本说装好了、
//! 应用说没有"这种最难查的分叉。这里复用的是同一个 crate，逐字相同的代码路径。
//!
//! 顺带一个好处：清单里的哈希、版本绑定、平台映射都只有**一份**判据
//! （`cargo test -p md-typst`），不会出现"JS 那份忘了跟着改"。

#![forbid(unsafe_code)]

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use md_typst::{EnsureOptions, Fetcher, HttpFetcher, Result, ensure};

/// 默认落位目录：仓库里的一个 gitignore 掉的角落。
///
/// 刻意**不**去猜应用数据目录 —— 那是外壳的事（它才知道 Tauri 给了什么路径），
/// 而这里再算一遍就是"第二个关于平台约定的实现"。
const DEFAULT_INTO: &str = ".typst-cache/engine";

/// 解析出来的动作。
enum Command {
    /// 取件（或在不联网的前提下复核）。
    Fetch {
        into: PathBuf,
        options: EnsureOptions,
        check: bool,
    },
    Help,
}

fn main() -> ExitCode {
    match parse(std::env::args().skip(1).collect()) {
        Err(message) => {
            // 用法错误与取件失败是两件事：前者用户敲错了，后者链路坏了。
            // 混成一种输出会让人对着"下载失败"去查网络，而真正的问题是拼错了参数。
            eprintln!("✗ {message}\n\n{USAGE}");
            ExitCode::FAILURE
        }
        Ok(Command::Help) => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Ok(Command::Fetch {
            into,
            options,
            check,
        }) => match fetch(&into, &options, check) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("\n✗ {err}");
                eprintln!(
                    "  归类：{}（可重试：{}）",
                    err.reason(),
                    err.reason().is_retryable()
                );
                ExitCode::FAILURE
            }
        },
    }
}

fn fetch(into: &Path, options: &EnsureOptions, check: bool) -> Result<()> {
    if check {
        // 不联网的复核：用一个**一定失败**的取件源。磁盘上那一份哈希相符时，
        // 快路径会在碰取件源之前就返回 —— 于是"没联网也过了"这件事本身就是判据。
        let engine = ensure(into, &NoNetwork, options)?;
        println!("✓ {} 已就绪（未联网）", engine.binary.display());
        return Ok(());
    }

    println!("取件到 {} …", into.display());
    let engine = ensure(
        into,
        &md_typst::OfflineFirst {
            home: into,
            fallback: &HttpFetcher::new(),
        },
        options,
    )?;
    if engine.from_cache {
        println!("✓ 磁盘上已经有一份，且与清单相符（没有联网）");
    } else {
        println!("✓ 下载并装好");
    }
    println!("  版本   {}", engine.version);
    println!("  平台   {}", engine.triple);
    println!("  可执行 {}", engine.binary.display());
    for path in &engine.attribution {
        println!("  归属件 {}", path.display());
    }
    Ok(())
}

fn parse(args: Vec<String>) -> core::result::Result<Command, String> {
    let mut into = PathBuf::from(DEFAULT_INTO);
    let mut triple: Option<String> = None;
    let mut check = false;
    let mut force = false;

    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--into" => into = PathBuf::from(next(&mut it, "--into")?),
            "--target" => triple = Some(next(&mut it, "--target")?),
            "--check" => check = true,
            "--force" => force = true,
            "--help" | "-h" => return Ok(Command::Help),
            other => return Err(format!("不认识的参数 {other:?}")),
        }
    }

    Ok(Command::Fetch {
        into,
        options: EnsureOptions { triple, force },
        check,
    })
}

fn next(it: &mut impl Iterator<Item = String>, flag: &str) -> core::result::Result<String, String> {
    it.next().ok_or_else(|| format!("{flag} 后面缺一个值"))
}

const USAGE: &str = "\
用法：cargo run -p md-typst --bin typst-fetch -- [选项]

  --into <dir>       落位目录（默认 .typst-cache/engine）
  --target <triple>  取哪个平台的产物（默认本机）
  --check            不联网，只复核磁盘上那一份与清单相符
  --force            在位也重取
  -h, --help         看这段";

/// 一个永远失败的取件源 —— 给 `--check` 用。
///
/// 它存在的意义不是"省一次网络调用"，而是**把判据变成可观测的**：
/// 如果磁盘上那一份不完整，`--check` 会走到它这里并报出来；如果完整，
/// 它根本不会被调用。一个不会被调用的替身比一句"应该没联网"结实得多。
struct NoNetwork;

impl Fetcher for NoNetwork {
    fn fetch(&self, url: &str) -> Result<Vec<u8>> {
        Err(md_typst::Error::Download {
            url: url.to_owned(),
            detail: "--check 模式不联网：磁盘上那一份不完整或与清单不符".to_owned(),
        })
    }
}
