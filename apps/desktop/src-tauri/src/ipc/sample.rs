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

const SAMPLE_ZH: &str = include_str!("../../../samples/field-notes.zh-CN.md");
const SAMPLE_EN: &str = include_str!("../../../samples/field-notes.en-US.md");

fn localized_sample(language: Option<&str>) -> (&'static str, &'static str) {
    match language {
        Some("en-US") => ("field-notes.en-US.md", SAMPLE_EN),
        _ => ("field-notes.zh-CN.md", SAMPLE_ZH),
    }
}

/// 确保内置样例存在并返回它的绝对路径。
///
/// 已经被用户编辑过的样例不会被静默覆盖；删除后再次点击才会恢复初始内容。
#[tauri::command]
pub fn ensure_sample(app: AppHandle, language: Option<String>) -> Result<String, IpcError> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| IpcError::new("sample_unavailable", error.to_string()))?;
    fs::create_dir_all(&directory)
        .map_err(|error| IpcError::io("sample_unavailable", &error, &directory))?;

    let (name, contents) = localized_sample(language.as_deref());
    let path = directory.join(name);
    create_sample_if_missing(&path, contents)
        .map_err(|error| IpcError::io("sample_unavailable", &error, &path))?;
    Ok(path.to_string_lossy().into_owned())
}

fn create_sample_if_missing(path: &Path, contents: &str) -> io::Result<()> {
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
    sample.write_all(contents.as_bytes())?;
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
        let (name, sample) = localized_sample(Some("en-US"));
        let path = dir.path().join(name);
        for contents in [
            b"my notes without the sample marker".as_slice(),
            b"",
            b"\xff\xfeA\0",
        ] {
            fs::write(&path, contents).unwrap();
            create_sample_if_missing(&path, sample).unwrap();
            assert_eq!(fs::read(&path).unwrap(), contents);
        }
    }

    #[test]
    fn concurrent_first_opens_publish_a_complete_sample() {
        let dir = tempfile::tempdir().unwrap();
        let (name, sample) = localized_sample(Some("en-US"));
        let path = dir.path().join(name);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    create_sample_if_missing(&path, sample).unwrap();
                    assert_eq!(fs::read(&path).unwrap(), sample.as_bytes());
                });
            }
        });
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_directory_at_the_sample_path_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        assert!(create_sample_if_missing(dir.path(), SAMPLE_ZH).is_err());
    }
}
