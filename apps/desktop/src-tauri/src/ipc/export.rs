//! Generated document exports are written atomically and may not replace their source.

use std::path::{Path, PathBuf};

use md_fs::write_bytes;
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

use crate::error::IpcError;

const MAX_EXPORT_ASSET_BYTES: u64 = 32 * 1024 * 1024;

/// One completed export write.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportWriteReport {
    /// Absolute target path.
    pub path: String,
    /// UTF-8 bytes written and verified.
    pub bytes_written: usize,
}

fn export_asset_path(target: &Path, source: &Path) -> Result<PathBuf, IpcError> {
    let source = source
        .canonicalize()
        .map_err(|error| IpcError::io("export_asset_source_invalid", &error, source))?;
    let directory = source.parent().ok_or_else(|| {
        IpcError::new(
            "export_asset_source_invalid",
            "source document has no parent directory",
        )
    })?;
    let target = target
        .canonicalize()
        .map_err(|error| IpcError::io("export_asset_read_failed", &error, target))?;
    if !target.starts_with(directory) {
        return Err(IpcError::new(
            "export_asset_outside_source",
            "export asset is outside the source document directory",
        ));
    }
    Ok(target)
}

fn read_export_asset_from(target: &Path, source: &Path) -> Result<Vec<u8>, IpcError> {
    let target = export_asset_path(target, source)?;
    let metadata = std::fs::metadata(&target)
        .map_err(|error| IpcError::io("export_asset_read_failed", &error, &target))?;
    if metadata.len() > MAX_EXPORT_ASSET_BYTES {
        return Err(IpcError::new(
            "export_asset_too_large",
            "export asset exceeds the 32 MiB limit",
        ));
    }
    std::fs::read(&target)
        .map_err(|error| IpcError::io("export_asset_read_failed", &error, &target))
}

fn validate_target(target: &Path, source: &Path, format: &str) -> Result<(), IpcError> {
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let matches_format = match format {
        "html" => matches!(extension.as_str(), "html" | "htm"),
        "typst" => extension == "typ",
        _ => false,
    };
    if !matches_format {
        return Err(IpcError::new(
            "export_target_invalid",
            "target extension does not match the selected export format",
        ));
    }

    if super::same_document_path(source, target) {
        return Err(IpcError::new(
            "export_source_overwrite",
            "export target resolves to the source document",
        ));
    }
    Ok(())
}

/// Snapshot only supported file outputs, before any rendering or asset work.
#[tauri::command]
pub async fn export_revision(target_path: String) -> Result<String, IpcError> {
    let path = Path::new(&target_path);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "html" | "htm" | "typ" | "pdf") {
        return Err(IpcError::new(
            "export_target_invalid",
            "Invalid output format",
        ));
    }
    md_fs::output_revision(path).map_err(IpcError::from)
}

fn write_export_to(
    target: &Path,
    source: &Path,
    format: &str,
    contents: &str,
    revision: &str,
) -> Result<ExportWriteReport, IpcError> {
    validate_target(target, source, format)?;
    md_fs::write_output(target, contents.as_bytes(), revision).map_err(IpcError::from)?;
    Ok(ExportWriteReport {
        path: target.to_string_lossy().into_owned(),
        bytes_written: contents.len(),
    })
}

/// Atomically write a generated HTML or Typst file.
#[tauri::command]
pub fn write_export(
    target_path: String,
    source_path: String,
    format: String,
    contents: String,
    revision: String,
) -> Result<ExportWriteReport, IpcError> {
    write_export_to(
        Path::new(&target_path),
        Path::new(&source_path),
        &format,
        &contents,
        &revision,
    )
}

/// Save the viewer's image at the location selected in the native dialog.
#[tauri::command(async)]
pub fn save_graph_export(
    window: tauri::WebviewWindow,
    request: Request<'_>,
) -> Result<(), IpcError> {
    let filename = request
        .headers()
        .get("x-graph-filename")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| IpcError::new("export_target_invalid", "missing graph filename"))?;
    let extension = match Path::new(filename).extension().and_then(|s| s.to_str()) {
        Some("png") => "png",
        Some("svg") => "svg",
        _ => {
            return Err(IpcError::new(
                "export_target_invalid",
                "unknown graph format",
            ));
        }
    };
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(IpcError::new(
            "export_content_invalid",
            "expected image bytes",
        ));
    };
    // A suggested name cannot select a destination or supply a directory.
    let name = Path::new(filename)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| IpcError::new("export_target_invalid", "invalid graph filename"))?;
    let picker = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(name)
        .add_filter(extension.to_uppercase(), &[extension]);
    let Some(file) = picker.blocking_save_file() else {
        return Ok(());
    };
    let path = file
        .into_path()
        .map_err(|e| IpcError::new("export_target_invalid", e.to_string()))?;
    write_graph_image(&path, extension, bytes)
}

fn write_graph_image(path: &Path, extension: &str, bytes: &[u8]) -> Result<(), IpcError> {
    let invalid = || {
        IpcError::new(
            "export_target_invalid",
            "choose the selected image extension",
        )
    };
    let target = super::comparison_path(path).ok_or_else(invalid)?;
    for name in [path, target.as_path()] {
        if !name
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case(extension))
        {
            return Err(invalid());
        }
    }
    write_bytes(target, bytes).map_err(IpcError::from)
}

/// Read one document-relative export asset without relying on WebView `fetch(asset:)`.
///
/// The renderer still resolves the reference, but the command repeats the security boundary:
/// the source document must exist and the asset must resolve inside its parent directory.
#[tauri::command]
pub fn read_export_asset(target_path: String, source_path: String) -> Result<Vec<u8>, IpcError> {
    read_export_asset_from(Path::new(&target_path), Path::new(&source_path))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    use super::*;

    fn temp_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "markdownbuddy-export-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn graph_export_never_follows_an_image_alias_to_markdown() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.md");
        let alias = dir.path().join("plot.png");
        std::fs::write(&source, b"original").unwrap();
        std::os::unix::fs::symlink(&source, &alias).unwrap();
        assert_eq!(
            write_graph_image(&alias, "png", b"image").unwrap_err().code,
            "export_target_invalid"
        );
        assert_eq!(std::fs::read(source).unwrap(), b"original");
    }

    #[test]
    fn export_write_is_atomic_and_reports_verified_utf8_bytes() {
        let directory = temp_dir();
        let source = directory.join("note.md");
        let target = directory.join("note.html");
        std::fs::write(&source, "# 原文\n").unwrap();

        let report = write_export_to(
            &target,
            &source,
            "html",
            "<!doctype html>\n中文\n",
            &md_fs::output_revision(&target).unwrap(),
        )
        .unwrap();

        assert_eq!(report.path, target.to_string_lossy());
        assert_eq!(report.bytes_written, "<!doctype html>\n中文\n".len());
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "<!doctype html>\n中文\n"
        );
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "# 原文\n");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn pdf_and_markdown_targets_are_rejected() {
        let directory = temp_dir();
        let source = directory.join("note.md");
        for (target, format) in [
            (directory.join("note.pdf"), "html"),
            (directory.join("note.typ"), "html"),
            (directory.join("note.html"), "typst"),
            (source.clone(), "html"),
        ] {
            let error = validate_target(&target, &source, format).unwrap_err();
            assert_eq!(error.code, "export_target_invalid");
        }
        assert!(validate_target(&directory.join("note.htm"), &source, "html").is_ok());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn symlink_alias_to_source_cannot_be_overwritten() {
        let directory = temp_dir();
        let source = directory.join("note.md");
        let target = directory.join("alias.html");
        std::fs::write(&source, "# 原文\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&source, &target).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&source, &target).unwrap();

        let error = validate_target(&target, &source, "html").unwrap_err();

        assert_eq!(error.code, "export_source_overwrite");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn export_asset_read_is_limited_to_the_source_directory() {
        let directory = temp_dir();
        let source = directory.join("note.md");
        let image = directory.join("image.svg");
        let outside = directory
            .parent()
            .expect("temporary directory should have a parent")
            .join("outside.svg");
        std::fs::write(&source, "# 原文\n").unwrap();
        std::fs::write(&image, b"<svg />").unwrap();
        std::fs::write(&outside, b"<svg outside />").unwrap();

        assert_eq!(read_export_asset_from(&image, &source).unwrap(), b"<svg />");
        let error = read_export_asset_from(&outside, &source).unwrap_err();
        assert_eq!(error.code, "export_asset_outside_source");

        let _ = std::fs::remove_file(outside);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn export_asset_read_rejects_oversized_files() {
        let directory = temp_dir();
        let source = directory.join("note.md");
        let asset = directory.join("large.bin");
        std::fs::write(&source, "# 原文\n").unwrap();
        let file = std::fs::File::create(&asset).unwrap();
        file.set_len(MAX_EXPORT_ASSET_BYTES + 1).unwrap();

        let error = read_export_asset_from(&asset, &source).unwrap_err();
        assert_eq!(error.code, "export_asset_too_large");

        std::fs::remove_dir_all(directory).unwrap();
    }
}
