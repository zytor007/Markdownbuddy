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

    if let Some(theme) = update.theme {
        data.view.theme = theme;
    }
    if let Some(scale) = update.font_scale {
        data.view.font_scale = Some(scale);
    }
    if !path.is_empty() {
        data.view.last_path = Some(path);
        if let Some(ratio) = update.scroll_ratio {
            // 存进 JSON 之前先夹到 0–1：读到 NaN 或越界值时，
            // 下次启动的滚动恢复会算出一个荒唐的位置。
            data.view.scroll_ratio = Some(ratio.clamp(0.0, 1.0));
        }
    }

    session::save(&file, &data)?;

    Ok(data)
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
        assert_eq!(only_theme.scroll_ratio, None);

        let only_scale = parse(r#"{"fontScale":1.4}"#);
        assert_eq!(only_scale.theme, None);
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
}
