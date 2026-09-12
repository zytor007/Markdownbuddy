//! 测试可用的小工具。
//!
//! 这里刻意不依赖 `tempfile` 之类的 crate：文件层要在"离线也能跑"
//! 的前提下保证质量，多一个依赖就多一个拉取失败的理由。
//!
//! 默认**不编译**。本仓库内的其它 crate（例如桌面外壳）需要时，用
//! `features = ["test-util"]` 打开 —— 与其各处各抄一份临时目录实现，
//! 不如让这一份成为唯一的。外部使用者不会看到这个模块。

// 测试辅助代码里 panic 就是正确的失败方式 —— 用例失败要立刻炸，
// 而不是把错误层层往上抛。工作区的 `deny` 针对的是产品代码。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(0);

/// 一个测试专用的临时目录，析构时递归删除。
#[derive(Debug)]
pub struct TempDir {
    path: PathBuf,
}

impl TempDir {
    /// 建一个名字里带 `tag` 的临时目录，便于失败时辨认是哪个用例。
    #[must_use]
    pub fn new(tag: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();

        let mut path = std::env::temp_dir();
        path.push(format!("mb-{tag}-{pid}-{seq}"));

        // 撞名几乎不可能，真撞上说明上一个用例崩了没清理干净，重建即可。
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("failed to create the temp dir");

        Self { path }
    }

    /// 目录路径。
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 目录下的文件路径。
    #[must_use]
    pub fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // `remove_dir_all` 不会跟随软链，所以用例里造软链是安全的。
        let _ = std::fs::remove_dir_all(&self.path);
    }
}
