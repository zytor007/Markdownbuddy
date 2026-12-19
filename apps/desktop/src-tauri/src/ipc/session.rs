//! 会话命令。
//!
//! 这一层只负责两件事：**找到会话文件在哪**、**把错误码翻译出去**。
//! 读写与"最近文件怎么排序"的规则全在 [`crate::session`] 里 —— 那边不依赖
//! Tauri，所以可以被普通单测覆盖。

// `Option<Option<T>>` 在这里是**必要的**，不是没想清楚：
//
// 主题有"跟随系统"这一档，而它的表示就是"没有值"。于是 `theme` 字段有
// 三种状态 —— 不传（这次不改主题）/ 传 null（切到跟随系统）/ 传字符串（切到
// 某个主题）。`Option<T>` 只有两态，表达不了前两种的区别。
//
// 用一个自定义枚举也能表达，但那会同时引入一个"如何序列化它"的新问题：
// 前端要写 `{"kind":"clear"}` 这种噪音，而 `null` 是 JS 里最自然的写法。
#![allow(clippy::option_option)]

use std::path::PathBuf;

use serde::Deserialize;
use tauri::{AppHandle, Manager as _};

use crate::error::IpcError;
use crate::session::{self, SessionData};

/// 视图设置的增量更新。
///
/// 全部字段可选：前端只会改其中一两项（比如只调了字号），
/// 用 `Option` 表示"这一项不动"，而不是"设成空"。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewUpdate {
    /// `light` / `dark`；显式传 `null` 表示跟随系统。
    #[serde(default, deserialize_with = "double_option")]
    pub theme: Option<Option<String>>,
    /// 字号缩放倍数。
    #[serde(default)]
    pub font_scale: Option<f32>,
    /// 编辑态三档：`read` / `edit` / `source`。
    ///
    /// 与 `theme` 不同，这里**没有**"清空"这一档：三态每一档都是有值的
    /// （不像主题的"跟随系统"要靠"没有值"来表达），所以普通 `Option` 就够。
    #[serde(default)]
    pub mode: Option<String>,
    /// 界面语言：`zh-CN` / `en-US`。
    ///
    /// ⚠️ 与 `mode` 同一档：每一门语言都是有值的，所以没有"清空"
    /// 这一档（不像主题的"跟随系统"要靠"没有值"来表达）。
    #[serde(default)]
    pub language: Option<String>,
    /// 滚动位置，0–1。
    #[serde(default)]
    pub scroll_ratio: Option<f64>,
    /// 用户自己加的网盘同步目录（T12e）。
    ///
    /// 三态与 `theme` / `mode` 同款：`None` = "这次不动它"。
    /// 传**空数组**是合法值，含义是"清空"—— 两者必须分得开，
    /// 否则用户清空之后一改主题又会把旧清单带回来。
    #[serde(default)]
    pub sync_dirs: Option<Vec<String>>,
}

/// 区分"没传这个字段"与"传了 null"。
///
/// 主题有"跟随系统"这一档，它的表示就是"没有值"。所以对 `theme` 而言
/// `null` 是**有意义的数据**，不能和"这次不改主题"混成同一个 `None`。
/// `serde` 默认做不到这个区分（两者都解析成 `None`），于是用一层
/// `Option<Option<T>>` + 自定义反序列化把它掰开。
fn double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

/// 会话文件的路径：应用配置目录下。
fn session_path(app: &AppHandle) -> Result<PathBuf, IpcError> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| IpcError::new("session_unavailable", error.to_string()))?;
    Ok(session::session_file(&directory))
}

/// 读会话。
///
/// 首次启动返回**空白会话**，这不是错误 —— 前端拿到空列表就该显示"还没有
/// 最近文件"，而不是一个报错。
#[tauri::command]
pub fn session_load(app: AppHandle) -> Result<SessionData, IpcError> {
    let path = session_path(&app)?;
    let mut data = session::load(&path);
    // 顺手清掉已经被删掉或挪走的条目，免得最近文件里挂着一串点了就报错的死链。
    session::prune_missing(&mut data);
    #[cfg(target_os = "macos")]
    if let Some(tag) = &data.view.language {
        crate::macos::sync_language(&app, tag);
    }
    Ok(data)
}

/// 记住一个刚打开的文件，并把它置顶。
#[tauri::command]
pub fn session_remember(app: AppHandle, path: String) -> Result<SessionData, IpcError> {
    let file = session_path(&app)?;
    let mut data = session::load(&file);

    session::remember(&mut data, std::path::Path::new(&path), session::now_ms());
    session::save(&file, &data)?;

    Ok(data)
}

/// 从最近文件里移除一项。
#[tauri::command]
pub fn session_forget(app: AppHandle, path: String) -> Result<SessionData, IpcError> {
    let file = session_path(&app)?;
    let mut data = session::load(&file);

    session::forget(&mut data, std::path::Path::new(&path));
    session::save(&file, &data)?;

    Ok(data)
}

/// 用一份新列表替换标签（T9d 第三批）。
///
/// `active` 是**关掉这个标签之后该显示哪一个**。传 `None` 表示"这次不动活动标签" ——
/// 用户关掉一个后台标签时正是这个情形（`shell/tabs.ts` 的 `closeTab` 会算出
/// `null` 还是原来那个）。
#[tauri::command]
pub fn session_set_tabs(
    app: AppHandle,
    tabs: Vec<String>,
    active: Option<String>,
) -> Result<SessionData, IpcError> {
    let file = session_path(&app)?;
    let mut data = session::load(&file);

    apply_set_tabs(&mut data, &tabs, active.as_deref());

    session::save(&file, &data)?;

    Ok(data)
}

/// 保存视图设置（主题、字号、滚动位置）。
///
/// `path` 传空字符串表示"没有打开的文档"，此时只更新与文档无关的设置 ——
/// 用户在空窗口里调字号也该被记住。
#[tauri::command]
pub fn session_save_view(
    app: AppHandle,
    path: String,
    update: ViewUpdate,
) -> Result<SessionData, IpcError> {
    let file = session_path(&app)?;
    let mut data = session::load(&file);

    #[cfg(target_os = "macos")]
    if let Some(tag) = &update.language {
        crate::macos::sync_language(&app, tag);
    }
    apply_view_update(&mut data, &path, &update);

    session::save(&file, &data)?;

    Ok(data)
}

/// 把一次视图更新并进会话数据。
///
/// ## 为什么从命令里抽出来
///
/// `session_save_view` 要 `AppHandle` 才能拿到配置目录，所以它自己没法进单测 ——
/// 而"哪些字段该动、哪些不该动"这段判断一直没被覆盖。它正好是**写错了不会有任何
/// 症状**的那一类：
///
/// * `path` 为空串表示"当前没有打开的文档"（用户在空窗口里调字号）。
///   此时**绝不能**把 `last_path` 写成 `Some("")` —— 下次启动会去打开一个空路径。
///   也**不能**因为没文档就顺手不记字号，那正是这条分支存在的理由。
/// * `scroll_ratio` 描述的是"在**某一份**文档里看到哪儿"，只在有文档时才有意义。
/// * `theme` / `font_scale` / `mode` 与文档无关，有没有文档都要落下去。
///
/// 抽出来之后这三条都能被单测与突变验证守住；命令自己只剩
/// "读文件 → 合并 → 写文件"三步。
fn apply_view_update(data: &mut SessionData, path: &str, update: &ViewUpdate) {
    if let Some(theme) = &update.theme {
        // `Some(None)` 是**有意义的数据**（"跟随系统"），必须真的写下去；
        // 见 [`ViewUpdate::theme`] 上关于三态的说明。
        data.view.theme.clone_from(theme);
    }
    if let Some(scale) = update.font_scale {
        data.view.font_scale = Some(scale);
    }
    if let Some(mode) = &update.mode {
        // ⚠️ 三态是**全局**的（不按文档记），所以它必须写在下面那个早返回**之前** ——
        // 写在后面的话，"在空窗口里切到源码态再关掉应用"这一档就丢了，
        // 而症状是"下次启动又回到阅读态"，没有任何报错。
        //
        // 形状与 `font_scale` 同一档（`Option<String>` 而不是 `Option<Option<String>>`）：
        // 三态每一档都是有值的，没有"清空"这一档需要表达，所以 `None` 就是"这次不动"。
        data.view.mode = Some(mode.clone());
    }
    if let Some(language) = &update.language {
        // ⚠️ 语言与三态同一档：**全局**的，所以它必须写在下面那
        // "空路径就返回"**之前** —— 写在后面的话，"在空窗口里
        // 把界面切成英文再关掉"不会被记下，而症状是
        // "下次启动又变回中文"，没有任何报错。
        //
        // 与 `font_scale` / `mode` 同一形状（`Option<String>`）：没有"清空"这一档。
        data.view.language = Some(language.clone());
    }

    // 空路径 = 没有打开的文档。只更新与文档无关的设置，到此为止。
    if let Some(dirs) = &update.sync_dirs {
        // 与 `theme` / `mode` / `language` 的区别：这里**不做** `Option<Option<_>>`。
        // 理由是没有"把这一格恢复成未设置"这个用户动作 —— 清空就是空数组，
        // 它本身是一个明确的值。多包一层只会让前端多写一种情形。
        crate::session::set_sync_dirs(data, dirs);
    }

    if path.is_empty() {
        return;
    }

    session::activate(data, Some(path.to_owned()));

    if let Some(ratio) = update.scroll_ratio {
        // 存进 JSON 之前先夹到 0–1：越界值会让下次启动的滚动恢复算出一个荒唐的位置。
        //
        // 但 `f64::clamp` **不处理 NaN** —— NaN 与两侧比较都为 false，于是原样返回。
        // 而非有限值序列化出去会变成 `null`，读回来等价于"从没记录过"，也就是把用户
        // 上一次的滚动位置静默抹掉。（`is_finite()` 对 NaN 与 ±∞ 都是 false，
        // 所以这里三者一律**不接收、保留原值** —— 比"夹到边界"诚实得多：
        // 无穷大的滚动位置没有任何合理解释，编一个 1.0 出来只是让它看起来像真的。）
        if ratio.is_finite() {
            let ratio = ratio.clamp(0.0, 1.0);
            data.view.scroll_ratio = Some(ratio);
            data.view.positions.insert(path.to_owned(), ratio);
        }
    }
}

/// 把一次"标签列表变了"并进会话数据。
///
/// ## 为什么抽出来
///
/// 与 [`apply_view_update`] 同一条理由：命令本身要 `AppHandle` 才能拿到配置目录，
/// 于是"哪些字段该动"那段判断一直没被覆盖。而这里有一条**写错了没有任何症状**的
/// 规则 —— `active` 只在该路径**真的在（清洗后的）列表里**时才写进 `last_path`。
///
/// 不判的话，一次带竞态的调用（前端刚关掉一个标签，而 `active` 还是旧的）会把
/// `last_path` 写成一个**不在标签栏里**的路径。下次启动时标签栏恢复的是另一批文件、
/// 正文却显示着这个孤儿路径 —— 用户看到的是"标签栏和正文对不上"，
/// 而两个值单看都"像是对的"。
///
/// 还有一条更坏的后果：那个路径可能是个**已经被关掉的文件**，而 `prune_missing`
/// 要等到下一次启动才把它清掉 —— 中间那一次启动是错的。
fn apply_set_tabs(data: &mut SessionData, tabs: &[String], active: Option<&str>) {
    session::set_tabs(data, tabs);

    // 标签全关掉了 = "没有打开的文档"。`last_path` 必须**跟着清** ——
    // 不清的话，用户关掉所有标签、下次启动却又自己打开了一个文件，
    // 而他会以为"关标签这个操作没生效"（症状与 `set_tabs([])` 不清列表同一个）。
    //
    // ⚠️ 这一支只会在"用户真的把标签关光了"时走到：旧版本写下的会话
    // （`tabs` 为空、`last_path` 有值）**不会**调这个命令 —— TS 侧的 `bootstrap`
    // 在那条路上走的是"打开 `lastPath` 那一个标签"，而那次调用带的是非空列表。
    if data.view.tabs.is_empty() {
        session::activate(data, None);
        return;
    }

    // `None` = "这次不动活动标签"（用户关掉的是一个后台标签）。
    let Some(path) = active else {
        return;
    };

    // ⚠️ 判据用**清洗之后**的列表（`set_tabs` 会丢掉空路径与重复项），
    // 不是传进来的那一份 —— 传进来的可能含空串，而空串永远不会在清洗后的列表里。
    if data.view.tabs.iter().any(|entry| entry == path) {
        session::activate(data, Some(path.to_owned()));
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

    #[test]
    fn reading_position_belongs_to_its_file_even_after_closing_all_tabs() {
        let mut data = SessionData::default();
        session::remember(&mut data, "/b.md".as_ref(), 1);
        apply_view_update(&mut data, "/b.md", &parse(r#"{"scrollRatio":0.788}"#));
        session::remember(&mut data, "/a.md".as_ref(), 2);
        assert_eq!(data.view.scroll_ratio, None);
        apply_view_update(&mut data, "/a.md", &parse(r#"{"scrollRatio":1.0}"#));
        apply_set_tabs(&mut data, &[], None);
        assert_eq!(data.view.scroll_ratio, None);
        session::remember(&mut data, "/b.md".as_ref(), 3);
        assert_eq!(data.view.scroll_ratio, Some(0.788));
        session::remember(&mut data, "/new.md".as_ref(), 4);
        assert_eq!(data.view.scroll_ratio, None);
    }

    fn parse(json: &str) -> ViewUpdate {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn the_theme_field_has_three_states_not_two() {
        // 这一条看起来在测 serde，其实测的是一个产品决定："跟随系统"在协议里
        // 长什么样。用 `Option<String>` 的话，`{"theme":null}` 会被解析成
        // "这次不改主题"，于是用户点了"跟随系统"却什么都没发生 ——
        // 而且没有报错、没有日志，只是那个选项看起来不管用。
        assert_eq!(parse(r#"{"fontScale":1.2}"#).theme, None);
        assert_eq!(parse(r#"{"theme":null}"#).theme, Some(None));
        assert_eq!(
            parse(r#"{"theme":"dark"}"#).theme,
            Some(Some("dark".to_owned()))
        );
    }

    #[test]
    fn a_view_update_only_carries_the_fields_the_user_touched() {
        let only_theme = parse(r#"{"theme":"light"}"#);

        // 没传 = 不动。若这里退化成 `Some(默认值)`，"只改主题"会把用户的
        // 字号和滚动位置一起重置。
        assert_eq!(only_theme.font_scale, None);
        assert_eq!(only_theme.mode, None);
        assert_eq!(only_theme.scroll_ratio, None);

        let only_scale = parse(r#"{"fontScale":1.4}"#);
        assert_eq!(only_scale.theme, None);
        assert_eq!(only_scale.mode, None);
        assert_eq!(only_scale.font_scale, Some(1.4));
    }

    #[test]
    fn an_unknown_field_is_silently_ignored_which_is_a_trade_off() {
        // 三个字段全是可选的，而 serde 默认**忽略**未知字段 —— 于是
        // `{"font_scale":1.2}`（前端把驼峰写成了蛇形）会被解析成
        // "这次什么都没改"：不报错、不落库、没有日志。
        // 症状是"按了 + 号，下次启动字号却没变"。
        //
        // 这条用例不是在认可这个行为，而是把它**钉在这里**。哪天要改成
        // `deny_unknown_fields`（让拼写错误当场炸掉 —— 本仓库在别处一贯更
        // 偏好"响的失败"，见 error.rs 里把两种失败分成两个码那一段），
        // 这条会红，改的人就会被迫看见上面这段权衡。
        let snake_case = parse(r#"{"font_scale":1.2}"#);

        assert_eq!(snake_case.font_scale, None);
        assert_eq!(snake_case.theme, None);
        assert_eq!(snake_case.scroll_ratio, None);
    }

    // ── 合并规则（`apply_view_update`）─────────────────────────────────────
    //
    // 这一组测的是"一次视图更新到底动了哪几项"。它比上面那几条 deserialize
    // 的用例重要得多：解析错了会在协议边界上炸，而合并错了**只是少记一样东西**，
    // 唯一的症状是"下次启动又回到默认了"。

    /// 一份"上次的"会话，用来分辨"这一项动了"和"这一项没动"。
    ///
    /// ⚠️ 每一项都要给一个**与默认值不同**的值（`theme` 是 dark 不是 light、
    /// `mode` 是 edit 不是 read、`fontScale` 是 1.25 不是 1.0）——
    /// 否则"没动"与"被重置成默认值"在断言里长得一模一样。
    fn previous() -> SessionData {
        serde_json::from_str(
            r#"{
                "recent": [],
                "view": {
                    "theme": "dark",
                    "fontScale": 1.25,
                    "mode": "edit",
                    "lastPath": "/prev.md",
                    "scrollRatio": 0.5
                }
            }"#,
        )
        .unwrap()
    }

    fn merge(path: &str, json: &str) -> SessionData {
        let mut data = previous();
        apply_view_update(&mut data, path, &parse(json));
        data
    }

    #[test]
    fn an_empty_path_never_becomes_last_path() {
        // 空串是"没有打开的文档"的哨兵。写成 `Some("")` 的话，下次启动会去
        // 打开一个空路径 —— 错误信息还长得像"文件不存在"，查起来毫无线索。
        let data = merge("", r#"{"theme":"light"}"#);

        assert_eq!(data.view.last_path, Some("/prev.md".to_owned()));
        // 但主题照样要落下去：这几项与文档无关。
        assert_eq!(data.view.theme, Some("light".to_owned()));
    }

    #[test]
    fn without_a_document_the_font_scale_is_still_remembered() {
        // 用户打开应用、什么都没开、把字号调大然后关掉。下次启动字号必须还是大的。
        // 这条分支存在的全部理由就是这个场景。
        let data = merge("", r#"{"fontScale":1.4}"#);

        assert_eq!(data.view.font_scale, Some(1.4));
        assert_eq!(data.view.last_path, Some("/prev.md".to_owned()));
    }

    #[test]
    fn without_a_document_the_mode_is_still_remembered() {
        // 三态是**全局**的（不按文档记），所以它与 `theme` / `fontScale` 同一档：
        // 在空窗口里切到源码态、关掉、再打开，必须还在源码态。
        //
        // ⚠️ 这一条是**唯一**能发现"mode 被写在了早返回之后"的判据 ——
        // 那种写法的症状是"没有打开文档时切态不生效"，而**有**文档时一切正常，
        // 所以真机上很难注意到。
        let data = merge("", r#"{"mode":"source"}"#);

        assert_eq!(data.view.mode, Some("source".to_owned()));
        assert_eq!(
            data.view.last_path,
            Some("/prev.md".to_owned()),
            "空路径不该动 last_path"
        );
    }

    #[test]
    fn without_a_document_the_language_is_still_remembered() {
        // 语言与三态同一档：**全局**的，所以它必须落在下面那个空路径早返回**之前**。
        //
        // ⚠️ 这一条与该分支存在的全部理由一致：用户在空窗口里把界面切成英文、
        // 关掉、重新打开 —— 必须还是英文。写在早返回之后的话，症状是
        // "没打开文档时切语言不生效"，而真机上很少有人会那样操作。
        let data = merge("", r#"{"language":"en-US"}"#);

        assert_eq!(data.view.language, Some("en-US".to_owned()));
        assert_eq!(
            data.view.last_path,
            Some("/prev.md".to_owned()),
            "空路径不该动 last_path"
        );
    }

    #[test]
    fn without_a_document_a_scroll_ratio_is_ignored() {
        // 没有文档时前端仍然会报一个进度（空窗口短于一屏时它报 1）。那个数字
        // 不属于任何文件，收下来只会污染"上次看到哪儿"。
        let data = merge("", r#"{"scrollRatio":0.9}"#);

        assert_eq!(data.view.scroll_ratio, Some(0.5));
    }

    #[test]
    fn with_a_document_both_the_path_and_the_ratio_are_stored() {
        let data = merge("/a.md", r#"{"scrollRatio":0.42}"#);

        assert_eq!(data.view.last_path, Some("/a.md".to_owned()));
        assert_eq!(data.view.scroll_ratio, Some(0.42));
    }

    #[test]
    fn a_partial_update_leaves_the_other_fields_alone() {
        // 只改主题不应该顺手把字号和滚动位置重置掉 —— 那会让用户"每换一次主题
        // 就丢一次阅读位置"。路径没传时 last_path 却要更新：它来自参数而不是 update。
        let data = merge("/prev.md", r#"{"theme":"light"}"#);

        assert_eq!(data.view.theme, Some("light".to_owned()));
        assert_eq!(data.view.font_scale, Some(1.25), "字号不该被顺手重置");
        assert_eq!(
            data.view.mode,
            Some("edit".to_owned()),
            "三态不该被顺手重置"
        );
        assert_eq!(data.view.scroll_ratio, Some(0.5), "滚动位置不该被顺手重置");
        assert_eq!(data.view.last_path, Some("/prev.md".to_owned()));
    }

    #[test]
    fn an_explicit_null_theme_really_overwrites() {
        // `{"theme":null}` = 用户点了"跟随系统"。它必须把原来的 `"dark"` 抹掉 ——
        // 抹成 `None` 而不是"这次不改"。deserialize 那半边有对应用例，这里是落库那半边。
        let data = merge("/a.md", r#"{"theme":null}"#);

        assert_eq!(data.view.theme, None);
    }

    #[test]
    fn the_scroll_ratio_is_clamped_into_zero_to_one() {
        // 越界值会让下次启动算出一个荒唐的滚动位置（比如滚到文档外面）。
        assert_eq!(
            merge("/a.md", r#"{"scrollRatio":3.0}"#).view.scroll_ratio,
            Some(1.0)
        );
        assert_eq!(
            merge("/a.md", r#"{"scrollRatio":-0.5}"#).view.scroll_ratio,
            Some(0.0)
        );
    }

    #[test]
    fn a_non_finite_scroll_ratio_is_dropped_not_stored() {
        // `f64::clamp` 不收 NaN：NaN 与 min/max 比较都为 false，于是原样返回。
        // 而 NaN 序列化出去是 `null`，读回来等价于"从没记录过" ——
        // 也就是把用户上一次的位置**静默抹掉**。
        //
        // 所以这三个都不接收、保留原值。写这条用例时我原以为 ±∞ 会被夹到边界，
        // 跑一遍才发现 `is_finite()` 对 ±∞ 也是 false —— 断言当场把这个错误认知
        // 纠正了。留着这条注释，因为"无穷大会被夹成 1.0"是个很自然的错觉。
        fn merge_ratio(path: &str, ratio: f64) -> SessionData {
            // 直接搭 `ViewUpdate`，因为 JSON 里写不出 NaN / ±∞。
            let mut data = previous();
            apply_view_update(
                &mut data,
                path,
                &ViewUpdate {
                    theme: None,
                    font_scale: None,
                    mode: None,
                    language: None,
                    scroll_ratio: Some(ratio),
                    sync_dirs: None,
                },
            );
            data
        }

        assert_eq!(
            merge_ratio("/prev.md", f64::NAN).view.scroll_ratio,
            Some(0.5),
            "NaN 不该覆盖已有的位置"
        );
        assert_eq!(
            merge_ratio("/prev.md", f64::INFINITY).view.scroll_ratio,
            Some(0.5),
            "无穷大不该被编成一个看起来合法的 1.0"
        );
        assert_eq!(
            merge_ratio("/prev.md", f64::NEG_INFINITY).view.scroll_ratio,
            Some(0.5)
        );
    }

    #[test]
    fn a_document_can_be_forgotten_without_losing_the_view_settings() {
        // 真实场景：用户开着 A、调过字号，然后关掉文档（或打开失败）。
        // 前端这时会带着空 path 调 `session_save_view`。主题与字号必须留下，
        // `last_path` 必须留成原来那个 —— 这三条一起构成了"空文档态"的语义。
        let data = merge("", r#"{"theme":"light","fontScale":1.5,"scrollRatio":0.9}"#);

        assert_eq!(data.view.theme, Some("light".to_owned()));
        assert_eq!(data.view.font_scale, Some(1.5));
        assert_eq!(
            data.view.mode,
            Some("edit".to_owned()),
            "三态不该被顺手重置"
        );
        assert_eq!(data.view.last_path, Some("/prev.md".to_owned()));
        assert_eq!(data.view.scroll_ratio, Some(0.5));
    }

    // ── 标签列表（T9d 第三批）────────────────────────────────────────────

    /// 把一次"标签列表变了"并到 `previous()` 那份会话上。
    /// 造一份"已经有自定义同步目录"的会话，再跑一次别的更新。
    ///
    /// 规则 28 要的第二条判据：**新加的持久化字段要自带 merge 用例**。
    /// 少了它，一个"每次都把 `sync_dirs` 写成空"的实现也全绿 ——
    /// 而那个缺陷的症状是"用户加的同步目录一改主题就没了"。
    fn sync_dirs_merge(update: ViewUpdate) -> SessionData {
        let mut data = previous();
        crate::session::set_sync_dirs(&mut data, &["/data/cloud".to_owned()]);
        apply_view_update(&mut data, "/prev.md", &update);

        data
    }

    fn update_without_sync_dirs() -> ViewUpdate {
        ViewUpdate {
            theme: None,
            font_scale: None,
            mode: None,
            language: None,
            scroll_ratio: None,
            sync_dirs: None,
        }
    }

    #[test]
    fn an_update_without_sync_dirs_leaves_them_alone() {
        let data = sync_dirs_merge(update_without_sync_dirs());

        assert_eq!(data.view.sync_dirs, vec!["/data/cloud"]);
    }

    #[test]
    fn an_update_with_an_empty_list_really_clears_the_sync_dirs() {
        // 另一半：`Some(vec![])` 是"清空"这个**明确的动作**，
        // 不能与"这次不动它"（`None`）混成一种。
        let mut update = update_without_sync_dirs();
        update.sync_dirs = Some(Vec::new());

        let data = sync_dirs_merge(update);

        assert!(data.view.sync_dirs.is_empty());
    }

    #[test]
    fn an_update_that_does_change_them_replaces_rather_than_merges() {
        let mut update = update_without_sync_dirs();
        update.sync_dirs = Some(vec!["/new".to_owned()]);

        let data = sync_dirs_merge(update);

        assert_eq!(data.view.sync_dirs, vec!["/new"]);
    }

    fn set_tabs_merge(tabs: &[&str], active: Option<&str>) -> SessionData {
        let mut data = previous();
        let owned: Vec<String> = tabs.iter().map(|item| (*item).to_owned()).collect();
        apply_set_tabs(&mut data, &owned, active);
        data
    }

    #[test]
    fn setting_tabs_updates_last_path_when_the_active_tab_is_in_the_list() {
        let data = set_tabs_merge(&["/a.md", "/b.md"], Some("/b.md"));

        assert_eq!(data.view.tabs, vec!["/a.md", "/b.md"]);
        assert_eq!(data.view.last_path.as_deref(), Some("/b.md"));
    }

    #[test]
    fn an_active_tab_outside_the_list_leaves_last_path_alone() {
        // ⚠️ 这一条守的是"启动后标签栏与正文对不上"。竞态：前端刚关掉一个标签，
        // 而 `active` 还是那个已经不在列表里的路径。写进去的话，下次启动时
        // 标签栏恢复的是另一批文件、正文显示着这个孤儿路径 —— 而两个值单看
        // 都"像是对的"。
        let data = set_tabs_merge(&["/a.md", "/b.md"], Some("/gone.md"));

        assert_eq!(data.view.tabs, vec!["/a.md", "/b.md"]);
        assert_eq!(
            data.view.last_path.as_deref(),
            Some("/prev.md"),
            "不在列表里的路径不许写进 last_path"
        );
    }

    #[test]
    fn no_active_tab_leaves_last_path_alone() {
        // 关掉一个**后台**标签：`shell/tabs.ts` 的 `closeTab` 交回的活动标签
        // 就是原来那个，前端据此传 `null`（= 这次不动）。
        let data = set_tabs_merge(&["/a.md", "/b.md"], None);

        assert_eq!(data.view.last_path.as_deref(), Some("/prev.md"));
    }

    #[test]
    fn an_empty_active_path_never_becomes_last_path() {
        // 空串是"没有打开的文档"的哨兵，与 `apply_view_update` 里那条同一个理由。
        //
        // ⚠️ 判据必须用**清洗之后**的列表：`["", "/a.md"]` 清洗成 `["/a.md"]`，
        // 于是 `""` 不在里面。用清洗前那一份的话，这里会把 `last_path` 写成
        // `Some("")` —— 下次启动去打开一个空路径。
        let data = set_tabs_merge(&["", "/a.md"], Some(""));

        assert_eq!(data.view.tabs, vec!["/a.md"]);
        assert_eq!(data.view.last_path.as_deref(), Some("/prev.md"));
    }

    #[test]
    fn closing_every_tab_clears_last_path() {
        // ⚠️ 用户关掉所有标签 = "没有打开的文档"。不清 `last_path` 的话，
        // 下次启动**又自己打开了一个文件**，而用户会以为"关标签没生效"。
        let data = set_tabs_merge(&[], None);

        assert!(data.view.tabs.is_empty());
        assert_eq!(data.view.last_path, None);
    }

    #[test]
    fn closing_every_tab_clears_last_path_even_with_a_stale_active() {
        // 同上，但前端还带着一个过时的 `active`（它刚被关掉）。
        // 这一支走的是"列表空"那条早返回，与 `active` 是什么无关。
        let data = set_tabs_merge(&[], Some("/a.md"));

        assert_eq!(data.view.last_path, None);
    }
}
