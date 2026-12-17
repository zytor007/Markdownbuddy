//! 端到端：**下载 → 校验 → 解包 → 落位**，走的是生产那条逐字相同的路径。
//!
//! 唯一被替换掉的是"字节从哪儿来"：真清单指向 github.com，这里指向一个
//! 起在 `127.0.0.1` 上的极简 HTTP 服务。于是整条链路（含生产使用的
//! [`md_typst::HttpFetcher`]）都在测试里真的跑了一遍 —— 不联网、不依赖外网，
//! 也不需要 Tauri。
//!
//! ## 两份夹具清单，一份 tar.xz 一份 zip
//!
//! 归档形态是按平台分的（macOS / Linux 是 tar.xz，Windows 是 zip），而
//! "Windows 那一支到底走不走得通"这件事只有在测试里**都跑一遍**才知道。
//! 两条路各自有解包器，只测一条的话另一条整个是盲区。

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use md_fs::testutil::TempDir;
use md_typst::manifest::Manifest;
use md_typst::{
    Engine, EnsureOptions, Error, Fetcher, HttpFetcher, Reason, ensure_with, sha256_hex,
};

const TAR_XZ: &[u8] = include_bytes!("fixtures/tiny.tar.xz");
const ZIP: &[u8] = include_bytes!("fixtures/tiny.zip");

const TAR_XZ_SHA: &str = "6d48036dc98d8ca693232ee718d06aac77045a0b87159035c1c02491b6e347e9";
const ZIP_SHA: &str = "381c29d18f18ed4995dff3c10809d260d5aaffa2fa7c94a6e5910dc1ba9010e3";

const TAR_TRIPLE: &str = "aarch64-apple-darwin";
const ZIP_TRIPLE: &str = "x86_64-pc-windows-msvc";

const TAR_BINARY_SHA: &str = "9a40e0750811ec08c4b139e63408f016db74eaf8e1b36a053d4ac16e0189ecf8";
const ZIP_BINARY_SHA: &str = "816633bb95baaec284d80a639758d643e2133e9922f4ead70d983df050c35ce2";
const LICENSE_SHA: &str = "768f23ce485cf25ba762c8e5920dd58f392141b4669eaa7881baf208b83ca5c8";
const NOTICE_SHA: &str = "18758fcd086f0d90c0d9824b9afe25e37fdc5f7e8622bf953613c2314c5b82c0";

// ── 一个极简的 HTTP 服务 ──────────────────────────────────────────────

/// 起一个只认 `GET`、永远回同一份字节的服务。
///
/// 每个请求一条连接（回 `Connection: close`）—— 于是"发了几次请求"这件事
/// 可以简单地用一个计数器量，不用去猜连接复用。
struct Server {
    port: u16,
    hits: Arc<AtomicUsize>,
}

impl Server {
    /// `body` 收 `impl Into<Vec<u8>>` 而不是 `&'static [u8]`：有一条用例要回一个
    /// **十几 MB 的合成响应体**（见 `a_body_bigger_than_ureqs_default_limit_...`），
    /// 而那种东西没法写成静态常量。夹具归档本身照旧是 `include_bytes!` 的。
    fn serving(body: impl Into<Vec<u8>>, status: u16) -> Self {
        let body: Vec<u8> = body.into();
        let listener = TcpListener::bind("127.0.0.1:0").expect("绑不上本地端口");
        let port = listener.local_addr().expect("拿不到本地端口").port();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&hits);

        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let _ = counter.fetch_add(1, Ordering::SeqCst);
                // 把请求头读掉再回 —— 不回读的话，某些客户端会因为写管道被关而报错，
                // 而那个错误看起来像"服务坏了"。
                let mut scratch = [0_u8; 4096];
                let _ = stream.read(&mut scratch);
                let head = format!(
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\n\
                     Content-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });

        Self { port, hits }
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    /// 拼一份指向这个服务的清单。
    ///
    /// ⚠️ 这里用 `format!` 而不是 `serde_json::json!`：后者的 `{ triple: … }`
    /// 会把 `triple` 当成**字面键名**，于是清单里永远只有一个叫 `triple` 的平台。
    /// 那种错在"请求发不出去"之前完全不显眼。
    #[allow(clippy::too_many_arguments)]
    fn manifest(
        &self,
        version: &str,
        triple: &str,
        asset: &str,
        format: &str,
        sha: &str,
        binary_sha: &str,
        members: &[&str],
    ) -> Manifest {
        let binary = if triple.contains("windows") {
            format!("typst-{triple}/typst.exe")
        } else {
            format!("typst-{triple}/typst")
        };
        let attribution: Vec<String> = members
            .iter()
            .map(|m| format!("\"typst-{triple}/{m}\""))
            .collect();
        let json = format!(
            r#"{{
  "version": "{version}",
  "releaseBase": "http://127.0.0.1:{}/releases/download/",
  "targets": {{
    "{triple}": {{
      "asset": "{asset}",
      "sha256": "{sha}",
      "format": "{format}",
      "binary": "{binary}",
      "binarySha256": "{binary_sha}",
      "attribution": [{}]
    }}
  }}
}}"#,
            self.port,
            attribution.join(", ")
        );
        Manifest::parse(&json).expect("夹具清单本身必须合法")
    }

    /// tar.xz 那一份（可执行 + LICENSE + NOTICE，**不含** README.md）。
    fn tar_manifest(&self) -> Manifest {
        self.manifest(
            "1.2.3",
            TAR_TRIPLE,
            "tiny.tar.xz",
            "tar.xz",
            TAR_XZ_SHA,
            TAR_BINARY_SHA,
            &["LICENSE", "NOTICE"],
        )
    }

    /// zip 那一份。
    fn zip_manifest(&self) -> Manifest {
        self.manifest(
            "1.2.3",
            ZIP_TRIPLE,
            "tiny.zip",
            "zip",
            ZIP_SHA,
            ZIP_BINARY_SHA,
            &["LICENSE", "NOTICE"],
        )
    }
}

/// 装一次，返回结果。
fn install(manifest: &Manifest, home: &Path, force: bool) -> Result<Engine, Error> {
    ensure_with(
        manifest,
        home,
        &HttpFetcher::new(),
        &EnsureOptions {
            triple: None,
            force,
        },
    )
}

/// 取件时点名要哪个三元组（本机三元组与夹具无关，所以每次都要点名）。
fn install_for(
    manifest: &Manifest,
    home: &Path,
    triple: &str,
    force: bool,
) -> Result<Engine, Error> {
    ensure_with(
        manifest,
        home,
        &HttpFetcher::new(),
        &EnsureOptions {
            triple: Some(triple.to_owned()),
            force,
        },
    )
}

fn read(path: &Path) -> Vec<u8> {
    std::fs::read(path).unwrap_or_else(|e| panic!("读不到 {}：{e}", path.display()))
}

/// 目录里的文件名（排序后）。
fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

// ── 主路径 ────────────────────────────────────────────────────────────

#[test]
fn installs_the_engine_from_a_local_http_server() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-install");

    let engine = install_for(&server.tar_manifest(), home.path(), TAR_TRIPLE, false).unwrap();

    assert!(!engine.from_cache, "第一次装必须是真下载");
    assert_eq!(engine.version, "1.2.3");
    assert_eq!(engine.triple, TAR_TRIPLE);
    assert_eq!(engine.dir, home.path().join("typst-1.2.3"));

    // 可执行文件：位置、内容、**名字**。
    assert!(engine.binary.is_file());
    assert_eq!(
        engine.binary.file_name().unwrap(),
        md_typst::binary_file_name(TAR_TRIPLE).as_str(),
        "落盘的名字必须由我们算，不能用归档里的成员名"
    );
    assert_eq!(sha256_hex(&read(&engine.binary)), TAR_BINARY_SHA);
    assert!(
        String::from_utf8_lossy(&read(&engine.binary)).contains("typst 0.15.1 (fixture)"),
        "取回来的不是那个可执行文件"
    );

    // 归属文件：上游给的那两份，一个不少。
    assert_eq!(engine.attribution.len(), 2);
    assert_eq!(
        engine.attribution[0].file_name().unwrap(),
        "LICENSE",
        "落盘时保留上游的文件名"
    );
    assert_eq!(sha256_hex(&read(&engine.attribution[0])), LICENSE_SHA);
    assert_eq!(sha256_hex(&read(&engine.attribution[1])), NOTICE_SHA);

    // 目录里**恰好**这三样 —— README.md 不该被顺手带进来，临时文件也不该留下。
    assert_eq!(
        entries(&engine.dir),
        vec!["LICENSE", "NOTICE", "typst-aarch64-apple-darwin"]
    );

    assert_eq!(server.hits(), 1);
}

#[test]
fn the_zip_path_installs_too() {
    let server = Server::serving(ZIP, 200);
    let home = TempDir::new("md-typst-zip");

    let engine = install_for(&server.zip_manifest(), home.path(), ZIP_TRIPLE, false).unwrap();

    assert_eq!(sha256_hex(&read(&engine.binary)), ZIP_BINARY_SHA);
    assert_eq!(
        engine.binary.file_name().unwrap(),
        "typst-x86_64-pc-windows-msvc.exe",
        "Windows 上的落盘名要带 .exe"
    );
    assert_eq!(
        entries(&engine.dir),
        vec!["LICENSE", "NOTICE", "typst-x86_64-pc-windows-msvc.exe"]
    );
}

#[cfg(unix)]
#[test]
fn the_installed_binary_is_executable() {
    use std::os::unix::fs::PermissionsExt as _;

    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-exec");
    let engine = install_for(&server.tar_manifest(), home.path(), TAR_TRIPLE, false).unwrap();

    let mode = std::fs::metadata(&engine.binary)
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o111, 0o111, "少了执行位，spawn 时会报权限拒绝");
}

#[test]
fn a_second_call_never_touches_the_network() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-cache");
    let manifest = server.tar_manifest();

    let first = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    assert!(!first.from_cache);
    assert_eq!(server.hits(), 1);

    let second = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    assert!(second.from_cache, "第二次必须走缓存");
    assert_eq!(server.hits(), 1, "第二次不该再发请求");
    assert_eq!(second.binary, first.binary);
}

#[test]
fn force_refetches_even_when_the_disk_copy_matches() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-force");
    let manifest = server.tar_manifest();

    let _ = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    let again = install_for(&manifest, home.path(), TAR_TRIPLE, true).unwrap();

    assert!(!again.from_cache);
    assert_eq!(server.hits(), 2);
    assert_eq!(sha256_hex(&read(&again.binary)), TAR_BINARY_SHA);
}

#[test]
fn two_versions_land_in_two_directories() {
    // 版本号进目录名 —— 升级引擎时旧的那一份不会被半覆盖。
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-versioned");
    let older = server.tar_manifest();
    let newer = server.manifest(
        "9.9.9",
        TAR_TRIPLE,
        "tiny.tar.xz",
        "tar.xz",
        TAR_XZ_SHA,
        TAR_BINARY_SHA,
        &["LICENSE", "NOTICE"],
    );

    let a = install_for(&older, home.path(), TAR_TRIPLE, false).unwrap();
    let b = install_for(&newer, home.path(), TAR_TRIPLE, false).unwrap();

    assert_ne!(a.dir, b.dir);
    assert!(a.binary.is_file() && b.binary.is_file(), "两份都该还在");
    assert_eq!(a.dir, home.path().join("typst-1.2.3"));
    assert_eq!(b.dir, home.path().join("typst-9.9.9"));
}

// ── 两次校验是两件事 ──────────────────────────────────────────────────

#[test]
fn a_wrong_archive_hash_is_reported_as_integrity() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-archive-hash");
    let bad = server.manifest(
        "1.2.3",
        TAR_TRIPLE,
        "tiny.tar.xz",
        "tar.xz",
        &"0".repeat(64),
        TAR_BINARY_SHA,
        &["LICENSE", "NOTICE"],
    );

    let err = install_for(&bad, home.path(), TAR_TRIPLE, false).unwrap_err();
    assert!(matches!(err, Error::ArchiveHashMismatch { .. }), "{err:?}");
    assert_eq!(err.reason(), Reason::Integrity);
    assert!(!err.reason().is_retryable(), "重试一万次也是同一个结果");

    // 什么都没落盘：哈希不符时**一个字节都不该写出去**。
    assert!(!home.path().join("typst-1.2.3").exists());
}

#[test]
fn a_wrong_binary_hash_is_reported_as_integrity_not_as_a_download_problem() {
    // ★ 这一格是"两次校验是两件事"的证据。
    //
    // 归档哈希**是对的**（下载没问题），但清单说解出来的东西该是另一个哈希
    // ⇒ 必须报 BinaryHashMismatch。如果实现里把两次比较合并成一次
    // （或者只比归档），这一格会退化成"装成功了"，而症状是"排版出来的东西不对"。
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-binary-hash");
    let bad = server.manifest(
        "1.2.3",
        TAR_TRIPLE,
        "tiny.tar.xz",
        "tar.xz",
        TAR_XZ_SHA,
        &"0".repeat(64),
        &["LICENSE", "NOTICE"],
    );

    let err = install_for(&bad, home.path(), TAR_TRIPLE, false).unwrap_err();
    assert!(matches!(err, Error::BinaryHashMismatch { .. }), "{err:?}");
    assert_eq!(err.reason(), Reason::Integrity);
    assert!(!home.path().join("typst-1.2.3").exists());
}

// ── 磁盘上那一份坏了怎么办 ────────────────────────────────────────────

#[test]
fn a_corrupted_engine_on_disk_is_reinstalled() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-corrupt");
    let manifest = server.tar_manifest();

    let engine = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    std::fs::write(&engine.binary, b"garbage").unwrap();

    let again = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    assert!(!again.from_cache, "磁盘上那一份坏了，必须重取");
    assert_eq!(server.hits(), 2);
    assert_eq!(sha256_hex(&read(&again.binary)), TAR_BINARY_SHA);
}

#[test]
fn a_missing_attribution_file_triggers_a_reinstall() {
    // 少一个 NOTICE 不该被当成"装好了" —— 那正是"解包时把它扔了"这类
    // 静默缺失的出口。
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-missing-attribution");
    let manifest = server.tar_manifest();

    let engine = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    std::fs::remove_file(&engine.attribution[1]).unwrap();

    let again = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    assert!(!again.from_cache);
    assert_eq!(server.hits(), 2);
    assert_eq!(sha256_hex(&read(&again.attribution[1])), NOTICE_SHA);
}

/// 预置夹具：可执行文件的内容与它的 sha256。
///
/// 哈希由 `printf 'preseeded typst binary\n' | shasum -a 256` 量出 ——
/// **不是**被测代码算的。这一格要的正是"磁盘上那份的哈希与清单相符"，
/// 用被测代码去算就等于自己给自己发合格证。
const PRESEED_BINARY: &[u8] = b"preseeded typst binary\n";
const PRESEED_BINARY_SHA: &str = "19573b020d9aafd18e33133e5357c0c2515fc793ce8d12bb2ff6594eee4c579f";

#[test]
fn a_hand_made_engine_that_matches_the_manifest_is_accepted() {
    // 反向的那一格：磁盘上有一份**内容正确**的引擎（哈希相符），即使它不是
    // 我们装的，也该被认下来 —— 否则"快路径"就是一段永远走不到的代码。
    //
    // ⚠️ 这一格刻意**不碰归档**：清单里的 `sha256`（归档哈希）是个假值，
    // 服务也故意起在 404 上。走得通就证明"一次请求都没发"这件事，
    // 而不是"服务恰好回得对"。
    let server = Server::serving(b"should never be requested", 404);
    let home = TempDir::new("md-typst-preseed");
    let manifest = server.manifest(
        "1.2.3",
        TAR_TRIPLE,
        "tiny.tar.xz",
        "tar.xz",
        TAR_XZ_SHA,
        PRESEED_BINARY_SHA,
        &["LICENSE", "NOTICE"],
    );

    let dir = home.path().join("typst-1.2.3");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(md_typst::binary_file_name(TAR_TRIPLE)),
        PRESEED_BINARY,
    )
    .unwrap();
    std::fs::write(dir.join("LICENSE"), b"whatever\n").unwrap();
    std::fs::write(dir.join("NOTICE"), b"whatever\n").unwrap();

    let engine = install_for(&manifest, home.path(), TAR_TRIPLE, false).unwrap();
    assert!(engine.from_cache);
    assert_eq!(read(&engine.binary), PRESEED_BINARY, "预置那一份不该被动过");
    assert_eq!(server.hits(), 0, "哈希相符时一次请求都不该发");
}

#[test]
fn a_body_bigger_than_ureqs_default_limit_comes_back_whole() {
    // ⚠️ 这一格守的是一个**实测过的坑**：`ureq` 的 `Body::read_to_vec()` 默认
    // 只读 **10MB**，而真实归档里最大的一份是 21.4MB（Windows x86_64 的 zip）。
    // 用默认值的话，取件会**稳定失败**，报的还是一句看不懂的 "body exceeds limit"。
    //
    // 夹具归档只有 708 字节，够不到那个上限 —— 于是这一格自己造一个大响应体。
    // 它是**唯一**能让"有人把显式上限删掉 / 改回默认"变红的东西。
    //
    // 12MB 是"刚好越过 10MB 那个默认值"的最小整数兆，刻意不按真实归档的
    // 21.4MB 来：这条判据要区分的是"有没有显式设上限"，不是"上限够不够大"
    // （后者只有真取一次才知道，而那是 `typst-fetch` 的事）。
    const BIG: usize = 12 * 1024 * 1024;
    let server = Server::serving(vec![0x5a_u8; BIG], 200);
    let home = TempDir::new("md-typst-big-body");

    let err = install_for(&server.tar_manifest(), home.path(), TAR_TRIPLE, false).unwrap_err();

    // 12MB 的 `Z` 当然不是合法归档 —— 但关键在**报的是哪一种错**：
    // 哈希不符 ⇒ 字节整个读回来了（上限没问题）；
    // 若报 `Download`（body exceeds limit）⇒ 响应体在半路被截断。
    assert!(
        matches!(err, Error::ArchiveHashMismatch { .. }),
        "响应体没被整份读回来：{err:?}"
    );
    assert_eq!(err.reason(), Reason::Integrity);
    assert_eq!(server.hits(), 1);
}

// ── 失败分类 ──────────────────────────────────────────────────────────

#[test]
fn an_http_error_is_reported_as_a_network_problem() {
    let server = Server::serving(b"not found", 404);
    let home = TempDir::new("md-typst-404");

    let err = install_for(&server.tar_manifest(), home.path(), TAR_TRIPLE, false).unwrap_err();
    assert_eq!(err.reason(), Reason::Network, "{err}");
    assert!(err.reason().is_retryable());
    assert!(
        err.to_string().contains("404"),
        "状态码要出现在报错里：{err}"
    );
}

#[test]
fn an_unknown_triple_is_a_manifest_problem() {
    let server = Server::serving(TAR_XZ, 200);
    let home = TempDir::new("md-typst-unknown-triple");

    let err = install_for(
        &server.tar_manifest(),
        home.path(),
        "mips-unknown-none",
        false,
    )
    .unwrap_err();
    assert!(matches!(err, Error::UnknownTarget { .. }), "{err:?}");
    assert_eq!(err.reason(), Reason::Manifest);
    assert!(!err.reason().is_retryable());
    assert_eq!(server.hits(), 0, "认不出平台时不该发请求");
}

#[test]
fn a_truncated_download_is_reported_as_integrity() {
    // 服务端把归档截一半（模拟断流）。它必须报成"字节不符"，
    // 而不是"解包失败" —— 后者会把用户引到错误的方向上去。
    let server = Server::serving(&TAR_XZ[..TAR_XZ.len() / 2], 200);
    let home = TempDir::new("md-typst-truncated");

    let err = install_for(&server.tar_manifest(), home.path(), TAR_TRIPLE, false).unwrap_err();
    assert!(matches!(err, Error::ArchiveHashMismatch { .. }), "{err:?}");
}

// ── 替身：不联网也能验分类 ────────────────────────────────────────────

/// 一个永远失败的取件源。
struct AlwaysFails;

impl Fetcher for AlwaysFails {
    fn fetch(&self, url: &str) -> Result<Vec<u8>, Error> {
        Err(Error::Download {
            url: url.to_owned(),
            detail: "替身：故意失败".to_owned(),
        })
    }
}

#[test]
fn a_failing_fetcher_reports_the_url_it_tried() {
    let home = TempDir::new("md-typst-failing-fetcher");
    let server = Server::serving(TAR_XZ, 200);
    let manifest = server.tar_manifest();

    let err = ensure_with(
        &manifest,
        home.path(),
        &AlwaysFails,
        &EnsureOptions {
            triple: Some(TAR_TRIPLE.to_owned()),
            force: false,
        },
    )
    .unwrap_err();

    assert_eq!(err.reason(), Reason::Network);
    // 报错里必须带上**试过的那个地址** —— 日志里只剩这一行时，它是唯一能
    // 判断"是清单拼错了还是网络不通"的东西。
    match &err {
        Error::Download { url, .. } => {
            assert!(url.ends_with("v1.2.3/tiny.tar.xz"), "{url}");
            assert!(url.starts_with("http://127.0.0.1:"), "{url}");
        }
        other => panic!("该报 Download，报的是 {other:?}"),
    }
    assert_eq!(server.hits(), 0, "替身根本没走网络");
}

#[test]
fn nothing_is_written_when_the_fetch_fails() {
    let home = TempDir::new("md-typst-no-partial");
    let server = Server::serving(TAR_XZ, 200);
    let manifest = server.tar_manifest();

    let _ = ensure_with(
        &manifest,
        home.path(),
        &AlwaysFails,
        &EnsureOptions {
            triple: Some(TAR_TRIPLE.to_owned()),
            force: false,
        },
    );

    assert!(
        !home.path().join("typst-1.2.3").exists(),
        "取件失败不该留下一个半成品目录"
    );
}

#[test]
fn the_default_options_use_the_host_platform() {
    // `triple: None` 必须走本机三元组，**不能**是某个写死的值。
    // 夹具清单里只有一个平台，于是"本机在不在里面"决定了两条合法出路：
    // 在（本机就是 macOS arm64 时）→ 真的装成功且 triple 是它；
    // 不在 → UnknownTarget，而且**一次请求都不该发**。
    let home = TempDir::new("md-typst-host");
    let server = Server::serving(TAR_XZ, 200);
    let manifest = server.tar_manifest();

    let result = install(&manifest, home.path(), false);
    match md_typst::host_triple() {
        Ok(triple) if manifest.targets.contains_key(triple) => {
            assert_eq!(result.unwrap().triple, triple);
        }
        _ => {
            assert!(
                matches!(result, Err(Error::UnknownTarget { .. })),
                "{result:?}"
            );
            assert_eq!(server.hits(), 0);
        }
    }
}

#[test]
fn cancelling_before_fetch_does_not_start_a_request() {
    let server = Server::serving(Vec::new(), 200);
    let cancel = std::sync::atomic::AtomicBool::new(true);
    let result = HttpFetcher::with_cancellation(&cancel)
        .fetch(&format!("http://127.0.0.1:{}/archive", server.port));
    assert!(matches!(result, Err(Error::Cancelled)));
    assert_eq!(server.hits(), 0);
}

#[test]
fn offline_archive_must_match_embedded_manifest_before_install() {
    struct Unreachable;
    impl Fetcher for Unreachable {
        fn fetch(&self, _: &str) -> Result<Vec<u8>, Error> {
            panic!("local archive must not trigger a request");
        }
    }
    let home = TempDir::new("offline-engine");
    let manifest = Manifest::embedded().unwrap();
    let archive = &manifest.targets[TAR_TRIPLE].asset;
    let directory = home.path().join("offline");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join(archive), TAR_XZ).unwrap();
    let transport = md_typst::OfflineFirst {
        home: home.path(),
        fallback: &Unreachable,
    };
    let url = manifest.download_url(&manifest.targets[TAR_TRIPLE]);
    assert_eq!(transport.fetch(&url).unwrap(), TAR_XZ);
    let options = EnsureOptions {
        triple: Some(TAR_TRIPLE.into()),
        ..EnsureOptions::default()
    };
    assert_eq!(
        md_typst::ensure(home.path(), &transport, &options)
            .unwrap_err()
            .reason(),
        Reason::Integrity
    );
}
