//! 网盘同步目录的识别与监听降级（T12e · e2）。
//!
//! # 这一层要回答两个问题
//!
//! 1. 「**这个路径属于已知的网盘同步目录吗**」—— [`SyncConfig::match_of`]
//! 2. 「**这条路径该走 watcher 还是轮询**」—— [`plan_watch`]
//!
//! 两个都是**纯函数**：给一个字符串（外加一份配置），不碰盘、不 spawn、不看平台。
//! 于是大小写、分隔符、环境变量清单、自定义目录这些边界全都能在裸 `cargo test`
//! 里逐条钉死 —— 而这正是本批要的东西（`docs/05-T12e` 的验收判据第一条）。
//!
//! # 为什么网盘目录要降级
//!
//! 同步客户端（OneDrive / 坚果云 / Dropbox …）在本机**不是**普通目录：
//!
//! * 文件可能是"按需下载"的占位符，内容由云端在某个不确定的时刻灌进来
//! * 同步客户端自己会把文件整份替换掉，`mtime` 与 `size` 的变化与"用户改了它"
//!   并不同步发生
//! * Windows 的 `ReadDirectoryChangesW` 在这类目录上**漏事件**是已知行为
//!
//! 于是 watcher 在这里的语义变成"**也许**会告诉你"。与其给一个会静默漏事件的
//! 通道，不如换成一个语义明确的通道：**定时轮询**。
//!
//! # 降级成"纯轮询"，不是"双通道"
//!
//! 命中的路径**完全不注册 watcher**（T12e 开工前与用户确认过的档位）。
//! 理由：两条通道各自发现同一次变更 ⇒ 前端会读到同一个新内容两次。
//! 本仓的 `classifyChange` 会把第二次判成 `same` 并静默记账，所以它不是
//! 正确性问题，**但它是"同一个事实报两遍"的问题** —— 而"静默降级"正是本批
//! 要防的那件事的近亲。一条通道、一个语义，状态也才好对用户描述。
//!
//! # 匹配规则：按**路径段**，不是按字符串前缀
//!
//! > Windows 不区分大小写、`\` 与 `/` 混用、macOS 的 NFC/NFD 规范化 ——
//! > 用字符串 `startsWith` 一把梭必错。
//!
//! 所以先把路径切成段（`/` 与 `\` 都算分隔符），再把每段折成小写，然后
//! 对**段**做匹配。`D:\OneDrive - Contoso\notes` 与
//! `/Users/me/Library/CloudStorage/OneDrive-Personal/notes` 走的是同一张表。
//!
//! ## 大小写一律不敏感（含 Linux）
//!
//! 不做平台分支。理由是"没测就别说通过"：`#[cfg(windows)]` 那一半在这台
//! 开发机上永远跑不到，写出来只是一句注释。
//!
//! ⚠️ **如实记一笔代价**：Linux 的文件系统区分大小写，所以一个真的叫
//! `~/onedrive`（全小写、与网盘无关）的目录会被判成同步目录。代价方向是
//! **安全**的 —— 只降级为轮询，不会漏变更、不会碰字节；而反过来把
//! `~/OneDrive` 漏判成普通目录，才会真的漏掉变更。
//!
//! ## NFC/NFD：本表**不需要**归一化，且这不是省略
//!
//! 标记表里只有 ASCII 与汉字。汉字在 Unicode 里没有规范分解，ASCII 也没有
//! ⇒ 我们的标记串在 NFC 与 NFD 下**逐字节相同**，归一化是个恒等变换。
//! 这一点有用例钉着（`matching_survives_combining_marks_in_other_components`）：
//! 同一条路径里别的段带组合字符时，标记段照样命中。
//!
//! 本仓不引入 `unicode-normalization`：为了一个恒等变换加一个依赖，
//! 只会让依赖树更长、`cargo deny` 的审核面更大。

use std::path::{Path, PathBuf};

// ── 标记表 ──────────────────────────────────────────────────────────────

/// 一条内置标记的匹配方式。
///
/// `needle` 一律是**小写**且**已折过**的写法，因为它比的是折过之后的路径段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Match {
    /// 路径段等于它。
    Exact(&'static str),
    /// 路径段等于它，**或**以它开头且后面紧跟空白或 `(`。
    ///
    /// 后面那个限定词是本表最要紧的一处：同步客户端给目录加修饰的写法就那两种
    /// —— `OneDrive - Contoso`（空格）、`Dropbox (Personal)`（括号）。
    /// 而**裸 `-` 不算**：`onedrive-notes` / `dropbox-tips` 是用户自己建的目录，
    /// 不是 OneDrive 的。少了这个限定词，`startsWith` 那把梭就会把它们全捞进来。
    Decorated(&'static str),
    /// 相邻两段分别是它们（macOS 的 `Library/CloudStorage`）。
    Pair(&'static str, &'static str),
}

/// 内置标记表：`(报告用的代号, 匹配方式)`。
///
/// 代号是 **ASCII**，因为它只用于诊断与用例断言，不直接给用户看 ——
/// 用户看到的是路径本身（见 `shell/StatusBar.tsx`）。用户可见文案一律走
/// `apps/desktop/src/locales/`，外壳 Rust 里不留中文文案。
///
/// ⚠️ 表中每一个**非 ASCII** 的字面量都是**产品名**（服务商给目录取的名字），
/// 不是给用户看的文案 —— 它参与的是相等比较，翻译了就匹配不上了。
const MARKERS: &[(&str, Match)] = &[
    ("onedrive", Match::Decorated("onedrive")),
    ("dropbox", Match::Decorated("dropbox")),
    ("google-drive", Match::Decorated("google drive")),
    ("google-drive", Match::Exact("googledrive")),
    ("icloud", Match::Decorated("icloud drive")),
    ("icloud", Match::Pair("library", "mobile documents")),
    ("macos-cloudstorage", Match::Pair("library", "cloudstorage")),
    ("nutstore", Match::Exact("nutstore files")),
    ("nutstore", Match::Exact("坚果云")),
    ("nutstore", Match::Exact("我的坚果云")),
    ("nextcloud", Match::Exact("nextcloud")),
    ("owncloud", Match::Exact("owncloud")),
    ("seafile", Match::Exact("seafile")),
    ("pcloud", Match::Exact("pcloud drive")),
    ("syncthing", Match::Exact("syncthing")),
    ("resilio", Match::Exact("resilio sync")),
    ("mega", Match::Exact("mega")),
    ("megasync", Match::Exact("megasync")),
    ("yandex-disk", Match::Exact("yandex.disk")),
    ("box", Match::Exact("box drive")),
    ("box", Match::Exact("box sync")),
    ("baidu", Match::Exact("baidunetdisk")),
    ("baidu", Match::Exact("百度网盘")),
    ("aliyun", Match::Exact("aliyundrive")),
    ("aliyun", Match::Exact("阿里云盘")),
    ("weiyun", Match::Exact("腾讯微云")),
    ("wps", Match::Exact("wps云盘")),
    ("wps", Match::Exact("wps cloud files")),
    ("cloud123", Match::Exact("123云盘")),
];

/// 环境变量：额外的同步目录清单（`;` 或换行分隔）。
pub const SYNC_DIRS_ENV: &str = "MARKDOWNBUDDY_SYNC_DIRS";

/// 环境变量里"不要再做内置识别"的取值。
///
/// 这是 [`SYNC_DIRS_ENV`] 的**覆盖**语义：一个变量既能追加目录，
/// 也能整体接管。取值写成 `off`（大小写不敏感）而不是"设成空" ——
/// 空串在环境变量里与"没设"分不开，那是本仓踩过的老坑（见 `fonts.rs` 的
/// [`crate::fonts::FontEnv::from_process`]）。
const ENV_DISABLE: &str = "off";

// ── 路径折段（纯函数） ──────────────────────────────────────────────────

/// 把一条路径折成一段一段的小写形式。
///
/// * `/` 与 `\` **都**算分隔符（跨平台输入、以及把 Windows 路径贴进 Linux 剪贴板）
/// * 空段丢掉（`//`、末尾 `/`、UNC 开头的 `\\` 都由这一条吃掉）
/// * `.` 丢掉；`..` **留着** —— 没有基准目录就解析不了，猜一个只会更糟
/// * 每段做 Unicode 小写化
#[must_use]
pub fn fold_components(path: &Path) -> Vec<String> {
    path.to_string_lossy()
        .split(['/', '\\'])
        .filter(|part| !part.is_empty() && *part != ".")
        .map(str::to_lowercase)
        .collect()
}

/// 在一串折过的路径段里找内置标记，返回代号。
fn match_builtin(components: &[String]) -> Option<&'static str> {
    let mut index = 0;
    while let Some(component) = components.get(index) {
        for (name, rule) in MARKERS {
            let hit = match rule {
                Match::Exact(needle) => component == needle,
                Match::Decorated(needle) => {
                    component == needle
                        || component
                            .strip_prefix(needle)
                            .is_some_and(|tail| tail.starts_with(' ') || tail.starts_with('('))
                }
                Match::Pair(first, second) => {
                    component == first
                        && components.get(index + 1).is_some_and(|next| next == second)
                }
            };
            if hit {
                return Some(name);
            }
        }
        index += 1;
    }
    None
}

// ── 配置 ────────────────────────────────────────────────────────────────

/// 同步目录的识别配置：内置表 + 环境变量 + 用户设置。
///
/// 三个来源都是**值**，没有 IO —— 用例要造"环境变量说 off"这种输入，
/// 改自己的进程环境是不行的（`cargo test` 多线程，会串味）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncConfig {
    /// 额外目录（已折成段）。环境变量在前，用户设置在后。
    extras: Vec<Vec<String>>,
    /// 内置标记表是否生效。
    builtin: bool,
}

impl Default for SyncConfig {
    /// 什么都不配置的意思就是"只用内置表" —— 所以这里**手写**而不是
    /// `derive`：`derive` 会把 `builtin` 填成 `false`，那等于默认关掉识别，
    /// 恰好与"默认行为"相反，而且它是静默的。
    fn default() -> Self {
        Self {
            extras: Vec::new(),
            builtin: true,
        }
    }
}

impl SyncConfig {
    /// 由环境变量原文与用户设置合成一份配置。
    ///
    /// `env_raw` 是 [`SYNC_DIRS_ENV`] 的值（`None` = 没设）。分隔符是 `;`
    /// 与换行 —— **不是** `:`：`:` 在 Windows 上与盘符 `C:` 撞车，在别处
    /// 也与 URL 撞车，一个分隔符歧义的清单早晚会有人踩。
    ///
    /// 空项丢掉；相对路径**留着**（用户自定义目录完全可能是相对的，
    /// 而 `matches` 只做段比较，不碰盘，所以留着一个相对路径不会散出 IO）。
    #[must_use]
    pub fn from_raw(env_raw: Option<&str>, user: &[String]) -> Self {
        let mut sources: Vec<String> = Vec::new();
        let mut builtin = true;

        if let Some(raw) = env_raw {
            for item in raw.split([';', '\n']) {
                let item = item.trim();
                if item.is_empty() {
                    continue;
                }
                if item.eq_ignore_ascii_case(ENV_DISABLE) {
                    builtin = false;
                    continue;
                }
                sources.push(item.to_string());
            }
        }

        sources.extend(user.iter().cloned());

        let extras: Vec<Vec<String>> = sources
            .iter()
            .map(|source| fold_components(Path::new(source)))
            .filter(|components| !components.is_empty())
            .collect();

        Self { extras, builtin }
    }

    /// 内置标记表是否生效。
    #[must_use]
    pub fn builtin_enabled(&self) -> bool {
        self.builtin
    }

    /// 这条路径属于同步目录吗？是的话给出命中的代号。
    ///
    /// 额外目录的判定是"**等于它或位于它之下**"—— 按段比较，所以
    /// `/data/cloud` 不会命中 `/data/cloudy`（字符串前缀会）。
    #[must_use]
    pub fn match_of(&self, path: &Path) -> Option<&'static str> {
        let components = fold_components(path);

        for extra in &self.extras {
            let len = extra.len();
            if components.len() >= len && components.get(..len) == Some(extra.as_slice()) {
                return Some("custom");
            }
        }

        if self.builtin {
            return match_builtin(&components);
        }

        None
    }

    /// 这条路径要不要降级为轮询。
    #[must_use]
    pub fn needs_polling(&self, path: &Path) -> bool {
        self.match_of(path).is_some()
    }
}

// ── 决策（纯函数） ──────────────────────────────────────────────────────

/// 一次监听同步算出的一对清单。
///
/// 两个清单都**不含交集**，且顺序与传入顺序一致（去重保序）——
/// 顺序确定才好在用例里逐项断言。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WatchPlan {
    /// 走 watcher 的路径。
    pub watched: Vec<PathBuf>,
    /// 降级为轮询的路径。
    pub polled: Vec<PathBuf>,
    /// 内置识别表当时生效吗。
    ///
    /// 带上它是为了**状态可见**：环境变量把内置表关掉之后，用户该在界面上
    /// 看得到这件事，否则"为什么 OneDrive 目录没被判成同步目录"就成了一个
    /// 只能靠翻环境变量才能回答的问题。
    pub builtin: bool,
}

impl WatchPlan {
    /// 给前端的形状：路径一律走 `display()`。
    ///
    /// 不直接把 `PathBuf` 交给 `serde`：它遇到非 UTF-8 的路径会**报错**，
    /// 而一次 `watch_set` 失败会连累整批监听同步。`display()` 最多把一个
    /// 非 UTF-8 段写成替换字符 —— "状态栏上少一个字符"远好过"监听没同步"。
    #[must_use]
    pub fn wire(&self) -> WatchPlanWire {
        WatchPlanWire {
            watched: self
                .watched
                .iter()
                .map(|path| path.display().to_string())
                .collect(),
            polled: self
                .polled
                .iter()
                .map(|path| path.display().to_string())
                .collect(),
            builtin: self.builtin,
        }
    }
}

/// [`WatchPlan`] 的线上形状。键名 camelCase，TS 侧 `ipc/types.ts` 逐字对齐。
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchPlanWire {
    /// 走 watcher 的路径。
    pub watched: Vec<String>,
    /// 降级为轮询的路径。
    pub polled: Vec<String>,
    /// 内置识别表当时生效吗。
    pub builtin: bool,
}

/// 把一批打开着的路径分成"看 watcher 的"与"轮询的"。
///
/// 去重在这里做（两个标签打开同一个文件只算一次），理由与 `watch.rs` 的
/// [`crate::watch::plan`] 同款：监听问的是"这个路径变了"，与打开它的标签
/// 有几个无关。
#[must_use]
pub fn plan_watch(paths: &[PathBuf], config: &SyncConfig) -> WatchPlan {
    let mut plan = WatchPlan {
        builtin: config.builtin_enabled(),
        ..WatchPlan::default()
    };

    for path in paths {
        let target = if config.needs_polling(path) {
            &mut plan.polled
        } else {
            &mut plan.watched
        };
        if !target.contains(path) {
            target.push(path.clone());
        }
    }

    plan
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

    fn paths(values: &[&str]) -> Vec<PathBuf> {
        values.iter().map(PathBuf::from).collect()
    }

    fn strs(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    fn config() -> SyncConfig {
        SyncConfig::default()
    }

    // ── fold_components ─────────────────────────────────────────────────

    #[test]
    fn fold_splits_on_both_separators_and_drops_empty_segments() {
        assert_eq!(fold_components(Path::new("/a//b/")), vec!["a", "b"]);
        // 反斜杠与正斜杠混用：Windows 路径贴进别处、或用户手打，都会长这样。
        assert_eq!(
            fold_components(Path::new("C:\\Users\\me/OneDrive")),
            vec!["c:", "users", "me", "onedrive"]
        );
    }

    #[test]
    fn fold_handles_unc_and_extended_length_prefixes() {
        // `\\?\C:\...` 是 Windows 的长路径写法；多出来的 `?` 段不该影响后面的匹配。
        assert_eq!(
            fold_components(Path::new("\\\\?\\C:\\OneDrive")),
            vec!["?", "c:", "onedrive"]
        );
        assert_eq!(
            fold_components(Path::new("\\\\server\\share\\OneDrive")),
            vec!["server", "share", "onedrive"]
        );
    }

    #[test]
    fn fold_lowercases_every_segment() {
        assert_eq!(
            fold_components(Path::new("/Users/Me/OneDrive")),
            vec!["users", "me", "onedrive"]
        );
    }

    #[test]
    fn fold_drops_dot_but_keeps_dot_dot() {
        // `.` 是"这里"，丢掉没有歧义；`..` 没有基准目录解析不了，猜一个只会更糟。
        assert_eq!(fold_components(Path::new("/a/./b")), vec!["a", "b"]);
        assert_eq!(fold_components(Path::new("/a/../b")), vec!["a", "..", "b"]);
    }

    #[test]
    fn fold_of_an_empty_path_is_empty() {
        assert!(fold_components(Path::new("")).is_empty());
        assert!(fold_components(Path::new("/")).is_empty());
    }

    // ── 内置表：正例 ────────────────────────────────────────────────────

    #[test]
    fn matches_the_onedrive_family_including_org_suffixes() {
        for path in [
            "/home/me/OneDrive",
            "/home/me/OneDrive/Documents/note.md",
            "C:\\Users\\me\\OneDrive - Contoso\\note.md",
            "/Users/me/Library/CloudStorage/OneDrive-Personal/note.md",
            "/Users/me/Library/CloudStorage/OneDrive-Contoso/note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    #[test]
    fn matches_dropbox_and_google_drive_with_their_decorated_names() {
        for path in [
            "/home/me/Dropbox/note.md",
            "/home/me/Dropbox (Personal)/note.md",
            "/home/me/Google Drive/note.md",
            "/Users/me/Library/CloudStorage/GoogleDrive-me@gmail.com/note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    #[test]
    fn matches_the_macos_icloud_drive_in_both_its_locations() {
        // iCloud 的"经典"位置是 `~/Library/Mobile Documents/com~apple~CloudDocs`，
        // 新版挂载点是 `~/Library/CloudStorage/iCloud Drive`。两个都要认 ——
        // 只认一个就会有一半用户落在没覆盖的那一半。
        for path in [
            "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/note.md",
            "/Users/me/Library/CloudStorage/iCloud Drive/note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    #[test]
    fn matches_chinese_providers() {
        for path in [
            "/home/me/坚果云/note.md",
            "/home/me/Nutstore Files/note.md",
            "/home/me/百度网盘/note.md",
            "/home/me/阿里云盘/note.md",
            "/home/me/腾讯微云/note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    #[test]
    fn matches_the_remaining_builtin_providers() {
        for path in [
            "/home/me/Nextcloud/note.md",
            "/home/me/ownCloud/note.md",
            "/home/me/Seafile/note.md",
            "/home/me/pCloud Drive/note.md",
            "/home/me/Syncthing/note.md",
            "/home/me/Resilio Sync/note.md",
            "/home/me/MEGA/note.md",
            "/home/me/MEGAsync/note.md",
            "/home/me/Yandex.Disk/note.md",
            "/home/me/Box Drive/note.md",
            "/home/me/Box Sync/note.md",
            "/home/me/WPS云盘/note.md",
            "/home/me/123云盘/note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    // ── 内置表：反例（少了这一半，"全都命中"的实现也能全绿） ─────────────

    #[test]
    fn does_not_match_ordinary_directories() {
        for path in [
            "/home/me/Documents/note.md",
            "/home/me/projects/onedrive-notes/note.md",
            "C:\\Users\\me\\Documents\\note.md",
            "/Users/me/Library/Application Support/app/note.md",
        ] {
            assert!(
                !config().needs_polling(Path::new(path)),
                "{path} 不该被判成同步目录"
            );
        }
    }

    #[test]
    fn does_not_match_a_word_that_merely_contains_a_marker() {
        // `startsWith` 那把梭在这里会出事：`box`、`mega` 都是常见的词。
        // 标记比的是**整段的前缀/全等**，所以这些段落不会误命中。
        for path in [
            "/home/me/megaproject/note.md",
            "/home/me/boxing/note.md",
            "/home/me/dropboxes/note.md",
            "/home/me/nextcloudy/note.md",
        ] {
            assert!(
                !config().needs_polling(Path::new(path)),
                "{path} 不该被判成同步目录"
            );
        }
    }

    #[test]
    fn does_not_match_a_marker_inside_a_file_name() {
        // 路径段匹配的另一半：文件名里出现 `OneDrive` 不代表它在同步目录里。
        for path in [
            "/home/me/notes/OneDrive.md",
            "/home/me/notes/dropbox-tips.md",
        ] {
            assert!(
                !config().needs_polling(Path::new(path)),
                "{path} 不该被判成同步目录"
            );
        }
    }

    #[test]
    fn does_not_match_a_lone_cloudstorage_outside_library() {
        // `Library/CloudStorage` 是**成对**规则。单独一个 `CloudStorage` 目录
        // 可能是用户自己建的，认了就是误报。
        assert!(!config().needs_polling(Path::new("/home/me/CloudStorage/note.md")));
    }

    #[test]
    fn does_not_match_a_lone_mobile_documents_outside_library() {
        assert!(!config().needs_polling(Path::new("/home/me/Mobile Documents/note.md")));
    }

    // ── 大小写与分隔符 ──────────────────────────────────────────────────

    #[test]
    fn matching_ignores_case_on_every_platform() {
        for path in [
            "/home/me/ONEDRIVE/note.md",
            "/home/me/onedrive/note.md",
            "D:\\ONEDRIVE\\note.md",
        ] {
            assert!(
                config().needs_polling(Path::new(path)),
                "{path} 应当被判成同步目录"
            );
        }
    }

    #[test]
    fn matching_is_indifferent_to_the_separator_style() {
        // 同一条路径的四种写法必须给出同一个结论。
        let verdicts: Vec<bool> = [
            "/Users/me/Library/CloudStorage/OneDrive-Personal/note.md",
            "\\Users\\me\\Library\\CloudStorage\\OneDrive-Personal\\note.md",
            "/Users/me/Library\\CloudStorage/OneDrive-Personal\\note.md",
            "C:/Users/me/Library/CloudStorage/OneDrive-Personal/note.md",
        ]
        .iter()
        .map(|path| config().needs_polling(Path::new(path)))
        .collect();

        assert_eq!(verdicts, vec![true, true, true, true]);
    }

    #[test]
    fn matching_survives_a_trailing_separator() {
        assert!(config().needs_polling(Path::new("/home/me/OneDrive/")));
        assert!(config().needs_polling(Path::new("/home/me/OneDrive")));
    }

    #[test]
    fn matching_survives_combining_marks_in_other_components() {
        // macOS 会把文件名存成 NFD。我们的标记表全是 ASCII 与汉字，在 NFC/NFD
        // 下逐字节相同 ⇒ 别的段带组合字符**不影响**标记段的匹配。
        // 这条用例钉的就是"我们确实不需要归一化"这句话。
        let decomposed = "/Users/me/Cafe\u{301}/OneDrive/note.md";
        assert!(config().needs_polling(Path::new(decomposed)));

        // 反面：把同一件事说清楚 —— 标记段自己要是被拆过，我们**认不出来**，
        // 因为没有任何标记串含有可分解的字符，这条断言是"表里没有那种标记"。
        for (_, rule) in MARKERS {
            let needle = match rule {
                Match::Exact(needle) | Match::Decorated(needle) => *needle,
                Match::Pair(first, _) => *first,
            };
            assert!(
                needle
                    .chars()
                    .all(|ch| !('\u{300}'..='\u{36f}').contains(&ch)),
                "标记 {needle} 里不该出现组合记号 —— 那会让 NFD 变成一个真问题"
            );
        }
    }

    // ── 自定义目录（环境变量 + 设置项） ─────────────────────────────────

    #[test]
    fn extra_directories_match_themselves_and_things_below_them() {
        let config = SyncConfig::from_raw(None, &strs(&["/data/team-cloud"]));

        assert!(config.needs_polling(Path::new("/data/team-cloud/note.md")));
        assert!(config.needs_polling(Path::new("/data/team-cloud")));
        assert!(!config.needs_polling(Path::new("/data/other/note.md")));
    }

    #[test]
    fn extra_directories_do_not_match_a_sibling_with_a_shared_prefix() {
        // 按**段**比较的价值就在这条：字符串前缀会把 `/data/cloudy` 判进来。
        let config = SyncConfig::from_raw(None, &strs(&["/data/cloud"]));

        assert!(config.needs_polling(Path::new("/data/cloud/note.md")));
        assert!(
            !config.needs_polling(Path::new("/data/cloudy/note.md")),
            "`cloudy` 不是 `cloud` 的子目录"
        );
    }

    #[test]
    fn extra_directories_report_the_custom_marker() {
        let config = SyncConfig::from_raw(None, &strs(&["/data/cloud"]));

        assert_eq!(
            config.match_of(Path::new("/data/cloud/x.md")),
            Some("custom")
        );
        assert_eq!(
            config.match_of(Path::new("/home/me/OneDrive/x.md")),
            Some("onedrive")
        );
        assert_eq!(config.match_of(Path::new("/home/me/Documents/x.md")), None);
    }

    #[test]
    fn extra_directories_are_case_and_separator_insensitive_too() {
        let config = SyncConfig::from_raw(None, &strs(&[r"D:\Team Cloud"]));

        assert!(config.needs_polling(Path::new("d:/team cloud/note.md")));
        assert!(config.needs_polling(Path::new("D:\\Team Cloud\\note.md")));
    }

    #[test]
    fn extra_directories_come_from_the_environment_variable() {
        let config = SyncConfig::from_raw(Some("/data/cloud;/srv/box"), &[]);

        assert!(config.needs_polling(Path::new("/data/cloud/note.md")));
        assert!(config.needs_polling(Path::new("/srv/box/note.md")));
        // 两条都真的进了"额外目录"这一档，而不是碰巧命中内置表。
        assert_eq!(
            config.match_of(Path::new("/data/cloud/note.md")),
            Some("custom")
        );
        assert_eq!(
            config.match_of(Path::new("/srv/box/note.md")),
            Some("custom")
        );
    }

    #[test]
    fn the_environment_variable_also_accepts_newlines_and_ignores_blank_items() {
        let config = SyncConfig::from_raw(Some("/a\n\n/b;\n;  "), &[]);

        assert_eq!(config.match_of(Path::new("/a/x.md")), Some("custom"));
        assert!(config.needs_polling(Path::new("/a/x.md")));
        assert!(config.needs_polling(Path::new("/b/x.md")));
    }

    #[test]
    fn the_environment_variable_merges_with_the_settings_list() {
        let config = SyncConfig::from_raw(Some("/from-env"), &strs(&["/from-settings"]));

        assert_eq!(config.match_of(Path::new("/from-env/x.md")), Some("custom"));
        assert_eq!(
            config.match_of(Path::new("/from-settings/x.md")),
            Some("custom")
        );
    }

    #[test]
    fn the_environment_variable_can_turn_the_builtin_table_off() {
        // 这就是"环境变量覆盖"这条语义的落点：一个变量既能追加目录，
        // 也能整体接管识别规则。
        let config = SyncConfig::from_raw(Some("off"), &[]);

        assert!(!config.builtin_enabled());
        assert!(!config.needs_polling(Path::new("/home/me/OneDrive/note.md")));
        // 关掉内置表不等于关掉自定义目录 —— 两件事分开，用户才能只关一半。
        let both = SyncConfig::from_raw(Some("off;/data/cloud"), &[]);
        assert!(!both.needs_polling(Path::new("/home/me/OneDrive/note.md")));
        assert!(both.needs_polling(Path::new("/data/cloud/note.md")));
    }

    #[test]
    fn the_disable_token_is_case_insensitive_and_trimmed() {
        assert!(!SyncConfig::from_raw(Some("  OFF  "), &[]).builtin_enabled());
    }

    #[test]
    fn a_path_that_is_only_a_disable_lookalike_stays_an_extra_directory() {
        // `offline` 不是 `off`：只做整串比较，不做前缀 —— 否则一个叫
        // `/srv/offline` 的目录会顺手把内置表关掉。
        let config = SyncConfig::from_raw(Some("/srv/offline"), &[]);

        assert!(config.builtin_enabled());
        assert!(config.needs_polling(Path::new("/srv/offline/x.md")));
    }

    #[test]
    fn an_empty_user_entry_does_not_become_a_match_everything_rule() {
        // 折完是空向量的条目（`""`、`"/"`、`"."`）必须丢掉：留着它
        // `components.get(..0) == Some(&[])` 会对**任何**路径成立。
        let config = SyncConfig::from_raw(Some(";;"), &strs(&["", "/", "."]));

        assert_eq!(
            config.match_of(Path::new("/home/me/Documents/note.md")),
            None
        );
        assert!(!config.needs_polling(Path::new("/home/me/Documents/note.md")));
    }

    // ── plan_watch ──────────────────────────────────────────────────────

    #[test]
    fn plan_splits_paths_between_the_watcher_and_the_poller() {
        let plan = plan_watch(
            &paths(&["/home/me/notes/a.md", "/home/me/OneDrive/b.md"]),
            &config(),
        );

        assert_eq!(plan.watched, paths(&["/home/me/notes/a.md"]));
        assert_eq!(plan.polled, paths(&["/home/me/OneDrive/b.md"]));
    }

    #[test]
    fn plan_keeps_the_caller_order_in_both_lists() {
        let plan = plan_watch(
            &paths(&["/a/OneDrive/x.md", "/b/notes/y.md", "/c/Dropbox/z.md"]),
            &config(),
        );

        assert_eq!(plan.watched, paths(&["/b/notes/y.md"]));
        assert_eq!(plan.polled, paths(&["/a/OneDrive/x.md", "/c/Dropbox/z.md"]));
    }

    #[test]
    fn plan_dedups_a_path_two_tabs_share() {
        // 两个标签打开同一个文件 ⇒ 两条清单里都只该出现一次。
        // 出现两次会让轮询每周期报两遍同一个路径。
        let plan = plan_watch(&paths(&["/a/OneDrive/x.md", "/a/OneDrive/x.md"]), &config());

        assert_eq!(plan.polled, paths(&["/a/OneDrive/x.md"]));
        assert!(plan.watched.is_empty());
    }

    #[test]
    fn plan_with_no_paths_is_empty_on_both_sides() {
        let plan = plan_watch(&[], &config());

        assert!(plan.watched.is_empty() && plan.polled.is_empty());
        // 没有路径的时候，内置表生效与否仍然要如实报出去 —— 它是配置的属性，
        // 不是"这一批路径的属性"。
        assert!(plan.builtin);
    }

    #[test]
    fn plan_puts_everything_in_the_watcher_when_nothing_is_a_sync_dir() {
        let plan = plan_watch(&paths(&["/a/x.md", "/b/y.md"]), &config());

        assert_eq!(plan.watched.len(), 2);
        assert!(plan.polled.is_empty());
    }

    #[test]
    fn plan_puts_everything_in_the_poller_when_everything_is_a_sync_dir() {
        let plan = plan_watch(&paths(&["/a/OneDrive/x.md", "/b/Dropbox/y.md"]), &config());

        assert_eq!(plan.polled.len(), 2);
        assert!(plan.watched.is_empty());
    }

    #[test]
    fn plan_follows_the_configured_directories_not_the_builtin_table_alone() {
        // 接线判据：`plan_watch` 必须真的用传进来的那份配置。
        // 少了这条，一个把 `config` 参数丢掉的实现（永远只用内置表）也全绿。
        let config = SyncConfig::from_raw(None, &strs(&["/data/cloud"]));
        let plan = plan_watch(
            &paths(&["/data/cloud/x.md", "/home/me/OneDrive/y.md"]),
            &config,
        );

        assert_eq!(
            plan.polled,
            paths(&["/data/cloud/x.md", "/home/me/OneDrive/y.md"])
        );
    }

    #[test]
    fn plan_honours_a_disabled_builtin_table() {
        let config = SyncConfig::from_raw(Some("off"), &[]);
        let plan = plan_watch(&paths(&["/home/me/OneDrive/y.md"]), &config);

        assert_eq!(plan.watched, paths(&["/home/me/OneDrive/y.md"]));
        assert!(plan.polled.is_empty());
    }

    // ── 线上形状 ────────────────────────────────────────────────────────

    #[test]
    fn plan_reports_whether_the_builtin_table_was_in_effect() {
        let on = plan_watch(&paths(&["/a.md"]), &config());
        let off = plan_watch(&paths(&["/a.md"]), &SyncConfig::from_raw(Some("off"), &[]));

        assert!(on.builtin);
        assert!(!off.builtin);
    }

    #[test]
    fn the_wire_shape_is_camel_case() {
        let plan = plan_watch(&paths(&["/a/OneDrive/x.md", "/b/y.md"]), &config());
        let json = serde_json::to_string(&plan.wire()).unwrap();

        // TS 侧 `ipc/types.ts` 的 `WatchPlan` 逐字对这两个键名。
        assert_eq!(
            json,
            r#"{"watched":["/b/y.md"],"polled":["/a/OneDrive/x.md"],"builtin":true}"#
        );
    }

    #[test]
    fn the_wire_shape_keeps_the_two_lists_in_step_with_the_plan() {
        // `wire()` 是**唯一**的字符串化入口（`serde` 对非 UTF-8 的 `PathBuf`
        // 会报错，把整条 IPC 拖垮）。这条判据钉住它没有漏项、也没有串位。
        let plan = plan_watch(
            &paths(&["/a/OneDrive/x.md", "/b/y.md", "/c/Dropbox/z.md"]),
            &config(),
        );
        let wire = plan.wire();

        assert_eq!(wire.watched, strs(&["/b/y.md"]));
        assert_eq!(wire.polled, strs(&["/a/OneDrive/x.md", "/c/Dropbox/z.md"]));
    }
}
