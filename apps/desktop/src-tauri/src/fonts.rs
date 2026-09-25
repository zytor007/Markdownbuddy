//! Linux 中文字体缺失检测（T12e · e1）。
//!
//! # 这一层要回答什么
//!
//! 「**这台机器上有没有可用的中文字体**」—— 只有这一个问题。系统缺中文字体时，
//! WebView 会把中文画成一排豆腐块（tofu），而用户的解释是"这软件中文乱码"。
//!
//! # 三档，不是两档
//!
//! ```text
//! Available —— 有（fc-list 报出了中文字体，或目录里扫到已知中文字体文件）
//! Missing   —— 没有（fc-list 跑通、`lang=zh` 查询为空）
//! Unknown   —— 说不清（fc-list 没装或报错，而目录扫描证不了"没有"）
//! ```
//!
//! ⚠️ **`Unknown` 既不是"有"也不是"没有"**。这是本模块最重要的一条纪律：
//! `fc-list` 不存在时**不许**返回 `Available`（那会把"没测"说成"通过"），
//! 也**不许**返回 `Missing`（那会对着一个装了字体的用户喊"你缺字体"）。
//!
//! # 为什么 fc-list 是唯一权威证据
//!
//! `fc-list :lang=zh` 问的是 fontconfig 本人 —— 它知道字体在哪、覆盖哪些语言。
//! 相比之下，扫字体目录只能证「**有**」：
//!
//! * 扫到已知中文字体文件名 ⇒ 确实有（正例可靠）
//! * 没扫到 ⇒ **不能**说没有：字体可能叫别的名字、可能装在配置声明的别处、
//!   fontconfig 还可能通过 `FONTCONFIG_FILE` 完全改道
//!
//! 所以目录扫描的结果只用于把 `Unknown` 抬成 `Available`，永远不产生 `Missing`。
//!
//! # 纯函数与 IO 的分界
//!
//! | 函数 | 碰盘/进程吗 | 判据在哪 |
//! |---|---|---|
//! | [`resolve_font_paths`] | 不 | 本文件的单测（环境变量优先级、XDG 规范） |
//! | [`config_dirs`] | 不 | 本文件的单测（配置片段 → 目录） |
//! | [`looks_like_cjk_font`] | 不 | 本文件的单测（正例 + 反例各一组） |
//! | [`judge`] | 不 | 本文件的单测（三档 + 反例） |
//! | [`probe_with`] / [`detect`] | 碰 | 临时目录 + 注入的假 `fc-list` |
//!
//! 分界的理由是那条老规矩：**判据先纯数据、后接线**。真机 `fc-list` 的输出
//! 在这台开发机上拿不到 Linux 的形状，所以"缺字体"这件事的判据只能打在
//! [`judge`] 上；真机那一半挂在 `docs/04` §2.3。
//!
//! # 环境变量优先级（对照 fontconfig 2.17.1 实测）
//!
//! 字体目录来自 `fonts.conf` 里的 `<dir>`。本机装的 2.17.1 配置里那两条是：
//!
//! ```xml
//! <dir prefix="xdg">fonts</dir>
//! <dir>~/.fonts</dir>
//! ```
//!
//! `prefix="xdg"` 的语义是"XDG_DATA_HOME，没设就用 `~/.local/share`" —— 注意这是
//! **二选一**，不是两者都扫（见 [`resolve_font_paths`]）。配置文件的候选则是
//! **叠加**的：`50-user.conf` 里 `<include ignore_missing="yes" prefix="xdg">
//! fontconfig/fonts.conf</include>` 表明 `$XDG_CONFIG_HOME/fontconfig/fonts.conf`
//! 是**额外**读一份，不替换 `/etc/fonts/fonts.conf`。
//!
//! ⚠️ fontconfig 真正的"换配置文件"环境变量叫 **`FONTCONFIG_FILE`**（不是
//! `FONT_CONFIG`；本仓 T12e 交接提示词里写的是后者，实测 `libfontconfig` 里只有
//! `FONTCONFIG_FILE` / `FONTCONFIG_PATH` / `FONTCONFIG_SYSROOT` / `FONTCONFIG_USE_MMAP`）。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// 扫描字体目录时的递归深度上限。
///
/// 必须递归：Debian 的中文字体在 `/usr/share/fonts/truetype/noto/` 这样的子目录里。
/// 但也不该无界 —— 一个软链接成环的目录会把探测卡死，而探测发生在应用启动路径上。
const MAX_FONT_DIR_DEPTH: usize = 4;

/// 系统级字体目录（fontconfig 默认配置里 Linux 上那两条）。
const SYSTEM_FONT_DIRS: [&str; 2] = ["/usr/local/share/fonts", "/usr/share/fonts"];

// ── 判定结论 ────────────────────────────────────────────────────────────

/// 三档判定结论。
///
/// 线上取值就是 `serde` 出来的小驼峰串（`available` / `missing` / `unknown`）；
/// TS 侧 `ipc/types.ts` 的 `FontVerdict` 必须逐字对上，那条判据在
/// `apps/desktop/src/shell/environment.test.ts`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FontVerdict {
    /// 有可用中文字体。
    Available,
    /// 确定没有可用中文字体。
    Missing,
    /// 说不清（`fc-list` 没装或报错，目录扫描也帮不上忙）。
    Unknown,
}

/// 「说不清」的原因码。用户界面据此说清"哪一步没做成"。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FontUnknown {
    /// 这台机器上没有 `fc-list`（fontconfig 没装）。
    FcListMissing,
    /// `fc-list` 在，但跑失败了（非零退出 / 起不来）。
    FcListFailed,
    /// 这台机器的平台根本不做这项检测（本模块只对 Linux 有话说）。
    NotApplicable,
}

/// 一条可复制的安装命令。
///
/// `manager` 是发行版/包管理器的名字（专有名词，不做 i18n），`command` 是
/// **只读**文本 —— 应用永远不代跑它，更不提权（T12e 开工前与用户确认过的档位）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remedy {
    /// 包管理器，例如 `apt` / `dnf`。
    pub manager: &'static str,
    /// 完整命令行，例如 `sudo apt install fonts-noto-cjk`。
    pub command: &'static str,
}

/// 探测结论的线上形状。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontReport {
    /// 三档结论。
    pub verdict: FontVerdict,
    /// 只在 `Unknown` 时有值。
    pub reason: Option<FontUnknown>,
    /// 真的被读到了的字体目录数（`Unknown` 时用来说清"扫了几个目录也没用"）。
    pub dirs_scanned: usize,
    /// `fc-list` 报出来的匹配条数（只在它跑通时有意义，否则是 0）。
    pub matches: usize,
    /// 只在 `Missing` 时非空。
    pub remedies: Vec<Remedy>,
}

impl FontReport {
    /// 判定直接给出的那一半（不带安装命令）。
    ///
    /// 拆出来是为了让 [`judge`] 的用例只看"三档对不对"，不必每条都穿过
    /// 一张静态命令表。
    fn bare(
        verdict: FontVerdict,
        reason: Option<FontUnknown>,
        dirs_scanned: usize,
        matches: usize,
    ) -> Self {
        Self {
            verdict,
            reason,
            dirs_scanned,
            matches,
            remedies: Vec::new(),
        }
    }
}

/// 缺中文字体时可以照抄的安装命令。
///
/// 纯静态表：没有 IO、没有平台分支，所以它在任何机器上的输出都一样。
/// 覆盖主流家族的官方中文字体包名 —— **不**检测本机是哪个发行版：一个装着
/// Debian 的用户看到五行命令，比一个猜错了只给一行的界面有用。
#[must_use]
pub fn install_remedies() -> Vec<Remedy> {
    vec![
        Remedy {
            manager: "Debian / Ubuntu",
            command: "sudo apt install fonts-noto-cjk",
        },
        Remedy {
            manager: "Fedora / RHEL",
            command: "sudo dnf install google-noto-sans-cjk-fonts",
        },
        Remedy {
            manager: "Arch",
            command: "sudo pacman -S noto-fonts-cjk",
        },
        Remedy {
            manager: "openSUSE",
            command: "sudo zypper install noto-sans-cjk-fonts",
        },
        Remedy {
            manager: "Alpine",
            command: "sudo apk add font-noto-cjk",
        },
    ]
}

// ── 环境变量快照与路径解析（纯函数） ────────────────────────────────────

/// 探测要用到的环境变量快照。
///
/// 做成一个**值**而不是到处 `std::env::var`，是为了让路径解析成为纯函数：
/// 一条"`XDG_DATA_HOME` 是相对路径"的用例不该靠改自己进程的环境来造 ——
/// `cargo test` 默认多线程，那么改会污染同进程里别的用例。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FontEnv {
    /// `$HOME`。
    pub home: Option<String>,
    /// `$XDG_DATA_HOME`。
    pub xdg_data_home: Option<String>,
    /// `$XDG_CONFIG_HOME`。
    pub xdg_config_home: Option<String>,
    /// `$FONTCONFIG_FILE`。
    pub fontconfig_file: Option<String>,
}

impl FontEnv {
    /// 从当前进程读一份快照。空字符串按"没设"处理。
    #[must_use]
    pub fn from_process() -> Self {
        Self {
            home: non_empty(std::env::var("HOME").ok()),
            xdg_data_home: non_empty(std::env::var("XDG_DATA_HOME").ok()),
            xdg_config_home: non_empty(std::env::var("XDG_CONFIG_HOME").ok()),
            fontconfig_file: non_empty(std::env::var("FONTCONFIG_FILE").ok()),
        }
    }
}

/// 解析出来的字体目录与配置文件候选。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontPaths {
    /// 按 fontconfig 的优先级排好的字体目录（已去重，用户目录在前）。
    pub dirs: Vec<PathBuf>,
    /// 配置文件候选，**叠加**读取（存在的都要读，不是只读第一份）。
    pub config_candidates: Vec<PathBuf>,
}

/// 按 fontconfig 的规则算出该扫哪些字体目录、该读哪些配置文件。
///
/// # 字体目录（顺序即优先级）
///
/// 1. `$XDG_DATA_HOME/fonts` —— 仅当该变量是**绝对路径**；相对值按 XDG 规范忽略
/// 2. `$HOME/.local/share/fonts` —— 仅当 ① 没有生效（两者是二选一）
/// 3. `$HOME/.fonts` —— 已废弃但 fontconfig 仍在扫
/// 4. `/usr/local/share/fonts`
/// 5. `/usr/share/fonts`
///
/// `$HOME` 本身也要求绝对：相对的 `HOME` 只会拼出一串没有意义的目录。
///
/// # 配置文件候选（顺序即读取顺序，全部叠加）
///
/// 1. `$FONTCONFIG_FILE`（用户显式指定的那份）
/// 2. `$XDG_CONFIG_HOME/fontconfig/fonts.conf`（要求绝对）
/// 3. `$HOME/.config/fontconfig/fonts.conf`
/// 4. `/etc/fonts/fonts.conf`
#[must_use]
pub fn resolve_font_paths(env: &FontEnv) -> FontPaths {
    let home = env.home.as_deref().filter(|value| is_absolute(value));
    let xdg_data = env
        .xdg_data_home
        .as_deref()
        .filter(|value| is_absolute(value));
    let xdg_config = env
        .xdg_config_home
        .as_deref()
        .filter(|value| is_absolute(value));

    let mut dirs: Vec<PathBuf> = Vec::new();

    if let Some(data) = xdg_data {
        push_unique(&mut dirs, Path::new(data).join("fonts"));
    }
    if let Some(home) = home {
        if xdg_data.is_none() {
            push_unique(&mut dirs, Path::new(home).join(".local/share/fonts"));
        }
        push_unique(&mut dirs, Path::new(home).join(".fonts"));
    }
    for dir in SYSTEM_FONT_DIRS {
        push_unique(&mut dirs, PathBuf::from(dir));
    }

    let mut config_candidates: Vec<PathBuf> = Vec::new();
    if let Some(file) = non_empty(env.fontconfig_file.clone()) {
        push_unique(&mut config_candidates, PathBuf::from(file));
    }
    if let Some(config_home) = xdg_config {
        push_unique(
            &mut config_candidates,
            Path::new(config_home).join("fontconfig/fonts.conf"),
        );
    }
    if let Some(home) = home {
        push_unique(
            &mut config_candidates,
            Path::new(home).join(".config/fontconfig/fonts.conf"),
        );
    }
    push_unique(
        &mut config_candidates,
        PathBuf::from("/etc/fonts/fonts.conf"),
    );

    FontPaths {
        dirs,
        config_candidates,
    }
}

/// 从一份 fontconfig 配置片段里抽出它声明的字体目录。
///
/// 只认 fontconfig 实际在用的两种写法：
///
/// ```xml
/// <dir>/opt/fonts</dir>
/// <dir prefix="xdg">fonts</dir>
/// ```
///
/// `prefix="xdg"` 按 XDG 规范解析成 `$XDG_DATA_HOME/<内容>`，没设（或是相对路径）
/// 就用 `$HOME/.local/share/<内容>`；两者都没有时这一条**整条丢掉** ——
/// 拼一个 `fonts` 这样的相对路径出来只会让上层去扫当前工作目录。
///
/// ⚠️ 这是**刻意**的一个极简扫描器，不是 XML 解析器。已知边界都写在下面，
/// 每一条都有对应用例（见本文件 `mod tests`）：
///
/// * XML 注释先整段删掉，所以注释里的 `<dir>` 不会被当成声明
/// * 属性顺序、单双引号、自闭合的空元素都能认
/// * `<dir>` 里带子元素（`<dir><foo/></dir>`）时按"没有闭合标签"丢弃
/// * 不处理 `prefix="cwd"` / `prefix="relative"`，也不处理 `<include>` —— 那要
///   真去实现 fontconfig 的配置合并，是第二份实现，本批不做
#[must_use]
pub fn config_dirs(config_text: &str, env: &FontEnv) -> Vec<PathBuf> {
    let stripped = strip_xml_comments(config_text);
    let home = env.home.as_deref().filter(|value| is_absolute(value));
    let xdg_data = env
        .xdg_data_home
        .as_deref()
        .filter(|value| is_absolute(value));

    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut rest = stripped.as_str();

    while let Some(open) = rest.find("<dir") {
        let Some(after_open) = rest.get(open..) else {
            break;
        };
        let Some(close_angle) = after_open.find('>') else {
            break;
        };
        let Some(attributes) = after_open.get(..close_angle) else {
            break;
        };
        let Some(body) = after_open.get(close_angle + 1..) else {
            break;
        };

        // 属性里出现 `>` 之外的标签（`<directory>` 之类）不算 `<dir>`。
        let is_dir_tag = attributes
            .get(4..)
            .is_some_and(|tail| tail.is_empty() || tail.starts_with(char::is_whitespace));

        // 只跳到**这个** `<dir` 之后。畸形或嵌套的写法要在这里让开，
        // 好让后面那个合法的 `<dir>` 还有机会被读到 —— 一处坏写法
        // 不该让整份配置作废。
        let skip_this = || after_open.get(4..);

        let Some(end) = body.find("</dir>") else {
            let Some(next) = skip_this() else { break };
            rest = next;
            continue;
        };

        let Some(value) = body.get(..end) else { break };

        // 内容里还有 `<` ⇒ 这个 `<dir` 没有自己的闭合标签（`<dir>a<dir>b</dir>`）。
        // 把它当成一条声明会读出一个含标签的假目录。
        if !is_dir_tag || value.contains('<') {
            let Some(next) = skip_this() else { break };
            rest = next;
            continue;
        }

        if let Some(dir) = resolve_config_dir(attributes, value.trim(), home, xdg_data) {
            push_unique(&mut dirs, dir);
        }

        let Some(next) = body.get(end + "</dir>".len()..) else {
            break;
        };
        rest = next;
    }

    dirs
}

/// 把一条 `<dir>` 的内容按 `prefix` 解析成绝对路径；解析不出来就返回 `None`。
fn resolve_config_dir(
    attributes: &str,
    value: &str,
    home: Option<&str>,
    xdg_data: Option<&str>,
) -> Option<PathBuf> {
    if value.is_empty() {
        return None;
    }
    // 内容里还有标签 ⇒ 不是我们认得的写法。
    if value.contains('<') {
        return None;
    }

    if let Some(prefix) = attribute(attributes, "prefix") {
        return match prefix.as_str() {
            "xdg" => xdg_data
                .map(|data| Path::new(data).join(value))
                .or_else(|| home.map(|home| Path::new(home).join(".local/share").join(value))),
            _ => None,
        };
    }

    if let Some(rest) = value.strip_prefix("~/") {
        return home.map(|home| Path::new(home).join(rest));
    }
    if value == "~" {
        return home.map(PathBuf::from);
    }

    let path = Path::new(value);
    if path.is_absolute() {
        Some(path.to_path_buf())
    } else {
        // 相对内容没有 prefix 时 fontconfig 会相对**配置文件**解析。
        // 我们没把配置文件路径带进来，宁可不猜。
        None
    }
}

/// 取 `name="value"` 属性（单双引号都认）。
fn attribute(attributes: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let mut rest = attributes;
    loop {
        let position = rest.find(&needle)?;
        let after = rest.get(position + needle.len()..)?;
        let mut chars = after.chars();
        let quote = chars.next()?;
        if quote != '"' && quote != '\'' {
            rest = rest.get(position + needle.len()..)?;
            continue;
        }
        let body = after.get(1..)?;
        let end = body.find(quote)?;
        return body.get(..end).map(ToString::to_string);
    }
}

/// 删掉 XML 注释（`<!-- ... -->`）；未闭合的注释吃到结尾。
fn strip_xml_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;

    while let Some(open) = rest.find("<!--") {
        if let Some(head) = rest.get(..open) {
            out.push_str(head);
        }
        let Some(after) = rest.get(open..) else { break };
        match after.find("-->") {
            Some(end) => match after.get(end + 3..) {
                Some(tail) => rest = tail,
                None => return out,
            },
            None => return out,
        }
    }

    out.push_str(rest);
    out
}

// ── 文件名启发式（纯函数） ──────────────────────────────────────────────

/// 已知中文字体在**文件名**里会出现的片段（全部小写、且去掉了分隔符）。
///
/// ⚠️ 这是启发式，只能证「有」。漏了某个名字的后果是"少认出一个字体"，
/// 不是"误报缺字体" —— 因为 [`judge`] 只在 `fc-list` 跑通时才敢说 `Missing`。
const CJK_FILE_MARKERS: [&str; 20] = [
    "notosanscjk",
    "notoserifcjk",
    "notosanssc",
    "notosanstc",
    "notosanshk",
    "notoserifsc",
    "sourcehansans",
    "sourcehanserif",
    "wenquanyimicrohei",
    "wenquanyizenhei",
    "wqyzenhei",
    "wqymicrohei",
    "droidsansfallback",
    "arplumingcn",
    "arplukaicn",
    "arplumingtw",
    "arplukai",
    "fontsarasa",
    "lxgwwenkai",
    "simsun",
];

/// 单个文件名像不像一个中文字体。
///
/// 归一化：小写 + 去掉 `-` / `_` / 空格（`Noto Sans CJK SC.otf` 与
/// `NotoSansCJK-Regular.ttc` 都要能命中）。
#[must_use]
pub fn looks_like_cjk_font(file_name: &str) -> bool {
    let normalized: String = file_name
        .to_lowercase()
        .chars()
        .filter(|ch| !matches!(ch, '-' | '_' | ' ' | '.'))
        .collect();

    CJK_FILE_MARKERS
        .iter()
        .any(|marker| normalized.contains(marker))
}

// ── 证据与判定（纯函数） ────────────────────────────────────────────────

/// `fc-list` 的探测结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FcListOutcome {
    /// 跑通了。装的是它报出的匹配行（`fc-list :lang=zh` 一行一个字体面）。
    Listed(Vec<String>),
    /// 跑起来了但失败（非零退出、起不来）。
    Failed,
    /// 这台机器上没有这个可执行文件。
    NotInstalled,
}

/// 一个字体目录的扫描结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirScan {
    /// 目录路径。
    pub path: PathBuf,
    /// 扫描结果。
    pub outcome: DirOutcome,
}

/// 目录扫描的三种结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DirOutcome {
    /// 读到了，装的是目录树里的文件名（已递归到 [`MAX_FONT_DIR_DEPTH`]）。
    Entries(Vec<String>),
    /// 目录在，但读不动（权限）。
    Unreadable,
    /// 目录根本不在。
    Missing,
}

/// 一次探测收集到的全部证据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontEvidence {
    /// `fc-list` 那一半。
    pub fc_list: FcListOutcome,
    /// 字体目录那一半。
    pub dirs: Vec<DirScan>,
}

/// 由证据判出三档结论。**纯函数**，本批最要紧的判据就打在这里。
///
/// # 规则
///
/// | `fc-list` | 目录里有没有已知中文字体 | 结论 |
/// |---|---|---|
/// | 跑通，非空 | 不影响 | `Available` |
/// | 跑通，空 | 不影响 | `Missing` + 安装命令 |
/// | 没装/失败 | 有 | `Available`（弱证据，但方向安全） |
/// | 没装/失败 | 没有 | `Unknown` + 原因码 |
#[must_use]
pub fn judge(evidence: &FontEvidence) -> FontReport {
    let dirs_scanned = evidence
        .dirs
        .iter()
        .filter(|scan| matches!(scan.outcome, DirOutcome::Entries(_)))
        .count();

    match &evidence.fc_list {
        FcListOutcome::Listed(matches) => {
            if matches.is_empty() {
                FontReport {
                    verdict: FontVerdict::Missing,
                    reason: None,
                    dirs_scanned,
                    matches: 0,
                    remedies: install_remedies(),
                }
            } else {
                FontReport::bare(FontVerdict::Available, None, dirs_scanned, matches.len())
            }
        }
        FcListOutcome::NotInstalled => fallback(evidence, FontUnknown::FcListMissing, dirs_scanned),
        FcListOutcome::Failed => fallback(evidence, FontUnknown::FcListFailed, dirs_scanned),
    }
}

/// `fc-list` 帮不上忙时的退路：只能把 `Unknown` 抬成 `Available`。
fn fallback(evidence: &FontEvidence, reason: FontUnknown, dirs_scanned: usize) -> FontReport {
    let found = evidence.dirs.iter().any(|scan| match &scan.outcome {
        DirOutcome::Entries(names) => names.iter().any(|name| looks_like_cjk_font(name)),
        DirOutcome::Unreadable | DirOutcome::Missing => false,
    });

    if found {
        FontReport::bare(FontVerdict::Available, None, dirs_scanned, 0)
    } else {
        FontReport::bare(FontVerdict::Unknown, Some(reason), dirs_scanned, 0)
    }
}

// ── IO 那一半 ───────────────────────────────────────────────────────────

/// 收集证据：读配置、扫目录、跑 `fc-list`。
///
/// `run_fc_list` 由调用方注入，理由与 `watch.rs` 的 `WatchState::new` 同款 ——
/// 把"进程起没起来"这一半换成一条可造假的输入，用例才能在裸 `cargo test` 里
/// 钉住整条判定链路，而不必依赖机器上装没装 fontconfig。
pub fn probe_with<F>(env: &FontEnv, run_fc_list: F) -> FontEvidence
where
    F: FnOnce() -> FcListOutcome,
{
    let paths = resolve_font_paths(env);
    let mut dirs = paths.dirs.clone();

    // 配置里声明的目录**追加**在默认目录之后：默认那几条是 fontconfig 一定会扫的，
    // 配置里的是额外的。两份都扫，顺序只影响"先扫到谁"，不影响判定。
    for candidate in &paths.config_candidates {
        if let Ok(text) = std::fs::read_to_string(candidate) {
            dirs.extend(config_dirs(&text, env));
        }
    }

    let mut seen: Vec<PathBuf> = Vec::new();
    let scans: Vec<DirScan> = dirs
        .into_iter()
        .filter(|dir| {
            let fresh = !seen.contains(dir);
            if fresh {
                seen.push(dir.clone());
            }
            fresh
        })
        .map(|path| DirScan {
            outcome: scan_dir(&path),
            path,
        })
        .collect();

    FontEvidence {
        fc_list: run_fc_list(),
        dirs: scans,
    }
}

/// 真机探测：注入真的 `fc-list`。
#[must_use]
pub fn probe(env: &FontEnv) -> FontEvidence {
    probe_with(env, run_fc_list)
}

/// 跑一次 `fc-list :lang=zh`，把结果整理成证据。
///
/// `:lang=zh` 这个查询是本体：它问的是"哪些字体覆盖中文"。查询为空且退出码 0
/// ⇒ 这台机器上没有覆盖中文的字体 —— 这是 `Missing` 唯一合法的来源。
#[must_use]
pub fn run_fc_list() -> FcListOutcome {
    match Command::new("fc-list").arg(":lang=zh").output() {
        Err(error) => match error.kind() {
            std::io::ErrorKind::NotFound => FcListOutcome::NotInstalled,
            _ => FcListOutcome::Failed,
        },
        Ok(output) => {
            if !output.status.success() {
                return FcListOutcome::Failed;
            }
            let text = String::from_utf8_lossy(&output.stdout);
            FcListOutcome::Listed(
                text.lines()
                    .map(str::trim)
                    .filter(|line| !line.is_empty())
                    .map(ToString::to_string)
                    .collect(),
            )
        }
    }
}

/// 扫一个目录树，收集文件名。深度上限见 [`MAX_FONT_DIR_DEPTH`]。
///
/// 顶层读不动才算 [`DirOutcome::Unreadable`]；**子目录**读不动只意味着少看了
/// 几层 —— 而扫描的结果只用来把 `Unknown` 抬成 `Available`，少看几层不会
/// 造成误报，把一个可读的目录整份标成"读不动"却会让诊断信息说假话。
///
/// ⚠️ 递归时**不跟随**子目录里的软链接（顶层[`Path::is_dir`]会跟）：
/// 一个软链接成环的字体目录会把探测卡死在应用启动路径上，而漏看一个软链
/// 目录的代价只是"少一条正例证据"。
fn scan_dir(path: &Path) -> DirOutcome {
    if !path.is_dir() {
        return if path.exists() {
            DirOutcome::Unreadable
        } else {
            DirOutcome::Missing
        };
    }

    let Ok(top) = std::fs::read_dir(path) else {
        return DirOutcome::Unreadable;
    };

    let mut names: Vec<String> = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = Vec::new();

    for entry in top.flatten() {
        names.push(entry.file_name().to_string_lossy().into_owned());
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            stack.push((entry.path(), 1));
        }
    }

    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };

        for entry in entries.flatten() {
            names.push(entry.file_name().to_string_lossy().into_owned());

            if depth + 1 < MAX_FONT_DIR_DEPTH && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                stack.push((entry.path(), depth + 1));
            }
        }
    }

    DirOutcome::Entries(names)
}

/// 探测面向的平台。
///
/// 做成一个**值**而不是直接读 `cfg!`，是为了让"非 Linux 上怎么答"这件事
/// 也在裸 `cargo test` 里能跑 —— 一台 macOS 开发机测不到
/// `#[cfg(target_os = "linux")]` 那一支，写出来只是一句注释。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    /// Linux：本模块的正常对象。
    Linux,
    /// 其它平台：Windows 自带中文字体、macOS 也自带，不做这项检测。
    Other,
}

/// 当前平台。
#[must_use]
pub fn current_platform() -> Platform {
    if cfg!(target_os = "linux") {
        Platform::Linux
    } else {
        Platform::Other
    }
}

/// 在**指定**平台上判定。
///
/// 非 Linux 一律答「说不清 · 不适用」，而且**连看都不看证据** ——
/// 那些 `fc-list` / 字体目录全是 Linux 的形状，拿它们去猜别的平台
/// 只会得到一条没有意义的结论。
#[must_use]
pub fn judge_on(platform: Platform, evidence: &FontEvidence) -> FontReport {
    if platform != Platform::Linux {
        return FontReport::bare(FontVerdict::Unknown, Some(FontUnknown::NotApplicable), 0, 0);
    }
    judge(evidence)
}

/// 一次到位的真机探测：读环境、收集证据、按当前平台判定。
#[must_use]
pub fn detect(env: &FontEnv) -> FontReport {
    judge_on(current_platform(), &probe(env))
}

// ── 小工具 ──────────────────────────────────────────────────────────────

/// 空串按"没设"处理（环境变量被 `export X=` 设成空是常见写法）。
fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.is_empty())
}

/// 环境变量里的路径必须绝对才有意义。
fn is_absolute(value: &str) -> bool {
    Path::new(value).is_absolute()
}

/// 去重追加，保持第一次出现的顺序。
fn push_unique(target: &mut Vec<PathBuf>, value: PathBuf) {
    if !target.contains(&value) {
        target.push(value);
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;
    use md_fs::testutil::TempDir;

    fn env(
        home: Option<&str>,
        data: Option<&str>,
        config: Option<&str>,
        file: Option<&str>,
    ) -> FontEnv {
        FontEnv {
            home: home.map(ToString::to_string),
            xdg_data_home: data.map(ToString::to_string),
            xdg_config_home: config.map(ToString::to_string),
            fontconfig_file: file.map(ToString::to_string),
        }
    }

    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    fn evidence(fc_list: FcListOutcome, dirs: Vec<DirScan>) -> FontEvidence {
        FontEvidence { fc_list, dirs }
    }

    fn listed(dir: &str, entries: &[&str]) -> DirScan {
        DirScan {
            path: PathBuf::from(dir),
            outcome: DirOutcome::Entries(names(entries)),
        }
    }

    // ── resolve_font_paths：环境变量优先级 ──────────────────────────────

    #[test]
    fn resolve_puts_the_xdg_data_dir_first_and_drops_the_home_default() {
        let paths = resolve_font_paths(&env(Some("/home/u"), Some("/opt/data"), None, None));

        // `<dir prefix="xdg">fonts</dir>` 是**二选一**：XDG_DATA_HOME 设了就轮不到
        // `~/.local/share/fonts`。两者都扫会让"用户明确指定过的目录"这件事
        // 在扫描结果里看不出来。
        assert_eq!(
            paths.dirs,
            vec![
                PathBuf::from("/opt/data/fonts"),
                PathBuf::from("/home/u/.fonts"),
                PathBuf::from("/usr/local/share/fonts"),
                PathBuf::from("/usr/share/fonts"),
            ]
        );
    }

    #[test]
    fn resolve_falls_back_to_home_local_share_when_xdg_data_home_is_unset() {
        let paths = resolve_font_paths(&env(Some("/home/u"), None, None, None));

        assert_eq!(
            paths.dirs.first(),
            Some(&PathBuf::from("/home/u/.local/share/fonts"))
        );
    }

    #[test]
    fn resolve_ignores_a_relative_xdg_data_home() {
        // XDG 规范：相对路径**必须**被忽略，而不是相对当前工作目录解析。
        // 忽略之后要退回 `~/.local/share/fonts` —— 不是"少一个目录"，
        // 而是"按没设处理"，这两件事在本用例里用同一个断言钉住。
        let paths = resolve_font_paths(&env(Some("/home/u"), Some("relative/data"), None, None));

        assert!(
            paths
                .dirs
                .contains(&PathBuf::from("/home/u/.local/share/fonts"))
        );
        assert!(!paths.dirs.iter().any(|dir| dir.starts_with("relative")));
    }

    #[test]
    fn resolve_ignores_a_relative_home_entirely() {
        // 相对的 HOME 只会拼出一串没意义的目录。宁可少扫，也不扫当前工作目录。
        let paths = resolve_font_paths(&env(Some("relative/home"), None, None, None));

        assert_eq!(
            paths.dirs,
            vec![
                PathBuf::from("/usr/local/share/fonts"),
                PathBuf::from("/usr/share/fonts")
            ]
        );
    }

    #[test]
    fn resolve_with_nothing_set_still_scans_the_system_dirs() {
        let paths = resolve_font_paths(&FontEnv::default());

        assert_eq!(
            paths.dirs,
            vec![
                PathBuf::from("/usr/local/share/fonts"),
                PathBuf::from("/usr/share/fonts")
            ]
        );
        assert_eq!(
            paths.config_candidates,
            vec![PathBuf::from("/etc/fonts/fonts.conf")]
        );
    }

    #[test]
    fn resolve_treats_an_empty_variable_as_unset() {
        let paths = resolve_font_paths(&env(Some("/home/u"), Some(""), Some(""), Some("")));

        assert_eq!(
            paths.dirs.first(),
            Some(&PathBuf::from("/home/u/.local/share/fonts"))
        );
        assert_eq!(
            paths.config_candidates.last(),
            Some(&PathBuf::from("/etc/fonts/fonts.conf"))
        );
        // 空的 FONTCONFIG_FILE 不该变成一条 "" 候选。
        assert!(
            !paths
                .config_candidates
                .iter()
                .any(|path| path.as_os_str().is_empty())
        );
    }

    #[test]
    fn resolve_keeps_every_config_candidate_because_they_are_additive() {
        let paths = resolve_font_paths(&env(
            Some("/home/u"),
            None,
            Some("/opt/cfg"),
            Some("/custom/fonts.conf"),
        ));

        // fontconfig 的 `50-user.conf` 用 `<include ignore_missing="yes" prefix="xdg">`
        // 把用户配置**追加**进来，不替换 `/etc/fonts/fonts.conf` ⇒ 四份都在名单上。
        assert_eq!(
            paths.config_candidates,
            vec![
                PathBuf::from("/custom/fonts.conf"),
                PathBuf::from("/opt/cfg/fontconfig/fonts.conf"),
                PathBuf::from("/home/u/.config/fontconfig/fonts.conf"),
                PathBuf::from("/etc/fonts/fonts.conf"),
            ]
        );
    }

    #[test]
    fn resolve_dedups_a_home_that_points_at_the_system_dir() {
        // HOME=/usr/share 时 `~/.fonts` 与系统目录不冲突，但 `/usr/share/fonts`
        // 会从两条路各来一次 —— 去重之后只该扫一遍（扫两遍是白花的时间）。
        let paths = resolve_font_paths(&env(Some("/usr/share"), None, None, None));

        let count = paths
            .dirs
            .iter()
            .filter(|dir| dir.as_path() == Path::new("/usr/share/fonts"))
            .count();
        assert_eq!(count, 1);
    }

    // ── config_dirs：配置片段 → 目录 ────────────────────────────────────

    #[test]
    fn config_dirs_reads_plain_and_tilde_entries() {
        let text = "<fontconfig><dir>/opt/fonts</dir><dir>~/myfonts</dir></fontconfig>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/opt/fonts"),
                PathBuf::from("/home/u/myfonts")
            ]
        );
    }

    #[test]
    fn config_dirs_resolves_the_xdg_prefix_against_data_home() {
        // 本机 fontconfig 2.17.1 的 `fonts.conf` 里就是这么写的。
        let text = "<dir prefix=\"xdg\">fonts</dir>";
        let dirs = config_dirs(text, &env(Some("/home/u"), Some("/opt/data"), None, None));

        assert_eq!(dirs, vec![PathBuf::from("/opt/data/fonts")]);
    }

    #[test]
    fn config_dirs_resolves_the_xdg_prefix_against_home_when_data_home_is_missing() {
        let text = "<dir prefix=\"xdg\">fonts</dir>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(dirs, vec![PathBuf::from("/home/u/.local/share/fonts")]);
    }

    #[test]
    fn config_dirs_drops_an_xdg_entry_when_neither_home_nor_data_home_exists() {
        // 拼不出绝对路径时**整条丢掉**：留下相对路径会让上层去扫当前工作目录。
        let dirs = config_dirs("<dir prefix=\"xdg\">fonts</dir>", &FontEnv::default());

        assert!(dirs.is_empty());
    }

    #[test]
    fn config_dirs_ignores_entries_inside_xml_comments() {
        let text = "<fontconfig><!-- <dir>/nope</dir> --><dir>/real</dir></fontconfig>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(dirs, vec![PathBuf::from("/real")]);
    }

    #[test]
    fn config_dirs_ignores_a_relative_entry_without_a_prefix() {
        // 相对内容 fontconfig 会相对**配置文件**解析，我们没把那份路径带进来
        // ⇒ 不猜。猜错的代价是扫一个不存在的目录，看起来"什么都好"。
        let dirs = config_dirs(
            "<dir>relative/fonts</dir>",
            &env(Some("/home/u"), None, None, None),
        );

        assert!(dirs.is_empty());
    }

    #[test]
    fn config_dirs_ignores_an_unknown_prefix() {
        let dirs = config_dirs(
            "<dir prefix=\"cwd\">fonts</dir>",
            &env(Some("/home/u"), None, None, None),
        );

        assert!(dirs.is_empty());
    }

    #[test]
    fn config_dirs_tolerates_single_quotes_and_missing_close_tag() {
        // 没有闭合标签的那一条跳过，后面的仍然要读出来 —— 一处坏写法
        // 不该让整份配置作废。
        let text = "<dir prefix='xdg'>fonts<dir>/after</dir>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(dirs, vec![PathBuf::from("/after")]);
    }

    #[test]
    fn config_dirs_does_not_mistake_directory_for_dir() {
        // `<directory>` 不是 `<dir>`。少了这条守卫，`<directory>/x</directory>`
        // 会被读成一个叫 `ory>/x</dir` 的目录。
        let dirs = config_dirs(
            "<directory>/x</directory>",
            &env(Some("/home/u"), None, None, None),
        );

        assert!(dirs.is_empty());
    }

    #[test]
    fn config_dirs_dedups_repeated_entries() {
        let text = "<dir>/a</dir><dir>/a</dir>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(dirs, vec![PathBuf::from("/a")]);
    }

    #[test]
    fn config_dirs_trims_whitespace_and_skips_empty() {
        let text = "<dir>  /spaced  </dir><dir>   </dir>";
        let dirs = config_dirs(text, &env(Some("/home/u"), None, None, None));

        assert_eq!(dirs, vec![PathBuf::from("/spaced")]);
    }

    #[test]
    fn config_dirs_skips_an_entry_that_nests_another_tag() {
        let dirs = config_dirs(
            "<dir><foo/>/x</dir>",
            &env(Some("/home/u"), None, None, None),
        );

        assert!(dirs.is_empty());
    }

    // ── looks_like_cjk_font：正例与反例 ─────────────────────────────────

    #[test]
    fn looks_like_cjk_font_accepts_the_common_families() {
        // 正例覆盖三种真实命名风格：无空格驼峰、带空格、带发行版前缀。
        for name in [
            "NotoSansCJK-Regular.ttc",
            "Noto Sans CJK SC.otf",
            "SourceHanSansSC-Regular.otf",
            "wqy-zenhei.ttc",
            "WenQuanYi Micro Hei.ttf",
            "DroidSansFallbackFull.ttf",
            "AR PL UMing CN.ttf",
            "simsun.ttc",
            "NotoSerifCJK-Bold.ttc",
        ] {
            assert!(looks_like_cjk_font(name), "{name} 应当被认成中文字体");
        }
    }

    #[test]
    fn looks_like_cjk_font_rejects_unrelated_fonts() {
        // 反例是这条启发式的另一半：只测正例的话，一个 `return true` 的实现
        // 也能全绿 —— 而那正好会把每一台机器都判成"有中文字体"。
        for name in [
            "DejaVuSans.ttf",
            "Inter-Regular.otf",
            "JetBrainsMono-Bold.ttf",
            "Roboto-Italic.ttf",
            "FiraCode-Regular.ttf",
            "cascadia-code.ttf",
        ] {
            assert!(!looks_like_cjk_font(name), "{name} 不该被认成中文字体");
        }
    }

    #[test]
    fn looks_like_cjk_font_normalizes_case_and_separators() {
        assert!(looks_like_cjk_font("NOTO_SANS_CJK_BOLD.OTF"));
        assert!(looks_like_cjk_font("noto.sans.cjk.bold.otf"));
    }

    // ── judge：三档 + 反例 ──────────────────────────────────────────────

    #[test]
    fn judge_reports_available_when_fc_list_returns_matches() {
        let report = judge(&evidence(
            FcListOutcome::Listed(names(&["Noto Sans CJK SC", "WenQuanYi Zen Hei"])),
            vec![],
        ));

        assert_eq!(report.verdict, FontVerdict::Available);
        assert_eq!(report.reason, None);
        assert_eq!(report.matches, 2);
        assert!(report.remedies.is_empty(), "有字体时不该给安装命令");
    }

    #[test]
    fn judge_reports_missing_when_fc_list_ran_and_found_nothing() {
        // 这是本项目里**唯一**能得出 `Missing` 的输入：fontconfig 本人在跑、
        // 退出码 0、`:lang=zh` 查询为空。反例判据的核心一条。
        let report = judge(&evidence(FcListOutcome::Listed(vec![]), vec![]));

        assert_eq!(report.verdict, FontVerdict::Missing);
        assert_eq!(report.reason, None);
        assert_eq!(report.matches, 0);
        assert!(!report.remedies.is_empty(), "缺字体必须给出安装命令");
        assert_eq!(report.remedies.len(), install_remedies().len());
    }

    #[test]
    fn judge_reports_available_from_a_directory_scan_when_fc_list_is_absent() {
        let report = judge(&evidence(
            FcListOutcome::NotInstalled,
            vec![listed(
                "/usr/share/fonts",
                &["DejaVuSans.ttf", "NotoSansCJK-Regular.ttc"],
            )],
        ));

        assert_eq!(report.verdict, FontVerdict::Available);
        assert_eq!(report.reason, None);
        assert_eq!(report.matches, 0, "fc-list 没跑成，匹配数只能是 0");
    }

    #[test]
    fn judge_reports_unknown_instead_of_missing_when_fc_list_is_absent() {
        // ⚠️ 本批最要紧的一条反例：**目录扫干净了也不许说"没有"**。
        // 一个装了字体但名字不在名单里的用户，不该收到"你缺中文字体"。
        let report = judge(&evidence(
            FcListOutcome::NotInstalled,
            vec![listed(
                "/usr/share/fonts",
                &["DejaVuSans.ttf", "SomeRandomCJK.ttf"],
            )],
        ));

        assert_eq!(report.verdict, FontVerdict::Unknown);
        assert_eq!(report.reason, Some(FontUnknown::FcListMissing));
        assert!(
            report.remedies.is_empty(),
            "说不清时不许给安装命令 —— 那是猜"
        );
    }

    #[test]
    fn judge_reports_unknown_when_fc_list_failed_and_no_font_was_found() {
        let report = judge(&evidence(
            FcListOutcome::Failed,
            vec![listed("/usr/share/fonts", &["DejaVuSans.ttf"])],
        ));

        // 原因码必须区分"没装"与"装了但跑挂" —— 用户能做的事不一样。
        assert_eq!(report.verdict, FontVerdict::Unknown);
        assert_eq!(report.reason, Some(FontUnknown::FcListFailed));
    }

    #[test]
    fn judge_reports_unknown_when_fc_list_failed_and_every_dir_is_unreadable() {
        let report = judge(&evidence(
            FcListOutcome::Failed,
            vec![
                DirScan {
                    path: PathBuf::from("/root/fonts"),
                    outcome: DirOutcome::Unreadable,
                },
                DirScan {
                    path: PathBuf::from("/nope"),
                    outcome: DirOutcome::Missing,
                },
            ],
        ));

        assert_eq!(report.verdict, FontVerdict::Unknown);
        assert_eq!(report.dirs_scanned, 0, "读不动的目录不算扫过");
    }

    #[test]
    fn judge_counts_only_the_directories_it_really_read() {
        let report = judge(&evidence(
            FcListOutcome::Listed(names(&["x"])),
            vec![
                listed("/a", &[]),
                DirScan {
                    path: PathBuf::from("/b"),
                    outcome: DirOutcome::Unreadable,
                },
                DirScan {
                    path: PathBuf::from("/c"),
                    outcome: DirOutcome::Missing,
                },
            ],
        ));

        assert_eq!(report.dirs_scanned, 1);
    }

    #[test]
    fn judge_lets_fc_list_override_a_directory_that_looks_empty() {
        // 目录里一个文件都没有，但 fc-list 报出了字体（字体可能在别处、
        // 可能被 `<include>` 指过来）⇒ 以 fc-list 为准，报"有"。
        let report = judge(&evidence(
            FcListOutcome::Listed(names(&["Noto Sans CJK SC"])),
            vec![listed("/usr/share/fonts", &[])],
        ));

        assert_eq!(report.verdict, FontVerdict::Available);
    }

    #[test]
    fn judge_lets_fc_list_override_a_directory_that_looks_full() {
        // 反方向同一条：目录里躺着一个中文字体文件，但 fontconfig 说
        // `:lang=zh` 一个都没有（缓存坏了、配置把它排除了）⇒ 报"没有"。
        // 少了这条，"以 fc-list 为准"这句话就只是一句注释。
        let report = judge(&evidence(
            FcListOutcome::Listed(vec![]),
            vec![listed("/usr/share/fonts", &["NotoSansCJK-Regular.ttc"])],
        ));

        assert_eq!(report.verdict, FontVerdict::Missing);
    }

    // ── probe_with：IO 那一半（用临时目录与注入的假 fc-list） ────────────

    #[test]
    fn probe_reads_a_real_directory_tree() {
        let dir = TempDir::new("fonts-probe-tree");
        // 路径**刻意**是 `~/.local/share/fonts/truetype/noto/` —— 它同时验两件事：
        // 默认规则真的把 `~/.local/share/fonts` 算进了名单，以及扫描真的递归。
        let nested = dir.join(".local/share/fonts/truetype/noto");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("NotoSansCJK-Regular.ttc"), b"x").unwrap();

        // 环境里只留这一个 home —— 系统目录在这台机器上可能真的存在，
        // 留着会让断言变成"看机器脸色"。
        let env = env(Some(&dir.path().display().to_string()), None, None, None);
        let evidence = probe_with(&env, || FcListOutcome::NotInstalled);

        assert_eq!(judge(&evidence).verdict, FontVerdict::Available);
        // 递归到子目录才算数：Debian 的中文字体就在 `truetype/noto/` 下。
        assert!(evidence.dirs.iter().any(|scan| matches!(
            &scan.outcome,
            DirOutcome::Entries(names) if names.iter().any(|name| name == "NotoSansCJK-Regular.ttc")
        )));
    }

    #[test]
    fn probe_reports_missing_directories_as_missing_not_unreadable() {
        let dir = TempDir::new("fonts-probe-absent");
        let env = env(Some(&dir.path().display().to_string()), None, None, None);

        let evidence = probe_with(&env, || FcListOutcome::NotInstalled);

        assert!(
            evidence
                .dirs
                .iter()
                .all(|scan| scan.outcome != DirOutcome::Unreadable)
        );
    }

    #[test]
    fn probe_reads_dirs_declared_in_a_config_file() {
        let root = TempDir::new("fonts-probe-config");
        let home = root.join("home");
        let extra = root.join("extra-fonts");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&extra).unwrap();
        std::fs::write(extra.join("SourceHanSansSC-Regular.otf"), b"x").unwrap();

        let config = root.join("fonts.conf");
        std::fs::write(
            &config,
            format!("<fontconfig><dir>{}</dir></fontconfig>", extra.display()),
        )
        .unwrap();

        let env = env(
            Some(&home.display().to_string()),
            None,
            None,
            Some(&config.display().to_string()),
        );
        let evidence = probe_with(&env, || FcListOutcome::NotInstalled);

        assert_eq!(judge(&evidence).verdict, FontVerdict::Available);
    }

    #[test]
    fn probe_uses_the_injected_fc_list_and_not_the_real_one() {
        // 注入那一半是**真的**被用上了：这台机器上真的装有 fc-list，
        // 如果 `probe_with` 偷偷调了它，下面这条就会变成 `Available`。
        let dir = TempDir::new("fonts-probe-injected");
        let env = env(Some(&dir.path().display().to_string()), None, None, None);

        let evidence = probe_with(&env, || FcListOutcome::Listed(vec![]));
        let report = judge(&evidence);

        assert_eq!(report.verdict, FontVerdict::Missing);
    }

    #[test]
    fn probe_dedups_a_directory_declared_twice() {
        let root = TempDir::new("fonts-probe-dedup");
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();

        let config = root.join("fonts.conf");
        // `~/.fonts` 已经由默认规则进名单了，配置里再写一次不该扫两遍。
        std::fs::write(&config, "<dir>~/.fonts</dir>").unwrap();

        let env = env(
            Some(&home.display().to_string()),
            None,
            None,
            Some(&config.display().to_string()),
        );
        let evidence = probe_with(&env, || FcListOutcome::NotInstalled);

        let hits = evidence
            .dirs
            .iter()
            .filter(|scan| scan.path == home.join(".fonts"))
            .count();
        assert_eq!(hits, 1);
    }

    // ── run_fc_list：真机（本机是 macOS + Homebrew fontconfig） ──────────

    #[test]
    fn run_fc_list_never_panics_and_agrees_with_itself() {
        // 这条**刻意**不假设本机装没装 fc-list：两种结果都是合法证据。
        // 它钉的是"真机那一半不会炸、也不会给出一个自己都不认识的形状"。
        let first = run_fc_list();
        let second = run_fc_list();

        match (&first, &second) {
            (FcListOutcome::Listed(a), FcListOutcome::Listed(b)) => {
                assert_eq!(a.len(), b.len(), "同一台机器上两次 fc-list 的条数应当一致");
            }
            (FcListOutcome::NotInstalled, FcListOutcome::NotInstalled)
            | (FcListOutcome::Failed, FcListOutcome::Failed) => {}
            _ => panic!("两次探测给出了不同的形状：{first:?} / {second:?}"),
        }
    }

    #[test]
    fn run_fc_list_reports_no_empty_lines() {
        if let FcListOutcome::Listed(matches) = run_fc_list() {
            // 空行会被 `judge` 当成"有字体"（向量非空），所以必须在源头滤掉。
            assert!(
                matches.iter().all(|line| !line.trim().is_empty()),
                "fc-list 的行里不该有空串"
            );
        }
    }

    // ── judge_on：平台那一支 ────────────────────────────────────────────

    #[test]
    fn judge_on_answers_not_applicable_off_linux_and_ignores_the_evidence() {
        // 注入的平台让这一支在 macOS / Windows 上也能测。注意它**同时**喂了
        // 一份"看起来有字体"和一份"看起来没有"的证据 —— 两份都必须答不适用，
        // 否则"非 Linux 一律不适用"这句话就只是注释。
        for evidence in [
            evidence(FcListOutcome::Listed(names(&["Noto Sans CJK SC"])), vec![]),
            evidence(FcListOutcome::Listed(vec![]), vec![]),
            evidence(
                FcListOutcome::NotInstalled,
                vec![listed("/x", &["NotoSansCJK.ttc"])],
            ),
        ] {
            let report = judge_on(Platform::Other, &evidence);
            assert_eq!(report.verdict, FontVerdict::Unknown);
            assert_eq!(report.reason, Some(FontUnknown::NotApplicable));
            assert!(report.remedies.is_empty(), "不适用的平台上不该给安装命令");
            assert_eq!(report.dirs_scanned, 0);
        }
    }

    #[test]
    fn judge_on_linux_is_judge() {
        let evidence = evidence(FcListOutcome::Listed(vec![]), vec![]);
        assert_eq!(judge_on(Platform::Linux, &evidence), judge(&evidence));
    }

    #[test]
    fn detect_agrees_with_the_platform_it_reports() {
        // 真机那一半：这条在 macOS / Linux 上都会跑，断言的是**一致性** ——
        // `detect` 用的平台必须就是 `current_platform()` 报的那个。
        let report = detect(&FontEnv::from_process());

        if current_platform() == Platform::Linux {
            assert_ne!(report.reason, Some(FontUnknown::NotApplicable));
        } else {
            assert_eq!(report.reason, Some(FontUnknown::NotApplicable));
        }
    }
}
