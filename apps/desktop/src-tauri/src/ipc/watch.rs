//! 监听命令。
//!
//! 薄薄一层：把参数翻译成路径，交给 [`crate::watch`]。真正的判断（差集、
//! 去抖、事件形状）都在那边，因为那边能写单测。

use std::path::PathBuf;

use tauri::State;

use crate::error::IpcError;
use crate::sync::{SYNC_DIRS_ENV, SyncConfig, WatchPlanWire};
use crate::watch::WatchState;

/// 让监听集合与"当前打开着的文件"完全一致。
///
/// **全量**语义：传什么就是什么（与 `session_set_tabs` 同一条规矩）。
/// 前端在标签集合变化时整份传一次即可，不必自己算增删 ——
/// 差集在 `WatchState::set_paths` 里算，那里有测试。
///
/// 传空数组表示"现在没有打开的文件"，是合法调用。
///
/// # 返回值（T12e 起）
///
/// 返回**这一批路径各自走了哪条通道**：`watched` 是去抖监听的，`polled` 是
/// 降级为轮询的。前端拿它把"这个目录是轮询模式"写进状态栏 —— 光在 Rust 里
/// 记一个布尔，用户是看不见的。
///
/// ⚠️ 它仍然**不报**"监听成没成"：一个文件监听不上（刚被删掉）的真正后果
/// 会在下一次读盘时显形，而"哪条通道"是**决策**的结果、不是**执行**的结果
/// —— 后者在这一层根本不知道。
#[tauri::command]
pub fn watch_set(
    state: State<'_, WatchState>,
    paths: Vec<String>,
    sync_dirs: Vec<String>,
) -> Result<WatchPlanWire, IpcError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();

    // 同步目录清单的三个来源在这里合流：内置表（在 `SyncConfig` 里）、
    // 环境变量、用户设置。三者都是**值** —— 于是"这条路径该走哪条通道"
    // 的全部判据都落在 `crate::sync` 的纯函数上。
    let from_env = std::env::var(SYNC_DIRS_ENV).ok();
    let config = SyncConfig::from_raw(from_env.as_deref(), &sync_dirs);

    state.set_paths(&paths, &config)
}
