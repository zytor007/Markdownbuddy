//! 语料库驱动的**字节级 round-trip 门禁**。
//!
//! 实施方案 §6.2 把这条列为 CI 红线：对语料库里的每个文件执行
//! 「读 → 不改动 → 写」，输出必须与输入**逐字节相同**。
//!
//! # 为什么要有这一层，单元测试不是已经覆盖了吗
//!
//! `src/` 里的单元测试守的是"某个具体行为"。这一层守的是**整片语料的一致性**：
//!
//! * 单元测试里每种编码的字节是当场造出来的，而这里的字节是**真实文件**，
//!   经过一次落盘、被 git 管过（见根目录 `.gitattributes` 里那条 `-text`）
//! * 清单里记着每个文件**应该被探测成什么**，所以它同时校验"探测"与"往返"。
//!   只测往返还可能掩盖一个更糟的 bug：往返正确，但把 GBK 认成了别的编码
//! * 语料是**表驱动**的，加一个真实世界的怪文件只需要往生成器里加一行
//!
//! # 一条铁律：绝不写回语料文件本身
//!
//! 每个用例都先把字节**复制到临时目录**再打开、保存。直接对语料调用
//! `save()` 会让测试具有破坏性 —— 一次失败的运行就会把仓库里的语料改掉，
//! 而此后所有运行都会"通过"，因为输入已经被污染了。这类测试比没有测试更糟。

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    // `Case` 是清单 JSON 的**逐字段镜像**。把一组 bool 折叠成枚举会让它偏离
    // 原本的形状，反而更难与 `corpus.json` 对照 —— 与 `document.rs` 里
    // `SaveOptions` 的处理同理：这里的四个 bool 各自独立，不是状态机。
    clippy::struct_excessive_bools,
    // 主用例对每份语料要断言 8 项探测结果、再走 4 步读写。长是它的职责本身；
    // 拆成几个函数会把"一个用例的完整性"打散成必须一起读才看得懂的几个片段。
    clippy::too_many_lines
)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use md_fs::Document;
use serde::Deserialize;

/// 语料目录。
const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/roundtrip/corpus");

/// 语料清单。
const MANIFEST: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../tests/roundtrip/corpus.json"
);

/// 大文件用例的规模下限。实施方案 §6.2 要求语料覆盖 ≥ 10MB。
const LARGE_FILE_BYTES: usize = 10 * 1024 * 1024;

/// 一个语料用例的期望值。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    /// 文件名。
    name: String,
    /// 文件字节数。用来发现"文件被谁改过"。
    bytes: usize,
    /// 期望的编码名。`None` 表示"传统编码，名字是猜出来的，不作精确断言"。
    encoding: Option<String>,
    /// 是否应当被判为传统编码（靠统计猜测）。
    legacy: bool,
    /// 是否带 BOM。
    has_bom: bool,
    /// 主流行尾符：`LF` / `CRLF` / `CR`。
    eol: String,
    /// 是否为混合行尾。
    mixed: bool,
    /// 是否可字节级无损还原。
    lossless: bool,
    /// 是否允许自动保存。
    auto_save_allowed: bool,
}

#[derive(Debug, Deserialize)]
struct Manifest {
    cases: Vec<Case>,
}

fn manifest() -> Manifest {
    let raw = fs::read_to_string(MANIFEST)
        .unwrap_or_else(|error| panic!("读不到语料清单 {MANIFEST}：{error}"));
    serde_json::from_str(&raw).unwrap_or_else(|error| panic!("语料清单不是合法 JSON：{error}"))
}

/// 测试专用的临时目录，析构时递归删除。
///
/// 这里是 `src/testutil.rs` 的一份**有意重复**：那个模块由 `test-util` feature
/// 控制，而集成测试要打开它就得给 `[[test]]` 挂 `required-features` —— 于是
/// `cargo test -p md-fs` 在默认情况下会**静默跳过**这条红线。
/// 一条最重要的门禁绝不能有"默认不跑"这个状态，所以宁可多写二十行。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);

        let mut path = std::env::temp_dir();
        path.push(format!(
            "mb-roundtrip-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));

        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// 把语料文件复制进临时目录，返回临时路径与原始字节。
fn stage(case: &Case, dir: &TempDir) -> (PathBuf, Vec<u8>) {
    let source = Path::new(CORPUS).join(&case.name);
    let bytes = fs::read(&source)
        .unwrap_or_else(|error| panic!("读不到语料 {}：{error}", source.display()));

    let target = dir.join(&case.name);
    fs::write(&target, &bytes).unwrap();

    (target, bytes)
}

/// 核心门禁：读 → 不改动 → 写，必须逐字节相同。
///
/// 同时校验探测结果 —— 清单里写着每个文件**应该**被认成什么编码、什么行尾。
#[test]
fn every_corpus_file_round_trips_byte_for_byte() {
    let manifest = manifest();
    let dir = TempDir::new("corpus");

    assert!(!manifest.cases.is_empty(), "语料清单是空的");

    for case in &manifest.cases {
        let (path, original) = stage(case, &dir);

        // 1. 文件本身的字节数要和清单一致。
        //    这条看着像废话，其实是**整条防线里最有用的一条**：git 的行尾转换、
        //    编辑器自动加尾换行、手工"顺手格式化"，任何一处改动都会在这里露出来。
        assert_eq!(
            original.len(),
            case.bytes,
            "{}：磁盘上的字节数与清单不符（清单 {}，实际 {}）。\
             语料被什么东西改过了 —— 检查 .gitattributes 里那条 `-text`。",
            case.name,
            case.bytes,
            original.len()
        );

        // 2. 打开，逐项核对探测结果。
        let mut document =
            Document::open(&path).unwrap_or_else(|error| panic!("{} 打不开：{error}", case.name));

        if let Some(expected) = &case.encoding {
            assert_eq!(
                document.encoding().label(),
                expected,
                "{}：编码探测结果不符",
                case.name
            );
        }

        assert_eq!(
            document.encoding().is_legacy(),
            case.legacy,
            "{}：legacy 判定不符（探测成 {}）",
            case.name,
            document.encoding().label()
        );
        assert_eq!(
            document.encoding().bom().is_present(),
            case.has_bom,
            "{}：BOM 判定不符",
            case.name
        );
        assert_eq!(
            document.dominant_line_ending().label(),
            case.eol,
            "{}：主流行尾不符",
            case.name
        );
        assert_eq!(
            document.has_mixed_line_endings(),
            case.mixed,
            "{}：混合行尾判定不符",
            case.name
        );
        assert_eq!(
            document.is_lossless(),
            case.lossless,
            "{}：无损还原能力判定不符",
            case.name
        );
        assert_eq!(
            document.auto_save_allowed(),
            case.auto_save_allowed,
            "{}：是否允许自动保存不符",
            case.name
        );

        // 3. 不碰磁盘地预览一遍要写出去的字节。
        //
        //    `to_bytes()` 用的是和 `save()` **完全一致**的默认（最严格）选项。
        //    所以对"不允许保存"的文件，它不是返回字节，而是报同样的错 ——
        //    这正是它"在保存前先确认这条路走得通"这个用途该有的行为：
        //    路都走不通，就没有可预览的字节。
        //
        //    （附带发现：`to_bytes()` 不接受选项，而 `save_with` 接受。所以
        //    "用户明确选了传统编码后想先看 diff" 这条路目前走不通。M3 做 diff
        //    视图时要么给它加选项，要么另开一个显式接口。）
        if case.auto_save_allowed {
            assert_eq!(
                document.to_bytes().unwrap(),
                original,
                "{}：to_bytes() 与磁盘字节不一致",
                case.name
            );
        } else {
            let preview = document.to_bytes().unwrap_err();
            let blocked = document.save_blocked_reason().unwrap();
            assert_eq!(
                preview.code(),
                blocked.code(),
                "{}：to_bytes() 拒绝的理由应当与 save_blocked_reason() 一致",
                case.name
            );
        }

        // 4. 真的写一次。
        if case.auto_save_allowed {
            document.save().unwrap();
            assert_eq!(
                fs::read(&path).unwrap(),
                original,
                "{}：保存后字节变了 —— 这是红线级别的失败",
                case.name
            );
        } else {
            // 传统编码 / 有损内容：必须**拒绝**写入，且文件一个字节都不能动。
            assert!(
                document.save().is_err(),
                "{}：不该允许保存的文件却保存成功了",
                case.name
            );
            assert_eq!(
                fs::read(&path).unwrap(),
                original,
                "{}：被拒绝的保存不该改动文件",
                case.name
            );

            // 逃生通道：显式另存为 UTF-8 应当成功，且不动原文件。
            let converted = dir.join(&format!("{}.utf8.md", case.name));
            document.save_as_utf8(Some(&converted)).unwrap();
            assert_eq!(
                fs::read(&path).unwrap(),
                original,
                "{}：转为 UTF-8 不该触碰原文件",
                case.name
            );
            assert_eq!(
                Document::open(&converted).unwrap().encoding().label(),
                "UTF-8",
                "{}：转出来的文件应当是干净的 UTF-8",
                case.name
            );
        }

        // 5. 把规范化文本原样塞回去再存一次，字节也不能变。
        //    这一条专门抓"保存路径上顺手做了点归一化"这类 bug ——
        //    例如偷偷补一个尾换行、或把行尾统一成主流的那一种。
        if case.auto_save_allowed {
            let text = document.text().to_owned();
            document.set_text(&text);
            document.save().unwrap();
            assert_eq!(
                fs::read(&path).unwrap(),
                original,
                "{}：把同一份文本重新写入竟然改变了字节",
                case.name
            );
        }
    }
}

/// 清单与目录必须一一对应。
///
/// 单独拎出来测，是因为"漏覆盖"是最难发现的失败模式：清单少一条，测试照样全绿，
/// 只是少考了一个场景。这条断言让漏覆盖变成一次明确的失败。
#[test]
fn the_manifest_covers_every_file_on_disk() {
    let manifest = manifest();

    let mut on_disk: Vec<String> = fs::read_dir(CORPUS)
        .unwrap_or_else(|error| panic!("读不到语料目录 {CORPUS}：{error}"))
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| !name.starts_with('.'))
        .collect();
    on_disk.sort();

    let mut listed: Vec<String> = manifest
        .cases
        .iter()
        .map(|case| case.name.clone())
        .collect();
    listed.sort();

    assert_eq!(
        listed, on_disk,
        "语料清单与目录内容不一致。清单由 tools/gen-roundtrip-corpus.py 生成，\
         请重新运行它，而不是手工改清单。"
    );
}

/// 只改一行时，只有那一行允许变。
///
/// 实施方案 §6.2 第 3 条：编辑之后 diff 范围必须只包含预期变更，
/// 不得出现空白重整、列表符号归一化、表格管道符重排。
#[test]
fn editing_one_line_leaves_every_other_byte_alone() {
    let dir = TempDir::new("edit");
    let original = fs::read(Path::new(CORPUS).join("crlf-utf8.md")).unwrap();

    let path = dir.join("edit.md");
    fs::write(&path, &original).unwrap();

    let mut document = Document::open(&path).unwrap();

    // 挑一行有代表性的：它在正文中间，前后都是 CRLF。
    let marker = "这份文件的每一个字节都必须在保存后原样还在。";
    let replacement = "这一行被改过了。";

    assert!(
        document.text().contains(marker),
        "语料里找不到预期的那一行，测试的前提不成立"
    );

    document.set_text(&document.text().replace(marker, replacement));
    document.save().unwrap();

    // 期望的字节 = 在**原始字节**上做同一处替换。行尾一个都不该动。
    let expected = String::from_utf8(original.clone())
        .unwrap()
        .replace(marker, replacement)
        .into_bytes();

    assert_eq!(
        fs::read(&path).unwrap(),
        expected,
        "改动一行却动了别的字节 —— 出现了不该有的重整"
    );
}

/// 大文件也要能逐字节往返（§6.2 要求语料覆盖 ≥ 10MB）。
///
/// 10MB 的文件不可能提交进仓库，所以这里**当场生成**。CRLF + 多字节中文，
/// 让行尾映射表和多字节编码两条路都被压到。
#[test]
fn a_large_crlf_document_round_trips() {
    let dir = TempDir::new("large");
    let path = dir.join("large.md");

    // 每行约 100 字节（中文 3 字节 × 30 字 + CRLF），凑到 10MB 以上。
    let line = format!("{}\r\n", "中文内容用于撑大文件并检验行尾映射".repeat(4));
    let repeats = LARGE_FILE_BYTES / line.len() + 1;

    let mut bytes = Vec::with_capacity(line.len() * repeats);
    for _ in 0..repeats {
        bytes.extend_from_slice(line.as_bytes());
    }

    assert!(
        bytes.len() >= LARGE_FILE_BYTES,
        "生成的语料不够大：{} 字节",
        bytes.len()
    );

    fs::write(&path, &bytes).unwrap();

    let mut document = Document::open(&path).unwrap();
    assert_eq!(document.dominant_line_ending().label(), "CRLF");
    assert!(!document.has_mixed_line_endings());

    document.save().unwrap();

    assert_eq!(fs::read(&path).unwrap(), bytes, "10MB 文件保存后字节变了");
}
