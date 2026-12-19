//! Small crash handoffs live outside WebKit's transaction process. A completed
//! IDB transaction retires only covered revisions. Never accept a filesystem
//! destination from the editor and never write the opened document here.
use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::{AppHandle, Manager as _};

const MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Handoff {
    Stage {
        json: String,
    },
    Read {
        path: String,
    },
    Retire {
        path: String,
        owner: String,
        sequence: u64,
    },
}

#[derive(Debug, Deserialize)]
struct Header {
    path: String,
    owner: String,
    sequence: u64,
    part: Option<u32>,
}

fn prefix(path: &str) -> String {
    md_typst::sha256_hex(path.as_bytes())
}

fn name(header: &Header) -> String {
    format!(
        "{}-{}-{}{}.json",
        prefix(&header.path),
        prefix(&header.owner),
        header.sequence,
        header.part.map(|n| format!("-p{n}")).unwrap_or_default()
    )
}

fn directory(dir: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(dir).map_err(|e| e.to_string())?;
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return Err("Invalid recovery directory".into());
    }
    Ok(())
}

fn entries(dir: &Path, path: &str) -> Result<Vec<(PathBuf, Header, String)>, String> {
    let hash = prefix(path);
    let mut result = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        if !entry.file_name().to_string_lossy().starts_with(&hash)
            || !entry
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES as u64)
        {
            continue;
        }
        let Ok(data) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(header) = serde_json::from_str::<Header>(&data) else {
            continue;
        };
        if header.path == path && entry.file_name().to_string_lossy() == name(&header) {
            result.push((entry.path(), header, data));
        }
    }
    Ok(result)
}

fn apply(dir: &Path, request: Handoff) -> Result<Vec<String>, String> {
    if !dir.try_exists().map_err(|e| e.to_string())? && !matches!(request, Handoff::Stage { .. }) {
        return Ok(Vec::new());
    }
    directory(dir)?;
    match request {
        Handoff::Stage { json } => {
            if json.len() > MAX_BYTES {
                return Err("Oversized handoff".into());
            }
            let header: Header = serde_json::from_str(&json).map_err(|e| e.to_string())?;
            let destination = dir.join(name(&header));
            md_fs::write_output(&destination, json.as_bytes(), "").map_err(|e| e.to_string())?;
        }
        Handoff::Read { path } => {
            return Ok(entries(dir, &path)?
                .into_iter()
                .map(|(_, _, json)| json)
                .collect());
        }
        Handoff::Retire {
            path,
            owner,
            sequence,
        } => {
            for (file, header, _) in entries(dir, &path)? {
                if header.owner == owner && header.sequence <= sequence {
                    fs::remove_file(file).map_err(|e| e.to_string())?;
                }
            }
        }
    }
    Ok(Vec::new())
}

#[tauri::command]
pub async fn recovery_handoff(app: AppHandle, request: Handoff) -> Result<Vec<String>, String> {
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("recovery-v1");
    tauri::async_runtime::spawn_blocking(move || apply(&root, request))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use md_fs::testutil::TempDir;

    #[test]
    fn fragments_separate_at_byte_boundary() -> Result<(), String> {
        let tmp = TempDir::new("pending");
        let path = "notes".to_owned();
        for part in [2, 0, 1] {
            let mut json = serde_json::json!({"owner":"one","path":path,"sequence":7,"part":part,"data":"湖🪶"}).to_string();
            json.push_str(&" ".repeat(MAX_BYTES - json.len()));
            assert!(
                apply(
                    tmp.path(),
                    Handoff::Stage {
                        json: format!("{json} ")
                    }
                )
                .is_err()
            );
            apply(tmp.path(), Handoff::Stage { json })?;
        }
        assert_eq!(
            apply(tmp.path(), Handoff::Read { path: path.clone() })?.len(),
            3
        );
        apply(
            tmp.path(),
            Handoff::Retire {
                path: path.clone(),
                owner: "one".into(),
                sequence: 7,
            },
        )?;
        assert!(apply(tmp.path(), Handoff::Read { path })?.is_empty());
        Ok(())
    }

    #[test]
    fn separate_owners_and_out_of_order_completions() -> Result<(), String> {
        let tmp = TempDir::new("draft");
        let path = "../../笔记.md".to_owned();
        for (owner, n) in [("a", 2), ("b", 1), ("a", 1)] {
            let json =
                serde_json::json!({"owner":owner,"path":path,"sequence":n,"text":"水"}).to_string();
            apply(tmp.path(), Handoff::Stage { json })?;
        }
        apply(
            tmp.path(),
            Handoff::Retire {
                path: path.clone(),
                owner: "a".into(),
                sequence: 1,
            },
        )?;
        let rows = apply(tmp.path(), Handoff::Read { path })?;
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|row| row.contains("\"sequence\":2")));
        assert!(
            apply(
                tmp.path(),
                Handoff::Read {
                    path: "other".into()
                }
            )?
            .is_empty()
        );
        assert!(
            apply(
                tmp.path(),
                Handoff::Stage {
                    json: "!".repeat(MAX_BYTES + 1)
                }
            )
            .is_err()
        );
        Ok(())
    }
}
