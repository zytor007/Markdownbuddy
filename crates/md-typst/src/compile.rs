//! Verified Typst engine -> PDF compilation.
//!
//! This module owns the only process boundary in the export path. The caller
//! supplies an [`Engine`] that already passed the manifest, archive, and binary
//! hash checks; this layer only builds a constrained `typst compile` command,
//! drains diagnostics, and makes cancellation / timeout observable.

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::Engine;

/// The default upper bound for one local Typst compilation.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

const POLL_INTERVAL: Duration = Duration::from_millis(20);

type StderrReader = JoinHandle<std::io::Result<Vec<u8>>>;
type SpawnedProcess = (Child, StderrReader);

/// Inputs for one PDF compilation.
#[derive(Debug, Clone)]
pub struct CompileOptions {
    /// The generated `.typ` source file.
    pub source: PathBuf,
    /// A temporary output path. The desktop layer commits it to the user path
    /// only after this function reports success.
    pub output: PathBuf,
    /// Typst project root. Absolute paths are resolved below this directory.
    pub root: PathBuf,
    /// Additional font directories, usually the bundled CJK subset.
    pub font_paths: Vec<PathBuf>,
    /// Maximum process lifetime.
    pub timeout: Duration,
}

/// A successful compilation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompileReport {
    /// The temporary PDF path produced by Typst.
    pub output: PathBuf,
    /// Number of bytes in the verified output file.
    pub bytes_written: u64,
    /// Captured Typst stderr. Warnings are kept for diagnostics.
    pub stderr: String,
    /// Wall-clock duration of the process.
    pub duration: Duration,
}

/// Why a Typst process did not produce a PDF.
#[derive(Debug, thiserror::Error)]
pub enum CompileError {
    /// The process could not be started or its pipes could not be read.
    #[error("failed to start Typst at {path}: {detail}")]
    Spawn {
        /// Executable path.
        path: String,
        /// OS diagnostic.
        detail: String,
    },
    /// The caller requested cancellation and the child was terminated.
    #[error("Typst compilation was cancelled")]
    Cancelled,
    /// The child exceeded the configured upper bound.
    #[error("Typst compilation timed out after {timeout_ms} ms")]
    TimedOut {
        /// Configured timeout in milliseconds.
        timeout_ms: u128,
    },
    /// Typst returned a non-zero exit code.
    #[error("Typst compilation failed (status {status}): {stderr}")]
    Failed {
        /// Exit code, or `-1` when the process was terminated by a signal.
        status: i32,
        /// Captured stderr, trimmed for a stable diagnostic.
        stderr: String,
    },
    /// Typst exited successfully but did not create the requested output.
    #[error("Typst did not create the PDF at {path}")]
    OutputMissing {
        /// Expected output path.
        path: String,
    },
    /// Typst created an empty file, which is never a valid PDF.
    #[error("Typst created an empty PDF at {path}")]
    OutputEmpty {
        /// Output path.
        path: String,
    },
    /// The output does not start with the PDF signature.
    #[error("Typst output is not a PDF: {path}")]
    OutputInvalid {
        /// Output path.
        path: String,
    },
}

/// Compile one generated Typst source file into a PDF.
///
/// `cancel` is intentionally an atomic flag rather than a channel: Tauri's
/// cancel command can set it without waiting for or borrowing the worker
/// thread. The process is polled in small intervals so cancellation and the
/// timeout have deterministic upper bounds.
pub fn compile_pdf(
    engine: &Engine,
    options: &CompileOptions,
    cancel: &AtomicBool,
) -> Result<CompileReport, CompileError> {
    let started = Instant::now();
    let (mut child, stderr_thread) = spawn_process(engine, options)?;
    let (status, stderr) = wait_process(
        &mut child,
        stderr_thread,
        cancel,
        options.timeout,
        &engine.binary,
    )?;

    if !status.success() {
        return Err(CompileError::Failed {
            status: status.code().unwrap_or(-1),
            stderr,
        });
    }

    let bytes_written = verify_pdf(&options.output)?;
    Ok(CompileReport {
        output: options.output.clone(),
        bytes_written,
        stderr,
        duration: started.elapsed(),
    })
}

fn spawn_process(
    engine: &Engine,
    options: &CompileOptions,
) -> Result<SpawnedProcess, CompileError> {
    let mut command = Command::new(&engine.binary);
    command
        .arg("compile")
        .arg("--format")
        .arg("pdf")
        .arg("--root")
        .arg(&options.root);

    if !options.font_paths.is_empty() {
        let separator = if cfg!(windows) { ";" } else { ":" };
        let paths = options
            .font_paths
            .iter()
            .map(|path| path.to_string_lossy())
            .collect::<Vec<_>>()
            .join(separator);
        command.arg("--font-path").arg(paths);
    }

    let mut child = command
        .arg(&options.source)
        .arg(&options.output)
        .current_dir(&options.root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| CompileError::Spawn {
            path: engine.binary.display().to_string(),
            detail: error.to_string(),
        })?;

    let stderr = child.stderr.take().ok_or_else(|| CompileError::Spawn {
        path: engine.binary.display().to_string(),
        detail: String::from("Typst stderr pipe was unavailable"),
    })?;
    let stderr_thread = thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut reader = stderr;
        reader.read_to_end(&mut bytes).map(|_| bytes)
    });
    Ok((child, stderr_thread))
}

fn wait_process(
    child: &mut Child,
    stderr_thread: StderrReader,
    cancel: &AtomicBool,
    timeout: Duration,
    binary: &Path,
) -> Result<(ExitStatus, String), CompileError> {
    let started = Instant::now();
    let outcome = loop {
        if cancel.load(Ordering::Acquire) {
            terminate(child);
            break Err(CompileError::Cancelled);
        }

        if started.elapsed() >= timeout {
            terminate(child);
            break Err(CompileError::TimedOut {
                timeout_ms: timeout.as_millis(),
            });
        }

        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => thread::sleep(POLL_INTERVAL),
            Err(error) => {
                terminate(child);
                break Err(CompileError::Spawn {
                    path: binary.display().to_string(),
                    detail: error.to_string(),
                });
            }
        }
    };

    let stderr = stderr_thread
        .join()
        .map_err(|_| CompileError::Spawn {
            path: binary.display().to_string(),
            detail: String::from("Typst stderr reader panicked"),
        })?
        .map_err(|error| CompileError::Spawn {
            path: binary.display().to_string(),
            detail: error.to_string(),
        })?;
    Ok((outcome?, String::from_utf8_lossy(&stderr).trim().to_owned()))
}

fn verify_pdf(output: &Path) -> Result<u64, CompileError> {
    let metadata = std::fs::metadata(output).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            CompileError::OutputMissing {
                path: output.display().to_string(),
            }
        } else {
            CompileError::Spawn {
                path: output.display().to_string(),
                detail: error.to_string(),
            }
        }
    })?;
    if metadata.len() == 0 {
        return Err(CompileError::OutputEmpty {
            path: output.display().to_string(),
        });
    }

    let mut header = [0_u8; 5];
    let mut file = std::fs::File::open(output).map_err(|error| CompileError::Spawn {
        path: output.display().to_string(),
        detail: error.to_string(),
    })?;
    file.read_exact(&mut header)
        .map_err(|error| CompileError::Spawn {
            path: output.display().to_string(),
            detail: error.to_string(),
        })?;
    if &header != b"%PDF-" {
        return Err(CompileError::OutputInvalid {
            path: output.display().to_string(),
        });
    }
    Ok(metadata.len())
}

fn terminate(child: &mut std::process::Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

    use super::*;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;

    #[cfg(unix)]
    fn fixture_engine(dir: &Path) -> Engine {
        use std::os::unix::fs::PermissionsExt as _;
        let script = dir.join("typst-fixture.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\nlast=\"\"\nfor arg in \"$@\"; do last=\"$arg\"; done\nprintf '%%PDF-1.7 fixture\\n' > \"$last\"\n",
        )
        .expect("fixture script should be writable");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("fixture script should be executable");
        Engine {
            version: String::from("fixture"),
            triple: String::from("fixture"),
            dir: dir.to_owned(),
            binary: script,
            attribution: Vec::new(),
            from_cache: true,
        }
    }

    #[cfg(unix)]
    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "markdownbuddy-md-typst-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("temp dir should be writable");
        path
    }

    #[cfg(unix)]
    #[test]
    fn compile_accepts_a_verified_engine_and_checks_the_pdf_signature() {
        let dir = temp_dir("success");
        let engine = fixture_engine(&dir);
        let source = dir.join("document.typ");
        let output = dir.join("document.pdf");
        std::fs::write(&source, "= 标题\n").expect("source should be writable");

        let report = compile_pdf(
            &engine,
            &CompileOptions {
                source,
                output: output.clone(),
                root: dir.clone(),
                font_paths: Vec::new(),
                timeout: DEFAULT_TIMEOUT,
            },
            &AtomicBool::new(false),
        )
        .expect("fixture compile should succeed");

        assert_eq!(report.output, output);
        assert!(report.bytes_written > 5);
        assert!(report.stderr.is_empty());
        std::fs::remove_dir_all(dir).expect("temp dir should be removable");
    }

    #[cfg(unix)]
    #[test]
    fn compile_reports_nonzero_status_and_stderr() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = temp_dir("failure");
        let script = dir.join("typst-failing.sh");
        std::fs::write(&script, "#!/bin/sh\necho 'bad source' >&2\nexit 7\n")
            .expect("fixture script should be writable");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("fixture script should be executable");
        let engine = Engine {
            version: String::from("fixture"),
            triple: String::from("fixture"),
            dir: dir.clone(),
            binary: script,
            attribution: Vec::new(),
            from_cache: true,
        };
        let error = compile_pdf(
            &engine,
            &CompileOptions {
                source: dir.join("document.typ"),
                output: dir.join("document.pdf"),
                root: dir.clone(),
                font_paths: Vec::new(),
                timeout: DEFAULT_TIMEOUT,
            },
            &AtomicBool::new(false),
        )
        .expect_err("failing fixture should be reported");
        assert!(
            matches!(error, CompileError::Failed { status: 7, ref stderr } if stderr == "bad source")
        );
        std::fs::remove_dir_all(dir).expect("temp dir should be removable");
    }

    #[cfg(unix)]
    #[test]
    fn compile_terminates_a_running_process_when_cancelled() {
        use std::sync::Arc;
        use std::time::Duration;

        use std::os::unix::fs::PermissionsExt as _;
        let dir = temp_dir("cancel");
        let script = dir.join("typst-loop.sh");
        std::fs::write(&script, "#!/bin/sh\nwhile :; do :; done\n")
            .expect("fixture script should be writable");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("fixture script should be executable");
        let engine = Engine {
            version: String::from("fixture"),
            triple: String::from("fixture"),
            dir: dir.clone(),
            binary: script,
            attribution: Vec::new(),
            from_cache: true,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_cancel = Arc::clone(&cancel);
        let cleanup_dir = dir.clone();
        let source = dir.join("document.typ");
        let output = dir.join("document.pdf");
        std::fs::write(&source, "= cancel\n").expect("source should be writable");
        let worker = std::thread::spawn(move || {
            compile_pdf(
                &engine,
                &CompileOptions {
                    source,
                    output,
                    root: dir,
                    font_paths: Vec::new(),
                    timeout: DEFAULT_TIMEOUT,
                },
                &worker_cancel,
            )
        });

        std::thread::sleep(Duration::from_millis(50));
        cancel.store(true, Ordering::Release);
        let error = worker
            .join()
            .expect("compile worker should join")
            .expect_err("cancel should win");

        assert!(matches!(error, CompileError::Cancelled));
        std::fs::remove_dir_all(cleanup_dir).expect("temp dir should be removable");
    }

    #[cfg(unix)]
    #[test]
    fn compile_terminates_a_running_process_when_the_timeout_expires() {
        use std::os::unix::fs::PermissionsExt as _;

        let dir = temp_dir("timeout");
        let script = dir.join("typst-loop.sh");
        std::fs::write(&script, "#!/bin/sh\nwhile :; do :; done\n")
            .expect("fixture script should be writable");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("fixture script should be executable");
        let engine = Engine {
            version: String::from("fixture"),
            triple: String::from("fixture"),
            dir: dir.clone(),
            binary: script,
            attribution: Vec::new(),
            from_cache: true,
        };
        let error = compile_pdf(
            &engine,
            &CompileOptions {
                source: dir.join("document.typ"),
                output: dir.join("document.pdf"),
                root: dir.clone(),
                font_paths: Vec::new(),
                timeout: Duration::from_millis(50),
            },
            &AtomicBool::new(false),
        )
        .expect_err("timeout should win");

        assert!(matches!(error, CompileError::TimedOut { timeout_ms: 50 }));
        std::fs::remove_dir_all(dir).expect("temp dir should be removable");
    }
}
