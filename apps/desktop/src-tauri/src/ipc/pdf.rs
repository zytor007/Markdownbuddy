//! Cancellable PDF export jobs.
//!
//! The frontend never receives a raw process handle. It starts a job, polls a
//! small serializable status record, and may request cancellation. Each job
//! owns a private Typst project root so relative image paths cannot escape into
//! arbitrary filesystem reads during compilation.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use md_typst::{CompileError, CompileOptions, EnsureOptions, HttpFetcher, compile_pdf, ensure};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _, State};

use crate::error::IpcError;

const DEFAULT_COMPILE_TIMEOUT_MS: u64 = 120_000;
const MIN_COMPILE_TIMEOUT_MS: u64 = 1_000;
const MAX_COMPILE_TIMEOUT_MS: u64 = 15 * 60 * 1_000;
const MAX_SOURCE_BYTES: usize = 16 * 1024 * 1024;
const MAX_ASSETS: usize = 512;
const MAX_DIAGNOSTIC_BYTES: usize = 16 * 1024;

/// A local source image to stage into the private Typst root.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAsset {
    /// Absolute source path selected by the frontend's document path guard.
    pub source_path: String,
    /// Relative path used by the generated Typst source, for example
    /// `assets/image-0.png`.
    pub relative_path: String,
}

/// Request to start a PDF export job.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartPdfRequest {
    /// The opened Markdown source document.
    pub source_path: String,
    /// User-selected destination PDF path.
    pub output_path: String,
    /// Expected destination digest, empty for a new output.
    pub revision: String,
    /// Complete generated Typst source.
    pub typst_source: String,
    /// Images referenced by `typst_source` and copied into the job root.
    #[serde(default)]
    pub assets: Vec<PdfAsset>,
    /// Optional process timeout in milliseconds.
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

/// Returned after a job is accepted by the worker.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfStartReport {
    /// Stable identifier used by status and cancellation calls.
    pub job_id: String,
}

/// A phase visible to the desktop progress indicator.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PdfPhase {
    /// Validating paths and acquiring the verified Typst binary.
    Preparing,
    /// Copying source images into the private project root.
    Staging,
    /// Running `typst compile`.
    Compiling,
    /// Checking and committing the generated PDF.
    Finalizing,
    /// The job completed successfully.
    Complete,
    /// The user cancelled the job.
    Cancelled,
    /// The job failed.
    Failed,
}

/// Current state of a PDF export job.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportStatus {
    /// Job identifier.
    pub job_id: String,
    /// Current phase.
    pub phase: PdfPhase,
    /// Monotonic progress percentage from 0 to 100.
    pub percent: u8,
    /// Whether the worker reached a terminal phase.
    pub done: bool,
    /// Whether cancellation was requested but is still being collected.
    pub cancelling: bool,
    /// Output path on success.
    pub output_path: Option<String>,
    /// Verified output size on success.
    pub bytes_written: Option<u64>,
    /// Whether the engine came from the local verified cache.
    pub engine_from_cache: Option<bool>,
    /// Stable error code on failure.
    pub error_code: Option<String>,
    /// Developer diagnostic on failure.
    pub error_message: Option<String>,
}

struct PdfJob {
    status: Mutex<PdfExportStatus>,
    cancel: AtomicBool,
}

#[derive(Default)]
struct PdfJobsInner {
    next_id: AtomicU64,
    jobs: Mutex<HashMap<String, Arc<PdfJob>>>,
}

/// Shared state registered once for the Tauri application lifetime.
#[derive(Clone, Default)]
pub struct PdfJobs {
    inner: Arc<PdfJobsInner>,
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, IpcError> {
    mutex
        .lock()
        .map_err(|_| IpcError::new("pdf_job_unavailable", "the PDF job lock was poisoned"))
}

fn new_status(job_id: &str) -> PdfExportStatus {
    PdfExportStatus {
        job_id: job_id.to_owned(),
        phase: PdfPhase::Preparing,
        percent: 1,
        done: false,
        cancelling: false,
        output_path: None,
        bytes_written: None,
        engine_from_cache: None,
        error_code: None,
        error_message: None,
    }
}

fn set_progress(job: &PdfJob, phase: PdfPhase, percent: u8) {
    if let Ok(mut status) = job.status.lock() {
        status.phase = phase;
        status.percent = percent;
    }
}

fn set_engine_cache(job: &PdfJob, from_cache: bool) {
    if let Ok(mut status) = job.status.lock() {
        status.engine_from_cache = Some(from_cache);
    }
}

fn set_complete(job: &PdfJob, output_path: String, bytes_written: u64) {
    if let Ok(mut status) = job.status.lock() {
        status.phase = PdfPhase::Complete;
        status.percent = 100;
        status.done = true;
        status.output_path = Some(output_path);
        status.bytes_written = Some(bytes_written);
    }
}

fn set_cancelled(job: &PdfJob) {
    if let Ok(mut status) = job.status.lock() {
        status.phase = PdfPhase::Cancelled;
        status.percent = 100;
        status.done = true;
        status.cancelling = false;
    }
}

fn set_failed(job: &PdfJob, code: &'static str, message: String) {
    if let Ok(mut status) = job.status.lock() {
        status.phase = PdfPhase::Failed;
        status.percent = 100;
        status.done = true;
        status.cancelling = false;
        status.error_code = Some(code.to_owned());
        status.error_message = Some(truncate_diagnostic(&message));
    }
}

fn truncate_diagnostic(message: &str) -> String {
    if message.len() <= MAX_DIAGNOSTIC_BYTES {
        return message.to_owned();
    }
    let end = message
        .char_indices()
        .take_while(|(index, _)| *index <= MAX_DIAGNOSTIC_BYTES)
        .map(|(index, character)| index + character.len_utf8())
        .last()
        .unwrap_or(MAX_DIAGNOSTIC_BYTES)
        .min(message.len());
    format!("{}…", &message[..end])
}

fn request_cancel(job: &PdfJob) {
    job.cancel.store(true, Ordering::Release);
    if let Ok(mut status) = job.status.lock() {
        status.cancelling = !status.done;
    }
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<Duration, IpcError> {
    let value = timeout_ms.unwrap_or(DEFAULT_COMPILE_TIMEOUT_MS);
    if !(MIN_COMPILE_TIMEOUT_MS..=MAX_COMPILE_TIMEOUT_MS).contains(&value) {
        return Err(IpcError::new(
            "pdf_timeout_invalid",
            format!(
                "timeout must be between {MIN_COMPILE_TIMEOUT_MS} and {MAX_COMPILE_TIMEOUT_MS} ms"
            ),
        ));
    }
    Ok(Duration::from_millis(value))
}

fn canonical_path(path: &Path, code: &'static str) -> Result<PathBuf, IpcError> {
    std::fs::canonicalize(path).map_err(|error| IpcError::io(code, &error, path))
}

fn validate_request(request: &StartPdfRequest) -> Result<Duration, IpcError> {
    if request.typst_source.is_empty() {
        return Err(IpcError::new(
            "pdf_source_empty",
            "generated Typst source is empty",
        ));
    }
    if request.typst_source.len() > MAX_SOURCE_BYTES {
        return Err(IpcError::new(
            "pdf_source_too_large",
            "generated Typst source exceeds 16 MiB",
        ));
    }
    if request.assets.len() > MAX_ASSETS {
        return Err(IpcError::new(
            "pdf_assets_too_many",
            "PDF export contains too many assets",
        ));
    }

    let source = Path::new(&request.source_path);
    let target = Path::new(&request.output_path);
    if !source.is_absolute() || !target.is_absolute() {
        return Err(IpcError::new(
            "pdf_path_invalid",
            "source and output paths must be absolute",
        ));
    }
    if super::same_document_path(source, target) {
        return Err(IpcError::new(
            "pdf_source_overwrite",
            "PDF target resolves to the Markdown source",
        ));
    }
    if target
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        != Some(String::from("pdf"))
    {
        return Err(IpcError::new(
            "pdf_target_invalid",
            "PDF target must have a .pdf extension",
        ));
    }
    if !source.is_file() {
        return Err(IpcError::new(
            "pdf_source_missing",
            "Markdown source file does not exist",
        ));
    }
    let parent = target
        .parent()
        .ok_or_else(|| IpcError::new("pdf_target_invalid", "PDF target has no parent directory"))?;
    if !parent.is_dir() {
        return Err(IpcError::new(
            "pdf_target_missing_directory",
            "PDF target directory does not exist",
        ));
    }
    if target.exists() && !target.is_file() {
        return Err(IpcError::new(
            "pdf_target_invalid",
            "PDF target must be a regular file",
        ));
    }

    let source_root = source.parent().ok_or_else(|| {
        IpcError::new(
            "pdf_source_invalid",
            "Markdown source has no parent directory",
        )
    })?;
    let source_root = canonical_path(source_root, "pdf_source_unreadable")?;
    let mut seen = std::collections::HashSet::new();
    for asset in &request.assets {
        let relative = safe_relative_path(&asset.relative_path)?;
        let source_path = canonical_path(Path::new(&asset.source_path), "pdf_asset_unreadable")?;
        if !source_path.starts_with(&source_root) || !source_path.is_file() {
            return Err(IpcError::new(
                "pdf_asset_outside_source",
                format!(
                    "asset is outside the opened Markdown directory: {}",
                    source_path.display()
                ),
            ));
        }
        if !seen.insert(relative) {
            return Err(IpcError::new(
                "pdf_asset_duplicate",
                "two assets use the same staged path",
            ));
        }
    }

    validate_timeout(request.timeout_ms)
}

fn safe_relative_path(raw: &str) -> Result<PathBuf, IpcError> {
    let path = Path::new(raw);
    if raw.is_empty() || path.is_absolute() {
        return Err(IpcError::new(
            "pdf_asset_path_invalid",
            "asset path must be relative",
        ));
    }
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => result.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(IpcError::new(
                    "pdf_asset_path_invalid",
                    "asset path cannot escape the PDF root",
                ));
            }
        }
    }
    if result.as_os_str().is_empty() {
        return Err(IpcError::new(
            "pdf_asset_path_invalid",
            "asset path is empty",
        ));
    }
    Ok(result)
}

fn typst_error(error: CompileError) -> (&'static str, String) {
    match error {
        CompileError::Cancelled => (
            "pdf_cancelled",
            String::from("PDF compilation was cancelled"),
        ),
        CompileError::TimedOut { timeout_ms } => (
            "pdf_compile_timeout",
            format!("Typst exceeded the {timeout_ms} ms compilation timeout"),
        ),
        CompileError::Failed { status, stderr } => (
            "pdf_compile_failed",
            if stderr.is_empty() {
                format!("Typst exited with status {status}")
            } else {
                format!("Typst exited with status {status}: {stderr}")
            },
        ),
        CompileError::Spawn { path, detail } => {
            ("pdf_compiler_spawn_failed", format!("{path}: {detail}"))
        }
        CompileError::OutputMissing { path } => ("pdf_output_missing", path),
        CompileError::OutputEmpty { path } => ("pdf_output_empty", path),
        CompileError::OutputInvalid { path } => ("pdf_output_invalid", path),
    }
}

fn typst_engine_error(error: md_typst::Error) -> (&'static str, String) {
    let code = match error.reason() {
        md_typst::Reason::Cancelled => "pdf_cancelled",
        md_typst::Reason::Network => "pdf_engine_download_failed",
        md_typst::Reason::Manifest => "pdf_engine_manifest_invalid",
        md_typst::Reason::Integrity => "pdf_engine_integrity_failed",
        md_typst::Reason::Io => "pdf_engine_install_failed",
    };
    (code, error.to_string())
}

/// Only a native picker can select the archive. The renderer never gets
/// the selected file name or an API to read arbitrary paths.
#[tauri::command]
pub async fn import_typst_archive(app: AppHandle) -> Result<bool, IpcError> {
    use tauri_plugin_dialog::DialogExt as _;
    let home = app
        .path()
        .app_data_dir()
        .map_err(|e| IpcError::new("pdf_engine_install_failed", e.to_string()))?
        .join("typst");
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Typst 0.15.1", &["xz", "zip"])
            .blocking_pick_file()
        else {
            return Ok(false);
        };
        let path = file
            .into_path()
            .map_err(|e| IpcError::new("pdf_engine_install_failed", e.to_string()))?;
        ensure(
            &home,
            &md_typst::LocalArchive(&path),
            &EnsureOptions {
                force: true,
                triple: None,
            },
        )
        .map_err(|error| {
            let (code, message) = typst_engine_error(error);
            IpcError::new(code, message)
        })?;
        Ok(true)
    })
    .await
    .map_err(|e| IpcError::new("pdf_engine_install_failed", e.to_string()))?
}

fn temp_root(cache_dir: &Path, job_id: &str) -> Result<PathBuf, IpcError> {
    std::fs::create_dir_all(cache_dir)
        .map_err(|error| IpcError::io("pdf_temp_unavailable", &error, cache_dir))?;
    let root = cache_dir.join(format!("markdownbuddy-pdf-{job_id}"));
    std::fs::create_dir(&root)
        .map_err(|error| IpcError::io("pdf_temp_unavailable", &error, &root))?;
    Ok(root)
}

fn sibling_temp_path(target: &Path, job_id: &str, suffix: &str) -> Result<PathBuf, IpcError> {
    let parent = target
        .parent()
        .ok_or_else(|| IpcError::new("pdf_target_invalid", "PDF target has no parent directory"))?;
    let file_name = target
        .file_name()
        .ok_or_else(|| IpcError::new("pdf_target_invalid", "PDF target has no file name"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| IpcError::new("pdf_temp_unavailable", error.to_string()))?
        .as_nanos();
    let candidate = parent.join(format!(
        ".{}-markdownbuddy-{job_id}-{stamp}.{suffix}",
        file_name.to_string_lossy()
    ));
    if std::fs::symlink_metadata(&candidate).is_ok() {
        return Err(IpcError::new(
            "pdf_temp_unavailable",
            "a PDF export temporary path already exists",
        ));
    }
    Ok(candidate)
}

fn stage_assets(root: &Path, request: &StartPdfRequest) -> Result<(), IpcError> {
    for asset in &request.assets {
        let relative = safe_relative_path(&asset.relative_path)?;
        let target = root.join(relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| IpcError::io("pdf_asset_stage_failed", &error, parent))?;
        }
        std::fs::copy(&asset.source_path, &target).map_err(|error| {
            IpcError::io(
                "pdf_asset_stage_failed",
                &error,
                Path::new(&asset.source_path),
            )
        })?;
    }
    Ok(())
}

fn replace_output(temp: &Path, target: &Path, revision: &str) -> Result<u64, IpcError> {
    let metadata = std::fs::symlink_metadata(temp).map_err(|error| {
        let code = if error.kind() == std::io::ErrorKind::NotFound {
            "pdf_output_missing"
        } else {
            "pdf_output_replace_failed"
        };
        IpcError::io(code, &error, temp)
    })?;
    if !metadata.is_file() {
        return Err(IpcError::new(
            "pdf_output_replace_failed",
            "Invalid staged PDF",
        ));
    }
    md_fs::install_output(temp, target, revision).map_err(IpcError::from)
}

fn reserve_output(output_temp: &Path) -> Result<impl Fn() -> bool + '_, IpcError> {
    // Reserve a private sibling before handing it to Typst. Never unlink a
    // path that was independently replaced during cancellation or compilation.
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let reservation = options
        .open(output_temp)
        .map_err(|e| IpcError::io("pdf_temp_unavailable", &e, output_temp))?;
    Ok(move || -> bool {
        let (Ok(a), Ok(b)) = (
            reservation.metadata(),
            std::fs::symlink_metadata(output_temp),
        ) else {
            return false;
        };
        if !b.is_file() {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            a.dev() == b.dev() && a.ino() == b.ino()
        }
        #[cfg(not(unix))]
        {
            a.created().is_ok() && a.created().ok() == b.created().ok()
        }
    })
}

fn compile_job(
    job_id: &str,
    job: &Arc<PdfJob>,
    app_data_dir: &Path,
    cache_dir: &Path,
    resource_dir: &Path,
    request: StartPdfRequest,
) -> Result<(String, u64), IpcError> {
    let timeout = validate_request(&request)?;
    if job.cancel.load(Ordering::Acquire) {
        return Err(IpcError::new(
            "pdf_cancelled",
            "PDF compilation was cancelled",
        ));
    }

    md_fs::preflight_output(Path::new(&request.output_path), &request.revision)?;
    let engine_home = app_data_dir.join("typst");
    let engine = ensure(
        &engine_home,
        &md_typst::OfflineFirst {
            home: &engine_home,
            fallback: &HttpFetcher::with_cancellation(&job.cancel),
        },
        &EnsureOptions::default(),
    )
    .map_err(|error| {
        let (code, message) = typst_engine_error(error);
        IpcError::new(code, message)
    })?;
    set_engine_cache(job, engine.from_cache);
    if job.cancel.load(Ordering::Acquire) {
        return Err(IpcError::new(
            "pdf_cancelled",
            "PDF compilation was cancelled",
        ));
    }

    set_progress(job, PdfPhase::Staging, 30);
    let output_temp = sibling_temp_path(Path::new(&request.output_path), job_id, "pdf-tmp")?;
    let is_reserved = reserve_output(&output_temp)?;
    let root = temp_root(cache_dir, job_id).inspect_err(|_| {
        if is_reserved() {
            let _ = std::fs::remove_file(&output_temp);
        }
    })?;
    let result = (|| {
        stage_assets(&root, &request)?;
        let source = root.join("document.typ");
        std::fs::write(&source, request.typst_source.as_bytes())
            .map_err(|error| IpcError::io("pdf_source_write_failed", &error, &source))?;
        if job.cancel.load(Ordering::Acquire) {
            return Err(IpcError::new(
                "pdf_cancelled",
                "PDF compilation was cancelled",
            ));
        }

        let font_dir = resource_dir.join("fonts");
        let font_paths = if font_dir.is_dir() {
            vec![font_dir]
        } else {
            Vec::new()
        };
        set_progress(job, PdfPhase::Compiling, 55);
        let compile = CompileOptions {
            source,
            output: output_temp.clone(),
            root: root.clone(),
            font_paths,
            timeout,
        };
        if !is_reserved() {
            return Err(IpcError::new(
                "pdf_temp_unavailable",
                "PDF staging file changed",
            ));
        }
        let report = compile_pdf(&engine, &compile, &job.cancel).map_err(|error| {
            let (code, message) = typst_error(error);
            IpcError::new(code, message)
        })?;

        if job.cancel.load(Ordering::Acquire) {
            return Err(IpcError::new(
                "pdf_cancelled",
                "PDF compilation was cancelled",
            ));
        }
        set_progress(job, PdfPhase::Finalizing, 90);
        if !is_reserved() {
            return Err(IpcError::new(
                "pdf_temp_unavailable",
                "PDF staging file changed",
            ));
        }
        let bytes = replace_output(
            &report.output,
            Path::new(&request.output_path),
            &request.revision,
        )?;
        Ok((request.output_path, bytes))
    })();
    if result.as_ref().is_err_and(|e| e.code != "displaced_file") && is_reserved() {
        let _ = std::fs::remove_file(&output_temp);
    }
    let _ = std::fs::remove_dir_all(&root);
    result
}

fn spawn_job(
    jobs: Arc<PdfJobsInner>,
    job_id: String,
    job: Arc<PdfJob>,
    app_data_dir: PathBuf,
    cache_dir: PathBuf,
    resource_dir: PathBuf,
    request: StartPdfRequest,
) -> Result<(), IpcError> {
    let compile_job_id = job_id.clone();
    thread::Builder::new()
        .name(format!("markdownbuddy-pdf-{job_id}"))
        .spawn(move || {
            match compile_job(
                &compile_job_id,
                &job,
                &app_data_dir,
                &cache_dir,
                &resource_dir,
                request,
            ) {
                Ok((path, bytes)) => set_complete(&job, path, bytes),
                Err(error) if error.code == "pdf_cancelled" => set_cancelled(&job),
                Err(error) => set_failed(&job, error.code, error.message),
            }
        })
        .map(|_| ())
        .map_err(|error| {
            if let Ok(mut jobs) = jobs.jobs.lock() {
                jobs.remove(&job_id);
            }
            IpcError::new("pdf_job_spawn_failed", error.to_string())
        })
}

/// Start one asynchronous PDF compilation.
#[tauri::command]
pub fn start_pdf_export(
    app: AppHandle,
    state: State<'_, PdfJobs>,
    request: StartPdfRequest,
) -> Result<PdfStartReport, IpcError> {
    validate_request(&request)?;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| IpcError::new("pdf_engine_unavailable", error.to_string()))?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| IpcError::new("pdf_temp_unavailable", error.to_string()))?
        .join("exports");
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|error| IpcError::new("pdf_resources_unavailable", error.to_string()))?;

    let sequence = state.inner.next_id.fetch_add(1, Ordering::Relaxed);
    let job_id = format!("pdf-{}-{sequence}", std::process::id());
    let job = Arc::new(PdfJob {
        status: Mutex::new(new_status(&job_id)),
        cancel: AtomicBool::new(false),
    });
    lock(&state.inner.jobs)?.insert(job_id.clone(), job.clone());
    if let Err(error) = spawn_job(
        state.inner.clone(),
        job_id.clone(),
        job,
        app_data_dir,
        cache_dir,
        resource_dir,
        request,
    ) {
        let _ = lock(&state.inner.jobs).map(|mut jobs| jobs.remove(&job_id));
        return Err(error);
    }
    Ok(PdfStartReport { job_id })
}

/// Read the current state of a PDF compilation.
#[tauri::command]
pub fn pdf_export_status(
    state: State<'_, PdfJobs>,
    job_id: String,
) -> Result<PdfExportStatus, IpcError> {
    let job = lock(&state.inner.jobs)?
        .get(&job_id)
        .cloned()
        .ok_or_else(|| IpcError::new("pdf_job_not_found", "PDF export job was not found"))?;
    Ok(lock(&job.status)?.clone())
}

/// Request cancellation of a PDF compilation.
#[tauri::command]
pub fn cancel_pdf_export(state: State<'_, PdfJobs>, job_id: String) -> Result<(), IpcError> {
    let job = lock(&state.inner.jobs)?
        .get(&job_id)
        .cloned()
        .ok_or_else(|| IpcError::new("pdf_job_not_found", "PDF export job was not found"))?;
    request_cancel(&job);
    Ok(())
}

/// Remove a finished PDF job from memory.
#[tauri::command]
pub fn forget_pdf_export(state: State<'_, PdfJobs>, job_id: String) -> Result<(), IpcError> {
    let mut jobs = lock(&state.inner.jobs)?;
    let running = jobs
        .get(&job_id)
        .map(|job| lock(&job.status).map(|status| !status.done))
        .transpose()?
        .unwrap_or(false);
    if running {
        return Err(IpcError::new(
            "pdf_job_running",
            "cannot forget a running PDF job",
        ));
    }
    jobs.remove(&job_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "markdownbuddy-pdf-ipc-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("test directory should be writable");
        path
    }

    #[test]
    fn safe_relative_paths_reject_root_escape() {
        assert!(safe_relative_path("assets/diagram.png").is_ok());
        assert!(safe_relative_path("../secret").is_err());
        assert!(safe_relative_path("/absolute").is_err());
        assert!(safe_relative_path("").is_err());
    }

    #[test]
    fn timeout_is_bounded_and_has_a_default() {
        assert_eq!(
            validate_timeout(None).expect("default should work"),
            Duration::from_secs(120)
        );
        assert!(validate_timeout(Some(MIN_COMPILE_TIMEOUT_MS - 1)).is_err());
        assert!(validate_timeout(Some(MAX_COMPILE_TIMEOUT_MS + 1)).is_err());
    }

    #[test]
    fn output_replacement_keeps_the_target_directory_and_old_file_is_not_left_behind() {
        let dir = temp_dir("replace");
        let target = dir.join("note.pdf");
        let temp = dir.join(".note.pdf-output");
        std::fs::write(&target, b"old pdf").expect("old output should be writable");
        std::fs::write(&temp, b"%PDF-1.7 new pdf").expect("new output should be writable");

        let bytes = replace_output(&temp, &target, &md_fs::output_revision(&target).unwrap())
            .expect("replacement should succeed");

        assert_eq!(bytes, b"%PDF-1.7 new pdf".len() as u64);
        assert_eq!(
            std::fs::read(&target).expect("target should be readable"),
            b"%PDF-1.7 new pdf"
        );
        assert!(!temp.exists());
        let leftovers = std::fs::read_dir(&dir)
            .expect("directory should be readable")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("markdownbuddy-replace"))
            .collect::<Vec<_>>();
        assert!(
            leftovers.is_empty(),
            "replacement backup should be cleaned: {leftovers:?}"
        );
        std::fs::remove_dir_all(dir).expect("test directory should be removable");
    }

    #[test]
    fn a_missing_temporary_output_does_not_touch_an_existing_target() {
        let dir = temp_dir("missing-output");
        let target = dir.join("note.pdf");
        let missing = dir.join("missing.pdf-tmp");
        std::fs::write(&target, b"existing pdf").expect("old output should be writable");

        let error = replace_output(&missing, &target, &md_fs::output_revision(&target).unwrap())
            .expect_err("missing output should fail");

        assert_eq!(error.code, "pdf_output_missing");
        assert_eq!(
            std::fs::read(&target).expect("target should be readable"),
            b"existing pdf"
        );
        std::fs::remove_dir_all(dir).expect("test directory should be removable");
    }

    #[test]
    fn rejected_replacement_leaves_the_original_file_readable() {
        let dir = temp_dir("failed-replacement");
        let target = dir.join("note.pdf");
        let invalid_temp = dir.join("new.pdf-tmp");
        std::fs::write(&target, b"previous PDF").unwrap();
        // An existing regular file cannot be replaced by a directory on any target.
        std::fs::create_dir(&invalid_temp).unwrap();
        let error = replace_output(
            &invalid_temp,
            &target,
            &md_fs::output_revision(&target).unwrap(),
        )
        .unwrap_err();
        assert_eq!(error.code, "pdf_output_replace_failed");
        assert_eq!(std::fs::read(&target).unwrap(), b"previous PDF");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sibling_temp_path_is_next_to_the_target_and_does_not_equal_it() {
        let dir = temp_dir("sibling");
        let target = dir.join("nested").join("note.pdf");
        std::fs::create_dir_all(target.parent().expect("target should have a parent"))
            .expect("nested target directory should be writable");

        let temp =
            sibling_temp_path(&target, "pdf-1", "pdf-tmp").expect("temp path should be built");

        assert_eq!(temp.parent(), target.parent());
        assert_ne!(temp, target);
        assert!(
            temp.file_name()
                .expect("temp should have a name")
                .to_string_lossy()
                .contains("pdf-1")
        );
        std::fs::remove_dir_all(dir).expect("test directory should be removable");
    }
}
