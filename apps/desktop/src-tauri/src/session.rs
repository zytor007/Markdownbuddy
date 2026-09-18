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

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::SessionError;

/// 最近文件列表的长度上限。
///
/// 12 是"够用"与"永远刷不到底"之间的一个折中：再长也没人会往下翻，
/// 而每多一条就多一次启动时的存在性检查。
pub const MAX_RECENT: usize = 12;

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
/// ## 为什么这里**没有**多标签（`tabs`）字段
///
/// T9d 要做多标签，而"一次把会话结构设计好"的直觉会让人现在就把字段加上。
/// **不加**，理由是 T8d 刚踩过同一个坑：那时 `chart` 块插件声明了 `isHeavy: true`
/// 却**没有任何生产者**（没人挂它），于是它看起来像"已经做了一半"，
/// 而真相是一行死代码 —— 最后是摘掉它才了事。
///
/// 会话字段更麻烦：它会被**写进用户磁盘**。一个没人读也没人写的 `tabs`，
/// 下一个人得先花时间确认"多标签到底做到哪一步了"。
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
    /// 上次打开的文档路径。
    pub last_path: Option<String>,
    /// 上次的滚动位置，取值 0–1。
    pub scroll_ratio: Option<f64>,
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
    data.view.last_path = Some(key);
}

/// 从最近文件里移除 `path`。
pub fn forget(data: &mut SessionData, path: &Path) {
    let key = path.to_string_lossy();
    data.recent.retain(|entry| entry.path != key);
    if data.view.last_path.as_deref() == Some(key.as_ref()) {
        data.view.last_path = None;
    }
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
        data.view.last_path = None;
    }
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

        save(&path, &data).unwrap();
        assert_eq!(load(&path), data);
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
}
