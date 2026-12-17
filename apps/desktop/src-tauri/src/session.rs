//! 会话状态：最近文件与上次的视图设置。
//!
//! ## 为什么不依赖 Tauri
//!
//! 这一层刻意只吃「一个路径」，不碰 `AppHandle`。好处是它能被普通单测覆盖 ——
//! 而"最近文件去重排序"这种逻辑恰恰是最容易写错、又最不值得启动整个应用去验证的部分。
//! 路径的解析（应用配置目录在哪）留在 `ipc/session.rs` 里。
//!
//! ## 为什么读的时候这么宽容
//!
//! 会话里只有"最近打开过什么"和"上次看到哪儿"。这些数据丢了没有任何损失；
//! 但反过来，如果因为一份坏掉的 JSON 就让应用起不来，那才是真的损失。
//! 所以 [`load`] 不返回 `Result` —— 调用方没有"失败"这个分支需要处理。
//!
//! 落盘仍然走 `md_fs::write_bytes`（原子 + 回读校验）：会话数据"丢了不致命"
//! 不等于"可以写坏"，半截 JSON 会让下次启动静默丢掉全部历史。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::SessionError;

/// 最近文件列表的长度上限。
///
/// 12 是"够用"与"永远刷不到底"之间的一个折中：再长也没人会往下翻，
/// 而每多一条就多一次启动时的存在性检查。
pub const MAX_RECENT: usize = 12;

/// 标签数的上限。与 TS 侧 `shell/tabs.ts` 的 `MAX_TABS` 是**同一个数**。
///
/// ⚠️ 两侧各写一份是有代价的（改一处忘另一处，症状是"界面上还能再开、
/// 重启之后多出来的那几个没了"）。不把它塞进协议的原因是：会话文件是
/// **用户可以手改**的，而"读进来一个 200 项的列表"必须有确定的处理 ——
/// 那个处理就是截断（见 [`set_tabs`]），而截断需要一个**本地**常量。
/// 把上限交给调用方传，只会让"读会话"这条路多出一个能传错的参数。
pub const MAX_TABS: usize = 12;

/// 用户自定义网盘同步目录的条数上限（T12e）。
///
/// 32 是"正常用户永远碰不到、而手改过的 `session.json` 也撑不爆"的一个数。
/// 它真的有牙：`crate::sync` 每判一条路径都要把这份清单过一遍，而判定发生在
/// 每次标签集合变化时 —— 一个没有上限的清单就是一条没有上限的循环。
pub const MAX_SYNC_DIRS: usize = 32;

/// 会话文件的完整内容。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionData {
    /// 最近打开的文件，最新的排在最前。
    pub recent: Vec<RecentFile>,
    /// 上次退出时的视图设置。
    pub view: ViewState,
}

/// 最近文件里的一项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// 绝对路径。
    pub path: String,
    /// 文件名。存下来是为了让列表不必为了渲染去读磁盘。
    pub file_name: String,
    /// 最后一次打开的时间，Unix 毫秒。
    pub opened_at: u64,
}

/// 下次启动要恢复的视图设置。
///
/// ## `tabs` 为什么当初不加、T9d 第三批又加了
///
/// T9b 那会儿就知道 T9d 要做多标签，而"一次把会话结构设计好"的直觉会让人
/// 提前把字段加上。**当时不加**，理由是 T8d 刚踩过同一个坑：`chart` 块插件
/// 声明了 `isHeavy: true` 却**没有任何生产者**（没人挂它），于是它看起来像
/// "已经做了一半"，而真相是一行死代码 —— 最后是摘掉它才了事。会话字段更麻烦：
/// 它会被**写进用户磁盘**，一个没人读也没人写的 `tabs` 会让下一个人先花时间
/// 确认"多标签到底做到哪一步了"。
///
/// 现在加，是因为**它真的有生产者了**（`session_set_tabs` 命令 + TS 侧
/// `store.tabs`），而不是因为"早晚要加"。形状也按同一套纪律压到最小：
///
/// * **只存路径**，不存文件名 —— 文件名能从路径取，存两份就是两处真源
///   （用户在别处把文件改了名，标签栏上那个名字会一直错到下次打开）。
/// * **只存"打开着哪些"，不存"哪个是活动的"** —— 活动标签就是
///   [`ViewState::last_path`]。再存一份 `active_tab` 等于同一个事实写两处，
///   而两处对不上的症状是"启动后标签栏亮着 A、正文显示着 B"。
/// * 滚动位置保留最近文稿和当前标签的路径，兼容旧会话中的活动位置。
///
/// 而 `mode` 放在这里不会有这个代价：它是**全局一档**（不按文档记），
/// 所以将来要加"按文档覆盖"时是**增量**的 —— 没有记录就退回全局值，格式不用动。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ViewState {
    /// `light` / `dark`。`None` 表示跟随系统 —— 这是默认，也是不该被覆盖的那一档。
    pub theme: Option<String>,
    /// 字号缩放倍数。
    pub font_scale: Option<f32>,
    /// 编辑态三档：`read` / `edit` / `source`。
    ///
    /// ⚠️ 这里**不校验取值**，与 `theme` 一致：会话文件是用户可以手改的，
    /// 而"认不出来的取值怎么办"只该有一处口径 —— 在 TS 侧的 `normalizeViewMode`
    /// （认不出来就退回首屏缓存里的那一档）。Rust 侧存字符串，不做第二份判断。
    pub mode: Option<String>,
    /// 界面语言：`zh-CN` / `en-US`。
    ///
    /// ⚠️ 与 `mode` 同一档：**不校验取值**，而 `None` 的含义是"会话里没有
    /// 这一项"（T12d2 之前写下的会话）。它**不能**被编一个默认值
    /// —— 那样用户的英文界面会悄悄变回中文（与 T9b 那条坑同形状）。
    /// 收窄与检测在前端（`locales/languages.ts` 的 `normalizeLanguage` / `detectLanguage`）。
    pub language: Option<String>,
    /// 上次打开的文档路径。
    pub last_path: Option<String>,
    /// 上次的滚动位置，取值 0–1。
    pub scroll_ratio: Option<f64>,
    pub positions: std::collections::BTreeMap<String, f64>,
    /// 打开着的标签（有序），存**路径**。空 = 没有多标签（旧版本写下的会话、
    /// 或者用户把标签全关掉了）。
    ///
    /// ⚠️ 这里**不校验**每一项是不是真的存在 —— 与 `last_path` 一致，
    /// 存在性检查统一在 [`prune_missing`] 里做（`session_load` 会调它）。
    /// 在这一层读磁盘的话，`load` 就再也不是"宽容、不失败"的那一个了。
    pub tabs: Vec<String>,
    /// 用户自己加的网盘同步目录（T12e）。
    ///
    /// 默认表在 `crate::sync` 里（OneDrive / Dropbox / 坚果云 …），这一份是
    /// **用户设置**那一层。环境变量是第三个来源，它只在运行时读、不落盘 ——
    /// 环境变量跟着进程走，把它写进会话文件反而会让"这次为什么这么判"
    /// 变成一个隔了几天就说不清的问题。
    ///
    /// ⚠️ 容器上那条 `#[serde(default)]` 是**必须**的：老会话文件里没有这个键，
    /// 少了它整份 `session.json` 会反序列化失败、退化成默认值 ——
    /// 用户的主题 / 语言 / 标签会一起消失，而症状看起来像"设置全丢了"。
    pub sync_dirs: Vec<String>,
}

/// 会话文件在配置目录下的文件名。
#[must_use]
pub fn session_file(config_dir: &Path) -> PathBuf {
    config_dir.join("session.json")
}

/// 当前时间，Unix 毫秒。
///
/// 单独抽出来是为了让 [`remember`] 可以被测试 —— 直接调 `SystemTime::now()`
/// 的函数没法断言"最新的排在最前"。
#[must_use]
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

/// 读取会话。文件不存在或无法解析时返回**空白会话**。
///
/// 不可解析时会向 stderr 报一句，但不失败：下次 [`save`] 会把文件覆盖成合法内容，
/// 属于自愈，不需要用户介入。
#[must_use]
pub fn load(path: &Path) -> SessionData {
    let Ok(raw) = std::fs::read_to_string(path) else {
        // 首次启动根本没有会话文件，这是正常路径，不要报错。
        return SessionData::default();
    };

    serde_json::from_str(&raw).unwrap_or_else(|error| {
        eprintln!(
            "会话文件无法解析，按空白会话启动（{}）：{error}",
            path.display()
        );
        SessionData::default()
    })
}

/// 写入会话。
///
/// # 错误
///
/// 序列化失败或落盘失败（无权限、磁盘满、回读校验不一致）时返回错误。
/// 失败时原会话文件保持不变。
pub fn save(path: &Path, data: &SessionData) -> Result<(), SessionError> {
    if let Some(parent) = path.parent() {
        // 首次启动时配置目录还不存在。
        std::fs::create_dir_all(parent).map_err(|source| md_fs::Error::Write {
            path: parent.to_path_buf(),
            source,
        })?;
    }

    let json = serde_json::to_vec_pretty(data).map_err(SessionError::Serialize)?;
    md_fs::write_bytes(path, &json).map_err(SessionError::Write)
}

/// Move the legacy active ratio and its owner together. Keep only known paths.
pub fn activate(data: &mut SessionData, next: Option<String>) {
    let view = &mut data.view;
    if view.last_path != next {
        if let (Some(key), Some(ratio)) = (&view.last_path, view.scroll_ratio) {
            view.positions.insert(key.clone(), ratio);
        }
        view.scroll_ratio = next
            .as_ref()
            .and_then(|key| view.positions.get(key).copied());
        view.last_path = next;
    }
    view.positions.retain(|key, _| {
        data.recent.iter().any(|entry| &entry.path == key) || view.tabs.contains(key)
    });
}

/// 把 `path` 记入最近文件：去重、置顶、截断。
///
/// 重复打开同一个文件时是"移到最前"而不是"再加一条" —— 否则来回切换两个文档
/// 就会把列表刷满同一对条目。
pub fn remember(data: &mut SessionData, path: &Path, timestamp_ms: u64) {
    let key = path.to_string_lossy().into_owned();
    data.recent.retain(|entry| entry.path != key);

    let file_name = path
        .file_name()
        .map_or_else(|| key.clone(), |name| name.to_string_lossy().into_owned());

    data.recent.insert(
        0,
        RecentFile {
            path: key.clone(),
            file_name,
            opened_at: timestamp_ms,
        },
    );
    data.recent.truncate(MAX_RECENT);
    activate(data, Some(key));
}

/// 从最近文件里移除 `path`。
pub fn forget(data: &mut SessionData, path: &Path) {
    let key = path.to_string_lossy();
    data.recent.retain(|entry| entry.path != key);
    data.view.positions.remove(key.as_ref());
    if data.view.last_path.as_deref() == Some(key.as_ref()) {
        activate(data, None);
    }
}

/// 用一份新列表替换标签。
///
/// ## 为什么是一个独立的函数（而不是 `remember` 里顺手维护）
///
/// 标签列表是**全量**的（用户随时可能关掉中间一个），而 `remember` 是**增量**的
/// （打开一个文件 → 置顶一条最近记录）。混在一起的话，"关掉一个标签"这件事
/// 就没有地方表达了 —— 而它的症状很具体：**关掉的标签下次启动又回来了**。
///
/// ## 三条清洗规则
///
/// * **空路径丢掉**：它只可能来自一次失败的构造，而留着它的症状是
///   "启动时去打开一个空路径"（与 `apply_view_update` 里那条同形状）。
/// * **重复的只留第一次**：路径是标签的**身份**，重复的身份会让
///   "激活第 3 个"这种操作指到两个地方。
/// * **截断到 [`MAX_TABS`]**：会话文件是用户可以手改的，读进来一个 200 项的
///   列表不能原样进内存（TS 侧每个标签都留着一份快照）。
///   保留**前面**那些 —— 顺序就是标签栏的顺序，用户手改时也是从后面开始删。
///
/// ⚠️ 它**不动 `last_path`**。两者的关系（"活动标签就是 `last_path`"）由
/// 调用方维护：`ipc/session.rs` 的 `apply_set_tabs` 负责"新列表里真有这个路径
/// 才写它"。放在这里做的话，这个函数就得同时知道"上一份列表长什么样"。
pub fn set_tabs(data: &mut SessionData, tabs: &[String]) {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut cleaned: Vec<String> = Vec::new();

    for path in tabs {
        if path.is_empty() || !seen.insert(path.as_str()) {
            continue;
        }

        cleaned.push(path.clone());

        if cleaned.len() == MAX_TABS {
            break;
        }
    }

    data.view.tabs = cleaned;
}

/// 让自定义同步目录与 `dirs` 完全一致（全量语义，与 [`set_tabs`] 同款）。
///
/// 清理三件事，与 `set_tabs` 逐条对应：空串丢掉、重复丢掉（保首个）、
/// 超出 [`MAX_SYNC_DIRS`] 丢掉。除了 trim，**不做**别的规范化 ——
/// "`~` 要不要展开"、"大小写要不要统一"都是 `crate::sync` 判定时的事
/// （那边按路径段比较，天然不敏感），在这一层动它只会多出第二份口径。
pub fn set_sync_dirs(data: &mut SessionData, dirs: &[String]) {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut cleaned: Vec<String> = Vec::new();

    for dir in dirs {
        let trimmed = dir.trim();
        if trimmed.is_empty() || !seen.insert(trimmed) {
            continue;
        }

        cleaned.push(trimmed.to_owned());

        if cleaned.len() == MAX_SYNC_DIRS {
            break;
        }
    }

    data.view.sync_dirs = cleaned;
}

/// 丢掉已经不存在的条目。
///
/// 最近文件里挂着一串被删掉或挪走的路径是很常见的，也很恼人 ——
/// 点进去只会得到一个错误。这里只做存在性检查，不读内容。
pub fn prune_missing(data: &mut SessionData) {
    data.recent.retain(|entry| Path::new(&entry.path).is_file());

    let last_is_stale = data
        .view
        .last_path
        .as_deref()
        .is_some_and(|path| !Path::new(path).is_file());
    if last_is_stale {
        activate(data, None);
    }

    // 标签栏里挂着一串被删掉的文件**比最近文件更显眼** —— 最近文件要点开菜单
    // 才看得见，而标签栏一直在屏幕上，点一下就是一个错误。
    //
    // ⚠️ 只 `retain`，**不在这里动 `last_path`**：上面那一段已经按"文件在不在"
    // 处理过它了。而"标签被清掉"与"文件不存在"是两件事 ——
    // 这个函数只认后者（`last_path` 指向的文件还在、只是没开成标签，是合法的）。
    data.view.tabs.retain(|path| Path::new(path).is_file());
    activate(data, data.view.last_path.clone());
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;
    use md_fs::testutil::TempDir;

    fn recent_paths(data: &SessionData) -> Vec<&str> {
        data.recent
            .iter()
            .map(|entry| entry.path.as_str())
            .collect()
    }

    #[test]
    fn remember_puts_the_newest_first() {
        let mut data = SessionData::default();

        remember(&mut data, Path::new("/notes/a.md"), 1);
        remember(&mut data, Path::new("/notes/b.md"), 2);

        assert_eq!(recent_paths(&data), vec!["/notes/b.md", "/notes/a.md"]);
        assert_eq!(data.view.last_path.as_deref(), Some("/notes/b.md"));
    }

    #[test]
    fn reopening_a_file_moves_it_up_instead_of_duplicating() {
        let mut data = SessionData::default();

        remember(&mut data, Path::new("/notes/a.md"), 1);
        remember(&mut data, Path::new("/notes/b.md"), 2);
        remember(&mut data, Path::new("/notes/a.md"), 3);

        assert_eq!(
            recent_paths(&data),
            vec!["/notes/a.md", "/notes/b.md"],
            "来回切换两个文档不该把列表刷满同一对条目"
        );
        let newest = data.recent.first().expect("列表不该为空");
        assert_eq!(newest.opened_at, 3, "时间戳要更新成最近这次");
    }

    #[test]
    fn the_list_is_capped() {
        let mut data = SessionData::default();

        for index in 0..(MAX_RECENT + 5) {
            remember(
                &mut data,
                Path::new(&format!("/notes/{index}.md")),
                index as u64,
            );
        }

        assert_eq!(data.recent.len(), MAX_RECENT);
        // 最新的还在最前，最老的几条被挤掉了。
        let newest = data.recent.first().expect("列表不该为空");
        assert_eq!(newest.path, format!("/notes/{}.md", MAX_RECENT + 4));
        assert!(!recent_paths(&data).contains(&"/notes/0.md"));
    }

    #[test]
    fn forget_removes_the_entry_and_clears_last_path() {
        let mut data = SessionData::default();
        remember(&mut data, Path::new("/notes/a.md"), 1);

        forget(&mut data, Path::new("/notes/a.md"));

        assert!(data.recent.is_empty());
        assert_eq!(data.view.last_path, None);
    }

    #[test]
    fn forget_keeps_other_entries_intact() {
        let mut data = SessionData::default();
        remember(&mut data, Path::new("/notes/a.md"), 1);
        remember(&mut data, Path::new("/notes/b.md"), 2);

        forget(&mut data, Path::new("/notes/a.md"));

        assert_eq!(recent_paths(&data), vec!["/notes/b.md"]);
        assert_eq!(data.view.last_path.as_deref(), Some("/notes/b.md"));
    }

    #[test]
    fn loading_a_missing_file_yields_an_empty_session() {
        let dir = TempDir::new("session-missing");
        let data = load(&dir.path().join("nope.json"));

        assert_eq!(data, SessionData::default());
    }

    #[test]
    fn loading_a_corrupt_file_yields_an_empty_session_instead_of_failing() {
        // 会话坏掉不该阻止应用启动 —— 这条是刻意的设计，不是疏漏。
        let dir = TempDir::new("session-corrupt");
        let path = dir.path().join("session.json");
        std::fs::write(&path, b"{ this is not json").unwrap();

        assert_eq!(load(&path), SessionData::default());
    }

    #[test]
    fn a_partial_file_falls_back_to_defaults_per_field() {
        // 老版本写下的会话可能缺字段；serde 的 `default` 让缺失字段取默认值，
        // 而不是整个会话作废。
        let dir = TempDir::new("session-partial");
        let path = dir.path().join("session.json");
        std::fs::write(&path, br#"{"view":{"theme":"dark"}}"#).unwrap();

        let data = load(&path);
        assert_eq!(data.view.theme.as_deref(), Some("dark"));
        assert!(data.recent.is_empty());
        assert_eq!(data.view.font_scale, None);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = TempDir::new("session-roundtrip");
        let path = dir.path().join("session.json");

        let mut data = SessionData::default();
        remember(&mut data, Path::new("/notes/a.md"), 7);
        data.view.theme = Some("dark".to_owned());
        data.view.font_scale = Some(1.15);
        data.view.mode = Some("source".to_owned());
        data.view.scroll_ratio = Some(0.42);
        data.view.tabs = vec!["/notes/a.md".to_owned(), "/notes/b.md".to_owned()];

        save(&path, &data).unwrap();
        assert_eq!(load(&path), data);
    }

    #[test]
    fn save_then_load_round_trips_the_language() {
        // T12d2：语言与主题 / 版式 / 三态同一档 —— 它是一份**全局**偏好，
        // 所以必须能原样过一遍磁盘。少了它，用户的英文界面会在下次启动时变回中文。
        let dir = TempDir::new("session-roundtrip-language");
        let path = dir.path().join("session.json");

        let mut data = SessionData::default();
        data.view.language = Some("en-US".to_owned());

        save(&path, &data).unwrap();
        assert_eq!(
            load(&path).view.language.as_deref(),
            Some("en-US"),
            "语言要能原样存下来、原样读回来"
        );

        // ⚠️ 反面：**没有**这一项的老会话读进来必须是 `None`，
        // 而不是被 serde 编一个默认值 —— 那正是"用户的英文悄悄变回中文"的同一形状。
        let old = dir.path().join("old.json");
        std::fs::write(&old, br#"{"recent":[],"view":{"theme":"dark"}}"#).unwrap();
        assert_eq!(
            load(&old).view.language,
            None,
            "老会话没有这一项 = 会话说不出它说了什么"
        );
    }

    #[test]
    fn a_session_written_before_the_three_modes_existed_still_loads() {
        // T9b 之前写下的会话里没有 `mode` 这一项。它必须照旧读得进来、
        // 且这一项是 `None`（= "没记录过"）—— 而**不是**被塞一个默认档。
        //
        // 为什么这个区别要紧：TS 侧拿到 `None` 会退回**首屏缓存**里的那一档，
        // 而缓存里有用户上次选的态。要是这里替它编一个 `"read"`，
        // 用户明明在用编辑态，升级一次就被悄悄打回阅读态了。
        let dir = TempDir::new("session-no-mode");
        let path = dir.path().join("session.json");
        std::fs::write(
            &path,
            br#"{"recent":[],"view":{"theme":"dark","fontScale":1.25}}"#,
        )
        .unwrap();

        let data = load(&path);

        assert_eq!(data.view.theme.as_deref(), Some("dark"));
        assert_eq!(
            data.view.mode, None,
            "缺字段必须是 None，不能替它编一个默认档"
        );
    }

    #[test]
    fn save_creates_the_config_directory() {
        // 首次启动时配置目录还不存在，保存必须自己把它建出来。
        let dir = TempDir::new("session-mkdir");
        let path = dir
            .path()
            .join("nested")
            .join("deeper")
            .join("session.json");

        save(&path, &SessionData::default()).unwrap();

        assert!(path.is_file());
    }

    #[test]
    fn save_leaves_the_previous_file_untouched_on_failure() {
        let dir = TempDir::new("session-savefail");
        let path = dir.path().join("session.json");
        save(&path, &SessionData::default()).unwrap();
        let before = std::fs::read(&path).unwrap();

        // 把一个普通文件当成目录用，创建父目录必然失败。
        let blocked = dir.path().join("session.json").join("inner.json");
        assert!(save(&blocked, &SessionData::default()).is_err());

        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn prune_drops_files_that_no_longer_exist() {
        let dir = TempDir::new("session-prune");
        let alive = dir.path().join("alive.md");
        std::fs::write(&alive, b"# hi\n").unwrap();

        let mut data = SessionData::default();
        remember(&mut data, &alive, 1);
        remember(&mut data, &dir.path().join("gone.md"), 2);

        prune_missing(&mut data);

        assert_eq!(recent_paths(&data), vec![alive.to_string_lossy()]);
    }

    #[test]
    fn prune_clears_last_path_when_that_file_is_gone() {
        let dir = TempDir::new("session-prune-last");
        let mut data = SessionData::default();
        remember(&mut data, &dir.path().join("gone.md"), 1);

        prune_missing(&mut data);

        assert!(data.recent.is_empty());
        assert_eq!(data.view.last_path, None);
    }

    // ── 标签列表（T9d 第三批）────────────────────────────────────────────

    /// 一串路径，方便造列表。
    fn paths(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    #[test]
    fn set_tabs_drops_empty_paths() {
        // 空串只可能来自一次失败的构造。留着它的症状与 `apply_view_update`
        // 里那条一模一样：启动时去打开一个空路径。
        let mut data = SessionData::default();

        set_tabs(&mut data, &paths(&["/a.md", "", "/b.md"]));

        assert_eq!(data.view.tabs, paths(&["/a.md", "/b.md"]));
    }

    #[test]
    fn set_tabs_keeps_the_first_of_duplicates_and_the_order() {
        // 路径是标签的**身份**。重复的身份会让"激活第 3 个"这种操作指到两个地方。
        // ⚠️ 断言里把顺序也写死：用 `HashSet` 收集再倒出来会丢掉顺序，
        // 而"标签栏的顺序每次启动都不一样"没有任何报错。
        let mut data = SessionData::default();

        set_tabs(&mut data, &paths(&["/b.md", "/a.md", "/b.md", "/c.md"]));

        assert_eq!(data.view.tabs, paths(&["/b.md", "/a.md", "/c.md"]));
    }

    #[test]
    fn set_tabs_is_capped_and_keeps_the_leading_ones() {
        // 会话文件是用户可以手改的，读进来一个 200 项的列表不能原样进内存
        // （TS 侧每个标签都留着一份快照）。保留**前面**那些 —— 顺序就是标签栏的顺序。
        let many: Vec<String> = (0..20).map(|index| format!("/notes/{index}.md")).collect();

        let mut data = SessionData::default();
        set_tabs(&mut data, &many);

        assert_eq!(data.view.tabs.len(), 12, "上限就是 12，另写死一次");
        assert_eq!(
            data.view.tabs.first().map(String::as_str),
            Some("/notes/0.md")
        );
        assert_eq!(
            data.view.tabs.get(11).map(String::as_str),
            Some("/notes/11.md")
        );
    }

    #[test]
    fn set_tabs_leaves_last_path_alone() {
        // ⚠️ 这一条钉的是**职责边界**：`set_tabs` 只管列表，"活动标签就是
        // `last_path`"那条关系由 `ipc/session.rs` 的 `apply_set_tabs` 维护。
        // 写在这里的话，这个函数就得同时知道"上一份列表长什么样"。
        let mut data = SessionData::default();
        data.view.last_path = Some("/old.md".to_owned());

        set_tabs(&mut data, &paths(&["/a.md"]));

        assert_eq!(data.view.last_path.as_deref(), Some("/old.md"));
    }

    #[test]
    fn set_tabs_with_an_empty_list_really_clears_them() {
        // 用户把标签全关掉了。不清空的话，**下次启动它们全回来** ——
        // 而用户会以为"关标签这个操作没生效"。
        let mut data = SessionData::default();
        set_tabs(&mut data, &paths(&["/a.md", "/b.md"]));

        set_tabs(&mut data, &[]);

        assert!(data.view.tabs.is_empty());
    }

    #[test]
    fn set_tabs_replaces_rather_than_merges() {
        // 关掉中间一个标签：新列表就是新的，不该与旧的合并。
        let mut data = SessionData::default();
        set_tabs(&mut data, &paths(&["/a.md", "/b.md", "/c.md"]));

        set_tabs(&mut data, &paths(&["/a.md", "/c.md"]));

        assert_eq!(data.view.tabs, paths(&["/a.md", "/c.md"]));
    }

    #[test]
    fn prune_drops_tabs_that_no_longer_exist() {
        // 标签栏比最近文件更显眼：最近文件要点开菜单才看得见，标签栏一直在屏幕上。
        let dir = TempDir::new("session-prune-tabs");
        let alive = dir.path().join("alive.md");
        std::fs::write(&alive, b"# hi\n").unwrap();
        let alive = alive.to_string_lossy().into_owned();

        let mut data = SessionData::default();
        set_tabs(
            &mut data,
            &[
                alive.clone(),
                dir.path().join("gone.md").to_string_lossy().into_owned(),
            ],
        );

        prune_missing(&mut data);

        assert_eq!(data.view.tabs, vec![alive]);
    }

    #[test]
    fn prune_keeps_last_path_when_the_file_is_alive_but_not_a_tab() {
        // "标签被清掉"与"文件不存在"是两件事。`last_path` 指向的文件还在、
        // 只是没开成标签 —— 那是合法的（TS 侧会退回去激活第一个标签）。
        let dir = TempDir::new("session-prune-orphan");
        let alive = dir.path().join("alive.md");
        std::fs::write(&alive, b"# hi\n").unwrap();

        let mut data = SessionData::default();
        data.view.last_path = Some(alive.to_string_lossy().into_owned());

        prune_missing(&mut data);

        assert_eq!(
            data.view.last_path,
            Some(alive.to_string_lossy().into_owned())
        );
        assert!(data.view.tabs.is_empty());
    }

    #[test]
    fn a_session_written_before_tabs_existed_still_loads() {
        // T9d 第三批之前写下的会话里没有 `tabs` 这一项。它必须照旧读得进来，
        // 且这一项是**空列表**（= "没有多标签"）—— 而不是让整个会话作废。
        //
        // 为什么这个区别要紧：空列表会让 TS 侧走"单标签"那条老路
        // （打开 `lastPath` 一个标签）；整个会话作废则会把用户的主题、
        // 字号、阅读位置一起丢掉。
        let dir = TempDir::new("session-no-tabs");
        let path = dir.path().join("session.json");
        std::fs::write(
            &path,
            br#"{"recent":[],"view":{"theme":"dark","lastPath":"/a.md"}}"#,
        )
        .unwrap();

        let data = load(&path);

        assert_eq!(data.view.theme.as_deref(), Some("dark"));
        assert_eq!(data.view.last_path.as_deref(), Some("/a.md"));
        assert!(data.view.tabs.is_empty(), "缺字段 = 空列表");
    }

    // ── 自定义同步目录（T12e） ──────────────────────────────────────────

    #[test]
    fn save_then_load_round_trips_the_sync_dirs() {
        // 规则 28 要的第一条：**新加的持久化字段要自带 roundtrip**。
        // 少了它，一个给它加了 `#[serde(skip)]` 的实现也全绿。
        let dir = TempDir::new("session-sync-dirs-roundtrip");
        let file = dir.path().join("session.json");

        let mut data = SessionData::default();
        set_sync_dirs(&mut data, &paths(&["/data/cloud", "D:\\Team Cloud"]));
        save(&file, &data).unwrap();

        let loaded = load(&file);
        assert_eq!(
            loaded.view.sync_dirs,
            paths(&["/data/cloud", "D:\\Team Cloud"])
        );
    }

    #[test]
    fn an_old_session_file_without_the_key_still_loads() {
        // 老会话文件里没有 `syncDirs`。少了容器上那条 `serde(default)`，
        // 整份文件会反序列化失败 ⇒ **主题、语言、标签一起消失**。
        // 这条用例钉的就是"升级不会让用户的设置全丢"。
        let dir = TempDir::new("session-sync-dirs-legacy");
        let file = dir.path().join("session.json");
        std::fs::write(
            &file,
            br#"{"recent":[],"view":{"theme":"dark","language":"en-US"}}"#,
        )
        .unwrap();

        let loaded = load(&file);

        assert_eq!(loaded.view.theme.as_deref(), Some("dark"));
        assert_eq!(loaded.view.language.as_deref(), Some("en-US"));
        assert!(loaded.view.sync_dirs.is_empty());
    }

    #[test]
    fn set_sync_dirs_drops_empty_and_duplicate_entries() {
        let mut data = SessionData::default();

        set_sync_dirs(&mut data, &paths(&["", "  ", "/a", "/a", " /b "]));
        assert_eq!(data.view.sync_dirs, paths(&["/a", "/b"]));

        set_sync_dirs(&mut data, &paths(&["/c"]));
        assert_eq!(data.view.sync_dirs, paths(&["/c"]));
    }

    #[test]
    fn set_sync_dirs_with_an_empty_list_really_clears_them() {
        let mut data = SessionData::default();
        set_sync_dirs(&mut data, &paths(&["/a", "/b"]));

        set_sync_dirs(&mut data, &[]);

        assert!(data.view.sync_dirs.is_empty());
    }

    #[test]
    fn set_sync_dirs_is_capped_and_keeps_the_leading_ones() {
        let many: Vec<String> = (0..(MAX_SYNC_DIRS + 5)).map(|i| format!("/d{i}")).collect();

        let mut data = SessionData::default();
        set_sync_dirs(&mut data, &many);

        assert_eq!(data.view.sync_dirs.len(), MAX_SYNC_DIRS);
        assert_eq!(data.view.sync_dirs.first().map(String::as_str), Some("/d0"));
    }

    #[test]
    fn set_sync_dirs_replaces_rather_than_merges() {
        let mut data = SessionData::default();
        set_sync_dirs(&mut data, &paths(&["/a", "/b"]));

        set_sync_dirs(&mut data, &paths(&["/c"]));

        assert_eq!(data.view.sync_dirs, paths(&["/c"]));
    }
}
