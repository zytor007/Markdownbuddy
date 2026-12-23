//! MarkdownBuddy 桌面外壳。
//!
//! # 这一层的边界
//!
//! 外壳**不做任何关于字节的判断** —— 编码是哪个、行尾怎么还原、能不能写回，
//! 全部转交给 `md-fs`。这里只做：翻译参数、调用文件层、把结果整理成前端
//! 好用的形状、以及处理"应用该打开哪个文件"这类平台差异。
//!
//! 这条边界不是洁癖：`md-fs` 有一整套字节级测试守着"永不损坏用户文件"，
//! 而外壳这一层没有。在外壳里重新实现一遍编码判断，等于让那条红线多出
//! 一个没人测过的实现。
//!
//! # 平台差异都收敛在这里
//!
//! "双击 .md 打开"这件事在两个平台上走两条完全不同的路：
//!
//! * macOS / iOS：系统发 [`tauri::RunEvent::Opened`]，路径在事件里
//! * Windows / Linux：系统把路径当命令行参数传进来
//!
//! 见 [`handle_run_event`] 与 [`ipc::document::initial_document_path`]。
//! 两条都必须接上 —— 只接一条的话，另一个平台上的双击会表现成"打开了空应用"。

#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod error;
mod fonts;
mod ipc;
#[cfg(target_os = "macos")]
mod macos;
mod session;
mod sync;
mod watch;

pub use error::IpcError;

/// 启动桌面应用，接管当前线程直到窗口关闭。
///
/// # 错误
///
/// 配置无效、窗口创建失败等启动期问题时返回错误。调用方（`main.rs`）应当
/// 打印它并以非零码退出 —— 一个起不来的应用不该让用户面对一个空窗口。
pub fn run() -> Result<(), tauri::Error> {
    use tauri::Manager as _;

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(macos::menu)
        .on_menu_event(|app, event| macos::handle_menu(app, &event));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // This WebView hosts one local document UI for its entire lifetime.
            // Tabs are app state, so WebKit need not cache a browser back-list.
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                window.with_webview(|platform| {
                    use webkit2gtk::{CacheModel, WebContextExt as _, WebViewExt as _};
                    if let Some(context) = platform.inner().context() {
                        context.set_cache_model(CacheModel::DocumentViewer);
                    }
                })?;
            }
            // 文件监听器挂在应用上，而不是每次命令现建一个：它背后是平台句柄
            // 与一条后台线程，生命周期本来就该与窗口同长（见 `watch.rs` 的头注）。
            //
            // 放在 `setup` 里而不是 builder 链上的 `.manage()`：构造它需要一个
            // `AppHandle`（广播用），而那个只有在 `setup` 里才拿得到。
            app.manage(watch::WatchState::new(watch::broadcaster(app.handle())));
            app.manage(ipc::pdf::PdfJobs::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ipc::document::initial_document_path,
            ipc::document::open_document,
            ipc::recovery::recovery_handoff,
            ipc::document::create_markdown_file,
            ipc::document::read_document,
            ipc::document::save_document,
            ipc::document::save_as_utf8,
            ipc::export::export_revision,
            ipc::export::write_export,
            ipc::export::save_graph_export,
            ipc::export::read_export_asset,
            ipc::print::print_with_page_setup,
            ipc::pdf::import_typst_archive,
            ipc::pdf::start_pdf_export,
            ipc::pdf::pdf_export_status,
            ipc::pdf::cancel_pdf_export,
            ipc::pdf::forget_pdf_export,
            ipc::sample::ensure_sample,
            ipc::session::session_load,
            ipc::session::session_remember,
            ipc::session::session_forget,
            ipc::session::session_set_tabs,
            ipc::session::session_save_view,
            ipc::watch::watch_set,
            ipc::environment::probe_fonts,
            ipc::updater::check_update,
            ipc::updater::download_update,
            ipc::updater::install_update,
        ])
        .build(tauri::generate_context!())?;

    app.run(handle_run_event);
    Ok(())
}

/// 处理"系统要求应用打开某个文件"。
///
/// macOS / iOS 上双击文件关联的文档不会走命令行参数，而是由系统在应用
/// **已经运行**时发这条事件。前端监听 `document:open-request` 事件来接。
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn handle_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    use tauri::Emitter as _;

    if let tauri::RunEvent::Opened { urls } = event {
        let paths: Vec<String> = urls
            .iter()
            .filter_map(|url| url.to_file_path().ok())
            .map(|path| path.to_string_lossy().into_owned())
            .collect();

        if !paths.is_empty() {
            // 广播失败只意味着"这次双击没打开文件"，不必也不能做别的补救。
            let _ = app.emit("document:open-request", paths);
        }
    }
}

/// Windows / Linux 上文件关联走命令行参数，没有这条事件。
///
/// 保留同名函数是为了让 [`run`] 不必写平台分支 —— 平台差异收敛在这两个
/// 函数定义里，而不是散进调用点。
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
fn handle_run_event(_app: &tauri::AppHandle, _event: tauri::RunEvent) {}
