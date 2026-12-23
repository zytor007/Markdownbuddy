//! Route the application menu's Quit command through the normal window close.
//! AppKit's predefined Quit sends terminate: directly, skipping the WebView's
//! save, retry and keep-draft dialog (including its final IndexedDB write).

use tauri::menu::{
    AboutMetadata, HELP_SUBMENU_ID, Menu, MenuItem, PredefinedMenuItem as Native, Submenu,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Manager};

const QUIT: &str = "markdownbuddy.quit";

// A typed catalog keeps every native action present exactly once per language.
// Keep AppKit's predefined commands for editing, Services and window management.
struct Labels {
    about: &'static str,
    services: &'static str,
    hide: &'static str,
    hide_others: &'static str,
    show_all: &'static str,
    quit: &'static str,
    file: &'static str,
    close: &'static str,
    edit: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    view: &'static str,
    fullscreen: &'static str,
    window: &'static str,
    minimize: &'static str,
    zoom: &'static str,
    help: &'static str,
}

const ZH: Labels = Labels {
    about: "关于 {name}",
    services: "服务",
    hide: "隐藏 {name}",
    hide_others: "隐藏其他",
    show_all: "全部显示",
    quit: "退出 {name}",
    file: "文件",
    close: "关闭窗口",
    edit: "编辑",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "复制",
    paste: "粘贴",
    select_all: "全选",
    view: "显示",
    fullscreen: "切换全屏幕",
    window: "窗口",
    minimize: "最小化",
    zoom: "缩放",
    help: "帮助",
};
const EN: Labels = Labels {
    about: "About {name}",
    services: "Services",
    hide: "Hide {name}",
    hide_others: "Hide Others",
    show_all: "Show All",
    quit: "Quit {name}",
    file: "File",
    close: "Close Window",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    select_all: "Select All",
    view: "View",
    fullscreen: "Toggle Full Screen",
    window: "Window",
    minimize: "Minimize",
    zoom: "Zoom",
    help: "Help",
};
fn labels(tag: &str) -> Option<&'static Labels> {
    match tag {
        "zh-CN" => Some(&ZH),
        "en-US" => Some(&EN),
        _ => None,
    }
}

pub(crate) fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    localized(app, "zh-CN", &ZH)
}

pub(crate) fn sync_language(app: &AppHandle, tag: &str) {
    let Some(strings) = labels(tag) else { return };
    if app.menu().is_some_and(|current| current.id() == tag) {
        return;
    }
    // Reuse the stable ID per catalog. Leave a failed native update retryable
    // without turning an otherwise valid document/session write into an error.
    if let Err(error) = localized(app, tag, strings).and_then(|next| app.set_menu(next)) {
        eprintln!("Could not localize the application menu: {error}");
    }
}

fn localized(app: &AppHandle, tag: &str, l: &Labels) -> tauri::Result<Menu<tauri::Wry>> {
    let name = &app.package_info().name;
    let named = |template: &str| template.replace("{name}", name);
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(app.package_info().version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let quit = MenuItem::with_id(app, QUIT, named(l.quit), true, Some("Cmd+Q"))?;
    let application = Submenu::with_items(
        app,
        name,
        true,
        &[
            &Native::about(app, Some(&named(l.about)), Some(about))?,
            &Native::separator(app)?,
            &Native::services(app, Some(l.services))?,
            &Native::separator(app)?,
            &Native::hide(app, Some(&named(l.hide)))?,
            &Native::hide_others(app, Some(l.hide_others))?,
            &Native::show_all(app, Some(l.show_all))?,
            &Native::separator(app)?,
            &quit,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        l.file,
        true,
        &[&Native::close_window(app, Some(l.close))?],
    )?;
    let edit = Submenu::with_items(
        app,
        l.edit,
        true,
        &[
            &Native::undo(app, Some(l.undo))?,
            &Native::redo(app, Some(l.redo))?,
            &Native::separator(app)?,
            &Native::cut(app, Some(l.cut))?,
            &Native::copy(app, Some(l.copy))?,
            &Native::paste(app, Some(l.paste))?,
            &Native::select_all(app, Some(l.select_all))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        l.view,
        true,
        &[&Native::fullscreen(app, Some(l.fullscreen))?],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        l.window,
        true,
        &[
            &Native::minimize(app, Some(l.minimize))?,
            &Native::maximize(app, Some(l.zoom))?,
            &Native::separator(app)?,
            &Native::close_window(app, Some(l.close))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, l.help, true, &[])?;
    Menu::with_id_and_items(
        app,
        tag,
        &[&application, &file, &edit, &view, &window, &help],
    )
}

pub(crate) fn handle_menu(app: &AppHandle, event: &tauri::menu::MenuEvent) {
    if event.id() != QUIT {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        // A hidden or minimized window must expose the confirmation.
        let _ = app.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        if let Err(error) = window.close() {
            eprintln!("Could not request window close: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_languages_preserve_name_and_reject_unknown_tags() -> Result<(), String> {
        for (tag, expected) in [("zh-CN", "退出 Buddy"), ("en-US", "Quit Buddy")] {
            let l = labels(tag).ok_or_else(|| format!("missing native menu {tag}"))?;
            assert_eq!(l.quit.replace("{name}", "Buddy"), expected);
            assert!(l.about.contains("{name}") && l.hide.contains("{name}"));
        }
        assert!(labels("fr-FR").is_none());
        Ok(())
    }
}
