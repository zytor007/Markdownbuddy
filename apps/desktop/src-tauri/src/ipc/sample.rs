//! 内置样例文档入口。
//!
//! 空状态需要一个不依赖用户先准备文件的真实入口。样例写入应用缓存目录，
//! 然后继续走普通的 `open_document` 路径，因此阅读、编辑、保存和导出都与
//! 用户自己的 Markdown 使用同一套字节层和渲染链路。

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use tauri::{AppHandle, Manager as _};

use crate::error::IpcError;

const SAMPLE_FILE_NAME: &str = "MarkdownBuddy-sample.md";

const SAMPLE_TEXT: &str = r#"<!-- MarkdownBuddy sample v1 -->
# MarkdownBuddy 样例

这份文档用一页内容展示阅读器的主要能力：**中文与 English 混排**、表格、代码、公式和图表。

## 表格与任务列表

| 内容 | 状态 | 备注 |
| --- | --- | --- |
| 本地文件 | ✅ | 保留原始字节 |
| 表格交互 | ✅ | 可排序、筛选、复制 |
| PDF 导出 | ✅ | 快档使用系统打印，好档与精档使用 Typst |

- [x] 打开本地 Markdown
- [x] 在阅读 / 编辑 / 源码之间切换
- [ ] 在真实设备上完成跨平台发布验收

## 代码与公式

```ts
export function greeting(name: string): string {
  return `Hello, ${name}`;
}
```

行内公式：$E = mc^2$。

块级公式：

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

## Mermaid

```mermaid
graph TD
  A[打开文件] --> B[立即阅读]
  B --> C[安全编辑]
  C --> D[可信导出]
```

## ECharts

```echarts
{"xAxis":{"type":"category","data":["Mon","Tue","Wed"]},"yAxis":{"type":"value"},"series":[{"type":"line","data":[120,200,150]}]}
```

> 样例文件位于应用缓存目录。你可以直接编辑它，原始 Markdown 仍然是唯一真源。
"#;

/// 确保内置样例存在并返回它的绝对路径。
///
/// 已经被用户编辑过的样例不会被静默覆盖；删除后再次点击才会恢复初始内容。
#[tauri::command]
pub fn ensure_sample(app: AppHandle) -> Result<String, IpcError> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| IpcError::new("sample_unavailable", error.to_string()))?;
    fs::create_dir_all(&directory)
        .map_err(|error| IpcError::io("sample_unavailable", &error, &directory))?;

    let path = directory.join(SAMPLE_FILE_NAME);
    create_sample_if_missing(&path)
        .map_err(|error| IpcError::io("sample_unavailable", &error, &path))?;
    Ok(path.to_string_lossy().into_owned())
}

fn create_sample_if_missing(path: &Path) -> io::Result<()> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => return Ok(()),
        Ok(_) => return Err(io::Error::other("sample path is not a regular file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let directory = path
        .parent()
        .ok_or_else(|| io::Error::other("missing sample directory"))?;
    let mut sample = tempfile::NamedTempFile::new_in(directory)?;
    sample.write_all(SAMPLE_TEXT.as_bytes())?;
    sample.as_file().sync_all()?;
    match sample.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists && path.is_file() => Ok(()),
        Err(err) => Err(err.error),
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn opening_the_sample_preserves_an_edited_or_empty_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SAMPLE_FILE_NAME);
        for contents in [
            b"my notes without the sample marker".as_slice(),
            b"",
            b"\xff\xfeA\0",
        ] {
            fs::write(&path, contents).unwrap();
            create_sample_if_missing(&path).unwrap();
            assert_eq!(fs::read(&path).unwrap(), contents);
        }
    }

    #[test]
    fn concurrent_first_opens_publish_a_complete_sample() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SAMPLE_FILE_NAME);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    create_sample_if_missing(&path).unwrap();
                    assert_eq!(fs::read(&path).unwrap(), SAMPLE_TEXT.as_bytes());
                });
            }
        });
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_directory_at_the_sample_path_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        assert!(create_sample_if_missing(dir.path()).is_err());
    }
}
