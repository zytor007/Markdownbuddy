//! 原子写入 + 写后回读校验。
//!
//! "保存"这个动作有两种失败方式，后果完全不同：
//!
//! * **失败得很明显** —— 磁盘满、没权限、文件被占用。用户会看到报错，重新保存即可。
//! * **失败得静悄悄** —— 写了一半断电，文件变成半截 Markdown；或者写下去的字节
//!   和预期不一样，用户以为存好了，下次打开才发现内容不对。
//!
//! 第二种是毁灭性的，所以这里的流程刻意做得"啰嗦"：
//!
//! ```text
//! 写同目录临时文件 → flush → fsync → 套用原权限 → 复核目标 → rename 覆盖 → fsync 目录 → 回读逐字节比对
//! ```
//!
//! 每一步都在消除一种失败模式：
//!
//! * **同目录**：`rename` 只在同一个文件系统内才是原子的。跨设备会退化成"复制 + 删除"，
//!   那正是我们要避免的非原子行为。
//! * **fsync 在 rename 之前**：保证数据先落盘，再让目录项指向它。否则断电后可能
//!   rename 已生效、内容还在缓存里，得到一个空文件。
//! * **先套权限再 rename**：`chmod 600` 的私密笔记不能被改回 644。rename 之后就没有
//!   原文件可参考了，所以权限必须在替换前就位。
//! * **替换前复核目标**：文档保存会重新检查打开时记录的字节摘要，避免编码和临时文件
//!   写入期间发生的外部修改被静默覆盖。复核与 `rename` 之间仍有极短的跨进程竞态。
//! * **fsync 目录**：`rename` 本身也是要落盘的元数据变更。
//! * **回读比对**：这是最后一道防线。前面每一步都正确，也可能被别的进程、杀毒软件、
//!   同步盘客户端插一脚。比对不过就直接报错，绝不假装成功。
//!
//! 替换前失败时，临时文件由 RAII 守卫清理，目标文件不会被本次操作替换。替换后回读
//! 校验若失败，会返回错误，但目标可能已经更新。此时不尝试回滚，以免覆盖第三方随后写入的内容。

use std::fs;
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sha2::{Digest, Sha256};

use crate::Result;
use crate::error::Error;

/// 同一进程内并发写入时的临时文件序号，避免撞名。
static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 回读校验的分块大小。定长分块让校验的内存占用与文件大小无关。
const VERIFY_CHUNK: usize = 64 * 1024;

/// 临时文件名里保留的原文件名长度上限。
///
/// 文件名长度在多数文件系统上有 255 字节的上限，而临时名还要加后缀，
/// 所以这里对原文件名做一次截断。截断按字符而非字节，避免把一个
/// 多字节字符切成两半。
const MAX_STEM_CHARS: usize = 48;

/// 原子写入的行为开关。
#[derive(Debug, Clone, Copy)]
pub(crate) struct WriteOptions {
    /// 写入后回读文件、逐字节比对。
    pub verify: bool,
    /// 尽量保留原文件的权限位。
    pub preserve_permissions: bool,
}

/// What must still be true immediately before an existing document is replaced.
#[derive(Debug, Clone, Copy)]
pub(crate) enum TargetExpectation<'a> {
    /// The caller deliberately permits replacing whatever is at the destination.
    Unconditional,
    /// The destination was absent when the document was created.
    Missing,
    /// The destination still contains the exact bytes that were opened or saved.
    Sha256(&'a str),
}

impl Default for WriteOptions {
    fn default() -> Self {
        Self {
            verify: true,
            preserve_permissions: true,
        }
    }
}

/// 原子地把 `bytes` 写到 `path`。
///
/// 这是给**非文档文件**用的窄入口 —— 会话状态、最近文件、缓存这类小文件。
/// 它们和文档一样怕"写一半"（下次启动读到半截 JSON 就全废了），但不需要
/// 行尾 / 编码那一套内容加工，所以只是借用上面的落盘流程。
///
/// 与 [`crate::Document::save`] 的区别只有一个：这里不做任何内容层面的解释，
/// 给什么字节就写什么字节。
///
/// # 错误
///
/// 父目录不存在、无写权限、磁盘满，或回读校验不一致时返回 [`Error`]。
/// 替换前失败时，目标路径不会被本次操作替换。替换后回读校验若失败，会返回错误，
/// 但磁盘文件可能已经更新，且不会尝试回滚。
pub fn write_bytes(path: impl AsRef<Path>, bytes: &[u8]) -> Result<()> {
    write_atomic(path.as_ref(), bytes, WriteOptions::default())
}

/// 把 `bytes` 原子地写到 `path`。
///
/// 成功返回时，磁盘上的内容已经过回读校验，与 `bytes` 逐字节相同。
/// 替换前失败时，目标路径不会被本次操作替换。替换后回读校验若失败，会返回错误，
/// 但磁盘文件可能已经更新，且不会尝试回滚。
pub(crate) fn write_atomic(path: &Path, bytes: &[u8], opts: WriteOptions) -> Result<()> {
    write_atomic_with_expectation(path, bytes, opts, TargetExpectation::Unconditional)
}

/// Atomically write `bytes` only if the destination still matches its expected state.
///
/// The check runs after the temporary file is fully written and synced, immediately before
/// the replacement. It narrows the window in which a concurrent editor could be overwritten,
/// although the check and rename cannot be combined into a cross-process compare-and-swap.
pub(crate) fn write_atomic_with_expectation(
    path: &Path,
    bytes: &[u8],
    opts: WriteOptions,
    expectation: TargetExpectation<'_>,
) -> Result<()> {
    write_atomic_inner(path, bytes, opts, expectation, |_| Ok(()))
}

fn write_atomic_inner(
    path: &Path,
    bytes: &[u8],
    opts: WriteOptions,
    expectation: TargetExpectation<'_>,
    before_replace: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    // 用户把笔记软链到 iCloud / Dropbox 目录是常见做法。直接 rename 会把软链
    // 本身替换成一个普通文件，等于悄悄断开链接。所以先解析到真实路径。
    let target = resolve_target(path)?;

    let dir = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map_or_else(|| PathBuf::from("."), Path::to_path_buf);

    // 权限要在替换**之前**取好：rename 之后原文件就没了。
    let original_perms = if opts.preserve_permissions {
        fs::metadata(&target).ok().map(|meta| meta.permissions())
    } else {
        None
    };

    let temp = temp_path(&dir, &target);
    // rename 成功后临时文件就不存在了；中途任何一步失败，守卫会负责清掉它。
    let mut guard = TempGuard::new(temp.clone());

    // 1. 写临时文件并落盘。
    {
        let mut file = fs::File::create(&temp).map_err(|source| write_err(&target, source))?;
        file.write_all(bytes)
            .map_err(|source| write_err(&target, source))?;
        file.flush().map_err(|source| write_err(&target, source))?;
        file.sync_all()
            .map_err(|source| write_err(&target, source))?;
    }

    // 2. 套用原文件权限。失败不致命：权限不是数据，下次保存还会再试。
    if let Some(perms) = original_perms {
        let _ = fs::set_permissions(&temp, perms);
    }

    // 3. 在提交点重新校验。大文件的编码与临时文件写入可能耗时，不能只依赖
    // IPC 层在保存开始时做的快照检查。
    before_replace(&target)?;
    verify_expectation(&target, expectation)?;

    // 4. 原子替换。
    fs::rename(&temp, &target).map_err(|source| write_err(&target, source))?;
    guard.disarm();

    // 5. 让目录项本身也落盘。
    sync_dir(&dir);

    // 6. 最后一道防线。
    if opts.verify {
        verify(&target, bytes)?;
    }

    Ok(())
}

fn verify_expectation(path: &Path, expectation: TargetExpectation<'_>) -> Result<()> {
    match expectation {
        TargetExpectation::Unconditional => Ok(()),
        TargetExpectation::Missing => match fs::symlink_metadata(path) {
            Ok(_) => Err(Error::FileChanged {
                path: path.to_path_buf(),
            }),
            Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(read_err(path, source)),
        },
        TargetExpectation::Sha256(expected) => {
            let actual = file_sha256(path)?;
            if actual == expected {
                Ok(())
            } else {
                Err(Error::FileChanged {
                    path: path.to_path_buf(),
                })
            }
        }
    }
}

fn file_sha256(path: &Path) -> Result<String> {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
            return Err(Error::FileChanged {
                path: path.to_path_buf(),
            });
        }
        Err(source) => return Err(read_err(path, source)),
    };
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; VERIFY_CHUNK].into_boxed_slice();
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|source| read_err(path, source))?;
        if read == 0 {
            break;
        }
        let Some(chunk) = buffer.get(..read) else {
            return Err(read_err(
                path,
                std::io::Error::other("file reader returned more bytes than the buffer capacity"),
            ));
        };
        digest.update(chunk);
    }
    Ok(format!("{:x}", digest.finalize()))
}

/// Compare two paths that may not both exist yet, resolving aliases in their parent folders.
pub(crate) fn same_document_path(left: &Path, right: &Path) -> bool {
    left == right
        || comparison_path(left)
            .zip(comparison_path(right))
            .is_some_and(|(left, right)| left == right)
}

fn comparison_path(path: &Path) -> Option<PathBuf> {
    if let Ok(canonical) = path.canonicalize() {
        return Some(canonical);
    }
    let parent = path.parent()?.canonicalize().ok()?;
    Some(parent.join(path.file_name()?))
}

/// 回读 `path` 并与 `expected` 逐字节比对。
///
/// 分块读取，因此校验 10 MB 文档与校验 10 KB 文档的内存占用相同。
/// 长度先比一次，既省掉多数不一致场景的读取，也避免下面的切片越界。
pub(crate) fn verify(path: &Path, expected: &[u8]) -> Result<()> {
    let mut file = fs::File::open(path).map_err(|source| read_err(path, source))?;

    let actual_len = file
        .metadata()
        .map_err(|source| read_err(path, source))?
        .len();
    if actual_len != expected.len() as u64 {
        return Err(mismatch(path));
    }

    let mut buf = vec![0_u8; VERIFY_CHUNK];
    let mut offset = 0_usize;

    loop {
        let n = file
            .read(&mut buf)
            .map_err(|source| read_err(path, source))?;
        if n == 0 {
            break;
        }

        let (Some(chunk), Some(want)) =
            (buf.get(..n), expected.get(offset..offset.saturating_add(n)))
        else {
            return Err(mismatch(path));
        };
        if chunk != want {
            return Err(mismatch(path));
        }

        offset = offset.saturating_add(n);
    }

    if offset != expected.len() {
        return Err(mismatch(path));
    }

    Ok(())
}

/// 若 `path` 是软链，返回它指向的真实路径；否则原样返回。
///
/// `symlink_metadata` 不会跟随软链，所以它能准确回答"这一项本身是不是软链"。
fn resolve_target(path: &Path) -> Result<PathBuf> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::canonicalize(path).map_err(|source| read_err(path, source))
        }
        // 文件不存在（新建）或不是软链：原样使用。
        _ => Ok(path.to_path_buf()),
    }
}

/// 在 `dir` 下为 `target` 造一个临时文件名。
///
/// 前缀点号：macOS / Linux 上默认隐藏，用户不会看见一闪而过的临时文件。
/// 后缀带上 pid 与序号：同机多进程、同进程多线程都不会撞名。
fn temp_path(dir: &Path, target: &Path) -> PathBuf {
    let stem = target
        .file_name()
        .and_then(|name| name.to_str())
        .map_or_else(|| "untitled".to_owned(), short_stem);
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();

    dir.join(format!(".{stem}.mb-{pid}-{seq}.tmp"))
}

/// 按字符截断过长的文件名，给临时名后缀留出空间。
fn short_stem(name: &str) -> String {
    if name.chars().count() <= MAX_STEM_CHARS {
        return name.to_owned();
    }
    name.chars().take(MAX_STEM_CHARS).collect()
}

/// 让目录项本身也落盘（仅 Unix 需要，且失败可忽略）。
///
/// 目录不可读也能 `open` 到 fd，所以这里不需要任何额外权限。
#[cfg(unix)]
fn sync_dir(dir: &Path) {
    if let Ok(handle) = fs::File::open(dir) {
        let _ = handle.sync_all();
    }
}

/// Windows 上没有"fsync 目录"这个操作，`rename` 的元数据由文件系统保证。
#[cfg(not(unix))]
fn sync_dir(_dir: &Path) {}

fn write_err(path: &Path, source: std::io::Error) -> Error {
    Error::Write {
        path: path.to_path_buf(),
        source,
    }
}

fn read_err(path: &Path, source: std::io::Error) -> Error {
    Error::Read {
        path: path.to_path_buf(),
        source,
    }
}

fn mismatch(path: &Path) -> Error {
    Error::VerifyMismatch {
        path: path.to_path_buf(),
    }
}

/// 临时文件的 RAII 守卫：只要没有显式 `disarm`，离开作用域就把它删掉。
///
/// 写盘路径上有十几个 `?`，手工在每个分支清理临时文件迟早会漏。
#[derive(Debug)]
struct TempGuard {
    path: PathBuf,
    armed: bool,
}

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    /// 声明"临时文件已经不在这个路径上了"，撤销清理责任。
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use super::*;
    use crate::testutil::TempDir;

    /// 目录里除目标文件外，不该留下任何东西。
    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn writes_a_new_file() {
        let dir = TempDir::new("atomic-new");
        let path = dir.path().join("note.md");

        write_atomic(&path, b"# hello\n", WriteOptions::default()).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"# hello\n");
        assert_eq!(entries(dir.path()), vec!["note.md"]);
    }

    #[test]
    fn overwrites_an_existing_file_of_different_length() {
        let dir = TempDir::new("atomic-overwrite");
        let path = dir.path().join("note.md");

        fs::write(&path, b"a much longer original content\n").unwrap();
        write_atomic(&path, b"short", WriteOptions::default()).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"short");
        assert_eq!(entries(dir.path()), vec!["note.md"]);
    }

    #[test]
    fn guarded_write_detects_a_competing_edit_at_the_replace_boundary() {
        let dir = TempDir::new("atomic-concurrent-edit");
        let path = dir.path().join("note.md");
        fs::write(&path, b"opened version\n").unwrap();
        let expected = format!("{:x}", Sha256::digest(b"opened version\n"));

        let error = write_atomic_inner(
            &path,
            b"my edited version\n",
            WriteOptions::default(),
            TargetExpectation::Sha256(&expected),
            |target| {
                fs::write(target, b"external editor version\n")
                    .map_err(|source| write_err(target, source))
            },
        )
        .unwrap_err();

        assert_eq!(error.code(), "file_changed_on_disk");
        assert_eq!(fs::read(&path).unwrap(), b"external editor version\n");
        assert_eq!(entries(dir.path()), vec!["note.md"]);
    }

    #[test]
    fn guarded_create_does_not_replace_a_file_created_after_selection() {
        let dir = TempDir::new("atomic-concurrent-create");
        let path = dir.path().join("new.md");

        let error = write_atomic_inner(
            &path,
            b"my new document\n",
            WriteOptions::default(),
            TargetExpectation::Missing,
            |target| {
                fs::write(target, b"another process created this\n")
                    .map_err(|source| write_err(target, source))
            },
        )
        .unwrap_err();

        assert_eq!(error.code(), "file_changed_on_disk");
        assert_eq!(fs::read(&path).unwrap(), b"another process created this\n");
        assert_eq!(entries(dir.path()), vec!["new.md"]);
    }

    #[test]
    fn no_temp_file_survives_a_successful_write() {
        let dir = TempDir::new("atomic-clean");
        let path = dir.path().join(".hidden.md");

        for _ in 0..8 {
            write_atomic(&path, b"content\n", WriteOptions::default()).unwrap();
        }

        assert_eq!(entries(dir.path()), vec![".hidden.md"]);
    }

    #[test]
    fn empty_content_round_trips() {
        let dir = TempDir::new("atomic-empty");
        let path = dir.path().join("empty.md");

        write_atomic(&path, b"", WriteOptions::default()).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"");
        assert!(verify(&path, b"").is_ok());
    }

    #[test]
    fn verify_detects_a_mismatch() {
        let dir = TempDir::new("atomic-verify");
        let path = dir.path().join("note.md");

        fs::write(&path, b"actual\n").unwrap();

        // 长度相同但内容不同
        assert!(matches!(
            verify(&path, b"expect\n"),
            Err(Error::VerifyMismatch { .. })
        ));
        // 长度不同
        assert!(matches!(
            verify(&path, b"actual longer\n"),
            Err(Error::VerifyMismatch { .. })
        ));
        // 内容一致
        assert!(verify(&path, b"actual\n").is_ok());
    }

    #[test]
    fn verify_reports_a_read_error_for_a_missing_file() {
        let dir = TempDir::new("atomic-verify-missing");
        let path = dir.path().join("nope.md");

        assert!(matches!(verify(&path, b"x"), Err(Error::Read { .. })));
    }

    #[test]
    fn a_failing_write_leaves_the_original_untouched() {
        let dir = TempDir::new("atomic-untouched");
        let path = dir.path().join("note.md");
        fs::write(&path, b"original\n").unwrap();

        // 目标路径的父目录不存在，写临时文件必然失败。
        let bad = dir.path().join("no-such-dir").join("note.md");
        assert!(matches!(
            write_atomic(&bad, b"anything", WriteOptions::default()),
            Err(Error::Write { .. })
        ));

        assert_eq!(fs::read(&path).unwrap(), b"original\n");
    }

    #[test]
    fn long_file_names_do_not_overflow_the_temp_name() {
        let dir = TempDir::new("atomic-longname");
        let name = format!("{}.md", "很长的文件名".repeat(20));
        let path = dir.path().join(&name);

        write_atomic(&path, b"x", WriteOptions::default()).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"x");
        assert_eq!(entries(dir.path()), vec![name]);
    }

    #[cfg(unix)]
    #[test]
    fn permissions_are_preserved() {
        use std::os::unix::fs::PermissionsExt as _;

        let dir = TempDir::new("atomic-perms");
        let path = dir.path().join("secret.md");
        fs::write(&path, b"private\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();

        write_atomic(&path, b"still private\n", WriteOptions::default()).unwrap();

        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "a private note must not become world-readable");
        assert_eq!(fs::read(&path).unwrap(), b"still private\n");
    }

    #[cfg(unix)]
    #[test]
    fn writing_through_a_symlink_keeps_the_symlink() {
        let dir = TempDir::new("atomic-symlink");
        let real = dir.path().join("real.md");
        let link = dir.path().join("link.md");

        fs::write(&real, b"before\n").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"after\n", WriteOptions::default()).unwrap();

        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the symlink must survive; replacing it would silently break the user's setup"
        );
        assert_eq!(fs::read(&real).unwrap(), b"after\n");
    }

    #[test]
    fn writing_without_verification_still_writes() {
        let dir = TempDir::new("atomic-noverify");
        let path = dir.path().join("note.md");

        let opts = WriteOptions {
            verify: false,
            preserve_permissions: false,
        };
        write_atomic(&path, b"plain\n", opts).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"plain\n");
    }
}
