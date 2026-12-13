//! Route the application menu's Quit command through the normal window close.
//! AppKit's predefined Quit sends terminate: directly, skipping the WebView's
//! save, retry and keep-draft dialog (including its final IndexedDB write).

use tauri::menu::{AboutMetadata, Menu, MenuItem, SubmenuBuilder};
use tauri::{AppHandle, Manager};

const QUIT: &str = "markdownbuddy.quit";

pub(crate) fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let name = &app.package_info().name;
    let quit = MenuItem::with_id(app, QUIT, format!("Quit {name}"), true, Some("Cmd+Q"))?;
    // Keep the default File, Edit, View, Window and Help submenus, including
    // native text editing shortcuts. Only replace the application submenu.
    let application = SubmenuBuilder::new(app, name)
        .about(Some(AboutMetadata {
            name: Some(name.clone()),
            version: Some(app.package_info().version.to_string()),
            copyright: app.config().bundle.copyright.clone(),
            ..Default::default()
        }))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    menu.remove_at(0)?;
    menu.insert(&application, 0)?;
    Ok(menu)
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
