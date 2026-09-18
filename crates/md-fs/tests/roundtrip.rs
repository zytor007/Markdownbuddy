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

/// 表格用例的语料：一份**刻意排得不齐**的 GFM 表格（T9c 第七批）。
///
/// 正文里那张表是**排齐**的 —— "保存时重新对齐表格"这种写法作用在它上面
/// 会产出**同样的字节**，于是逐字节门禁照样全绿。这一份里每一处都是非规范写法，
/// 任何重整都会改变字节。生成器见 `tools/gen-roundtrip-corpus.py::body_table_ragged`。
const TABLE_CORPUS: &str = "gfm-table-lf.md";

/// 表格语料里**只出现一次**的替换标记（生成器测试焊住了这一点：
/// `str::replace` 替换全部，出现两次会让"只动那一段"的跨度断言失去意义）。
const TABLE_MARKER: &str = "长备注占位";

/// 替换成什么。比标记短，所以"文件长度"也能当一条判据。
const TABLE_REPLACEMENT: &str = "备注";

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

/// 改表格里**一格**，只有那一段字节允许变 —— T9c 那条往返判据的**真保存通路**版本。
///
/// 上面那条用的是散文语料，它守不住表格：表格的失败模式是**被顺手排齐**
/// （补空格、对齐管道符、把 `\|` 再转义一次），而排齐**不改语义**，
/// 所以它既不会被渲染测试发现，也不违反"往返"这条更宽的口径。
///
/// 判据分三层，一层比一层紧：
///
/// 1. 保存后的字节 == 在**原始字节**上做同一处替换（任何别的改动都会让它不等）
/// 2. **差异跨度**正好夹住被替换的那一段（防"别处也改了、恰好抵消"）
/// 3. 表格的几处非规范写法**一处不少**（指名道姓地说出"没被重整"）
#[test]
fn editing_one_table_cell_leaves_the_ragged_layout_alone() {
    let dir = TempDir::new("table-edit");
    let original = fs::read(Path::new(CORPUS).join(TABLE_CORPUS)).unwrap();

    let path = dir.join(TABLE_CORPUS);
    fs::write(&path, &original).unwrap();

    let mut document = Document::open(&path).unwrap();

    // 闸门：UTF-8 且可无损还原 ⇒ 允许自动保存。这条不成立的话，下面那次 `save()`
    // 走的是"要用户确认"那条路，而本用例考的不是那条路。
    assert!(
        document.auto_save_allowed(),
        "语料应当允许自动保存，否则这个用例的前提不成立"
    );
    assert!(!document.is_dirty(), "刚打开就脏了 —— 保存闸门会被误触发");

    let text = document.text();
    assert_eq!(
        text.matches(TABLE_MARKER).count(),
        1,
        "语料里找不到唯一的替换标记，测试的前提不成立"
    );

    document.set_text(&text.replace(TABLE_MARKER, TABLE_REPLACEMENT));
    assert!(document.is_dirty(), "改了字却不脏 ⇒ 保存根本不会被触发");
    document.save().unwrap();
    assert!(
        !document.is_dirty(),
        "保存之后还是脏的 ⇒ 下一次保存会重复写"
    );

    let saved = fs::read(&path).unwrap();
    let expected = String::from_utf8(original.clone())
        .unwrap()
        .replace(TABLE_MARKER, TABLE_REPLACEMENT)
        .into_bytes();

    // 1) 逐字节相同 —— 任何"顺手重整"都会在这里露出来。
    assert_eq!(saved, expected, "改一格却动了别的字节 —— 表格被重整过");

    // 2) 差异跨度：第一处不同的字节必须正好是被改的那一格的开头。
    let marker_at = original
        .windows(TABLE_MARKER.len())
        .position(|window| window == TABLE_MARKER.as_bytes())
        .expect("原始字节里找不到标记");
    let first_diff = saved
        .iter()
        .zip(&original)
        .position(|(now, before)| now != before)
        .expect("保存后一个字节都没变 —— 编辑没有落到磁盘上");
    assert_eq!(
        first_diff, marker_at,
        "第一处差异不在被改的那一格上（偏移 {first_diff}，标记在 {marker_at}）"
    );
    assert_eq!(
        saved.len(),
        original.len() + TABLE_REPLACEMENT.len() - TABLE_MARKER.len(),
        "文件长度变了 —— 说明别处也动了字节"
    );

    // 3) 非规范写法一处不少。这几段是**照抄语料**的（改语料要同时改这里）——
    //    它们不是"另一份判据"，而是让失败信息直接说出"哪一处被重整了"。
    let saved_text = String::from_utf8(saved).unwrap();
    for fragment in [
        "| 名称 |数量|  说明  |",
        "|:--|:-:|  ---  |",
        "| 乙 |7|第二项|",
        "含 \\| 转义的竖线",
        "| 丁 ||",
        "| 1 | 2 | 3 |",
    ] {
        assert!(
            saved_text.contains(fragment),
            "保存之后「{fragment}」不见了 —— 表格被重整过"
        );
    }
    assert_eq!(
        saved_text.matches("\\|").count(),
        1,
        "转义竖线的个数变了（我们不替用户转义，也不替他解转义）"
    );
    assert!(
        !saved_text.contains("\\\\|"),
        "竖线被二次转义了 —— 保存路径不该碰源码里的转义序列"
    );
}

/// **反**：没有编辑的保存，一个字节都不改 —— 哪怕这份文件是**刻意排得不齐**的表格。
///
/// 排序 / 筛选是**视图状态**（红线 3：文件里永远是一张普通 GFM 表格），它们不经过
/// `set_text` ⇒ 文档不变脏 ⇒ 保存闸门不该让任何字节落盘。这条与上面那条**正反并排**：
/// 一条说"编辑**必须**改字节、且**只**动那一段"，一条说"没编辑就**一个字节都不许动**"。
///
/// 挑表格语料是因为它最容易暴露"保存路径自己在重整内容"：任何补空格 / 对齐管道符
/// 都会让字节变，而在这份语料上**变一点点就看得见**。
#[test]
fn a_view_only_save_leaves_the_ragged_table_byte_identical() {
    let dir = TempDir::new("table-view-only");
    let original = fs::read(Path::new(CORPUS).join(TABLE_CORPUS)).unwrap();

    let path = dir.join(TABLE_CORPUS);
    fs::write(&path, &original).unwrap();

    let mut document = Document::open(&path).unwrap();

    // 视图操作（排序 / 筛选 / 列显隐）不调 `set_text`，所以这三条都该成立。
    assert!(!document.is_dirty(), "只打开不该让文档变脏");
    assert!(document.auto_save_allowed(), "这份语料应当允许自动保存");

    document.save().unwrap();

    assert_eq!(
        fs::read(&path).unwrap(),
        original,
        "没改字却动了字节 —— 保存路径本身在重整内容"
    );

    // 对照：`is_dirty` 真的会变。少了这一段，"恒为 false 的实现"也能让上面全绿。
    let text = document.text().to_owned();
    document.set_text(&text.replace(TABLE_MARKER, TABLE_REPLACEMENT));
    assert!(
        document.is_dirty(),
        "改了字却不脏 —— 那 `is_dirty` 就是个恒假的摆设"
    );
    // 再改回去 ⇒ 又不脏了。`is_dirty` 是**派生**量（`text != original`），
    // 不是维护出来的布尔量 —— 后者会在这里留下一个"脏"的残留。
    document.set_text(&text);
    assert!(
        !document.is_dirty(),
        "改回原样还是脏的 —— `is_dirty` 是维护出来的布尔量，不是派生量"
    );
}

/// 闸门的**第三条腿**：语料覆盖不到的那一半 —— **有损内容**。
///
/// 上面那两条（以及主门禁）守的是"不许被改"。这一条守的是另一件事：
/// **保存的三条出口必须给出同一个答案**。
///
/// * `save_blocked_reason()` —— 界面拿它决定提示文案（不去解析错误字符串）
/// * `to_bytes()` —— "先预览一下要写什么"，路走不通就不该有可预览的字节
/// * `save()` —— 真写
///
/// 三者若有一个宽松，用户看到的就是"预览里好好的，按下去却报错"。
///
/// # 为什么不能靠语料
///
/// 18 份语料里 `lossless` 全是 `true`。一份带非法字节序列的文件当不了语料：
/// 它的字节在 git 里、在任何编辑器里都很容易被"顺手修好"，而它一旦被修好，
/// 这条用例考的东西就**静默消失**了。所以这里当场造字节。
///
/// # 这条是突变验证逼出来的
///
/// 让 `to_bytes()` 放宽 `allow_lossy`（`save()` 不放宽）之后，本批其余
/// **24 条断言全部照绿** —— 指纹也没动（探针走的是 `save()`）。差别只在
/// "预览与真写不一致"这一点上，而那正是用户看得见的那一面。
#[test]
fn every_save_exit_refuses_a_lossy_document_with_the_same_reason() {
    let dir = TempDir::new("lossy-gate");
    let path = dir.join("broken.md");

    // UTF-8 BOM 打头 ⇒ 编码没有猜测余地，正文里那三个 `0xFF` 只能变成 U+FFFD。
    let mut original = vec![0xEF, 0xBB, 0xBF];
    original.extend_from_slice(b"# Title\n\xFF\xFF\xFF tail\n");
    fs::write(&path, &original).unwrap();

    let mut document = Document::open(&path).unwrap();

    assert_eq!(document.encoding().label(), "UTF-8 (BOM)");
    assert!(!document.is_lossless(), "非法字节序列被当成了无损");
    assert!(!document.auto_save_allowed(), "有损内容不该允许自动保存");

    let blocked = document
        .save_blocked_reason()
        .expect("闸门应当拒绝一个有损文档");

    // 三条出口逐一对齐。`to_bytes()` 那一条是本批补的 —— 它以前没有任何断言。
    assert_eq!(
        document.to_bytes().unwrap_err().code(),
        blocked.code(),
        "预览放行了一个不许保存的文档 —— 用户会看到「预览好好的、按下去报错」"
    );
    assert_eq!(
        document.save().unwrap_err().code(),
        blocked.code(),
        "真保存给出的理由与闸门不一致"
    );

    assert_eq!(
        fs::read(&path).unwrap(),
        original,
        "被拒绝的保存不该改动文件"
    );

    // 逃生通道仍然通 —— "拦下"不等于"什么都干不了"。
    let converted = dir.join("converted.md");
    document.save_as_utf8(Some(&converted)).unwrap();
    assert_eq!(
        fs::read(&path).unwrap(),
        original,
        "转 UTF-8 不该触碰原文件"
    );
    assert!(
        Document::open(&converted).unwrap().is_lossless(),
        "转出来的文件应当是干净的 UTF-8（替换字符已成既成事实，但不再是「有损」）"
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
