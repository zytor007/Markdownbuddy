//! 二进制入口。
//!
//! 逻辑全在 `lib.rs` 里 —— 这样它既能被 `cargo test` 覆盖，也能被将来的
//! 移动端目标复用（Tauri 2 的移动端入口也只消费 lib）。

// release 构建下不要弹出控制台窗口。debug 下保留，日志才有地方看。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(error) = markdownbuddy_desktop::run() {
        // 起不来的时候什么都不说，用户只会看到一个没反应的程序。
        eprintln!("MarkdownBuddy 启动失败 / failed to start: {error}");
        std::process::exit(1);
    }
}
