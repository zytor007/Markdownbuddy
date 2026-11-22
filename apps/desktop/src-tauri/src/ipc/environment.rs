//! 环境探测命令（T12e）。
//!
//! 目前只有一件：问一句"这台机器上有没有可用的中文字体"。
//!
//! # 为什么是命令而不是启动时算一次
//!
//! 用户装完字体**不必重启应用** —— 重新探一次就该给出新结论。把它做成命令，
//! 前端就能在设置项里放一个"重新检测"，也让"检测这件事是可重入的"成为
//! 一条可断言的形状（而不是一个依赖启动顺序的隐式状态）。
//!
//! ⚠️ 这一层**一个字节的判断都没有**：读环境、扫目录、跑 `fc-list`、判三档
//! 全在 [`crate::fonts`]，那边有整套边界与反例用例。这里只做翻译。

use crate::fonts::{self, FontEnv, FontReport};

/// 在阻塞任务池检测字体，让窗口线程继续处理打开文档与用户输入。
///
/// # Errors
///
/// 工作任务意外终止时返回 IPC 错误。fontconfig 缺失或查询失败由字体报告描述。
#[tauri::command]
pub async fn probe_fonts() -> Result<FontReport, crate::IpcError> {
    tauri::async_runtime::spawn_blocking(|| fonts::detect(&FontEnv::from_process()))
        .await
        .map_err(|error| crate::IpcError::new("font_probe_worker_failed", error.to_string()))
}
