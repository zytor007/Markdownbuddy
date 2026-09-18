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
    /// 滚动位置，0–1。
    #[serde(default)]
    pub scroll_ratio: Option<f64>,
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

    // 空路径 = 没有打开的文档。只更新与文档无关的设置，到此为止。
    if path.is_empty() {
        return;
    }

    data.view.last_path = Some(path.to_owned());

    if let Some(ratio) = update.scroll_ratio {
        // 存进 JSON 之前先夹到 0–1：越界值会让下次启动的滚动恢复算出一个荒唐的位置。
        //
        // 但 `f64::clamp` **不处理 NaN** —— NaN 与两侧比较都为 false，于是原样返回。
        // 而非有限值序列化出去会变成 `null`，读回来等价于"从没记录过"，也就是把用户
        // 上一次的滚动位置静默抹掉。（`is_finite()` 对 NaN 与 ±∞ 都是 false，
        // 所以这里三者一律**不接收、保留原值** —— 比"夹到边界"诚实得多：
        // 无穷大的滚动位置没有任何合理解释，编一个 1.0 出来只是让它看起来像真的。）
        if ratio.is_finite() {
            data.view.scroll_ratio = Some(ratio.clamp(0.0, 1.0));
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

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
        let data = merge("/a.md", r#"{"theme":"light"}"#);

        assert_eq!(data.view.theme, Some("light".to_owned()));
        assert_eq!(data.view.font_scale, Some(1.25), "字号不该被顺手重置");
        assert_eq!(
            data.view.mode,
            Some("edit".to_owned()),
            "三态不该被顺手重置"
        );
        assert_eq!(data.view.scroll_ratio, Some(0.5), "滚动位置不该被顺手重置");
        assert_eq!(data.view.last_path, Some("/a.md".to_owned()));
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
                    scroll_ratio: Some(ratio),
                },
            );
            data
        }

        assert_eq!(
            merge_ratio("/a.md", f64::NAN).view.scroll_ratio,
            Some(0.5),
            "NaN 不该覆盖已有的位置"
        );
        assert_eq!(
            merge_ratio("/a.md", f64::INFINITY).view.scroll_ratio,
            Some(0.5),
            "无穷大不该被编成一个看起来合法的 1.0"
        );
        assert_eq!(
            merge_ratio("/a.md", f64::NEG_INFINITY).view.scroll_ratio,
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
}
