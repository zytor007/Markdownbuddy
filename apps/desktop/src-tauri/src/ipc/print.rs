//! Set the GTK page margins before WebKit measures the printable area.

use crate::error::IpcError;

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMarginsMm {
    pub top: f64,
    pub bottom: f64,
    pub side: f64,
}

#[tauri::command]
pub async fn print_with_page_setup(
    window: tauri::WebviewWindow,
    margins: PageMarginsMm,
) -> Result<bool, IpcError> {
    if [margins.top, margins.bottom, margins.side]
        .iter()
        .any(|mm| !(0.0..=60.0).contains(mm))
    {
        return Err(IpcError::new("print_page_invalid", "invalid page margins"));
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{Cast, WidgetExt};
        use webkit2gtk::{PrintOperation, PrintOperationExt, PrintOperationResponse};

        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        window
            .with_webview(move |platform| {
                let view = platform.inner();
                let parent = view
                    .toplevel()
                    .and_then(|widget| widget.downcast::<gtk::Window>().ok());
                let setup = gtk::PageSetup::new();
                setup.set_top_margin(margins.top, gtk::Unit::Mm);
                setup.set_bottom_margin(margins.bottom, gtk::Unit::Mm);
                setup.set_left_margin(margins.side, gtk::Unit::Mm);
                setup.set_right_margin(margins.side, gtk::Unit::Mm);
                let operation = PrintOperation::new(&view);
                operation.set_page_setup(&setup);
                let failed = sender.clone();
                operation.connect_failed(move |_, error| {
                    let _ = failed.try_send(Err(IpcError::new("print_failed", error.to_string())));
                });
                let finished = sender.clone();
                operation.connect_finished(move |_| {
                    let _ = finished.try_send(Ok(true));
                });
                if operation.run_dialog(parent.as_ref()) == PrintOperationResponse::Cancel {
                    let _ = sender.try_send(Ok(false));
                }
            })
            .map_err(|error| IpcError::new("print_unavailable", error.to_string()))?;
        receiver
            .recv()
            .await
            .ok_or_else(|| IpcError::new("print_unavailable", "print window closed"))?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Err(IpcError::new(
            "print_unavailable",
            "GTK printing is available on Linux",
        ))
    }
}
