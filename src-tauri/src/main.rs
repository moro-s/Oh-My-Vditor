#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rfd::AsyncFileDialog;
use serde::Serialize;
use std::{fs, io::Write, path::Path};

mod images;

#[derive(Serialize)]
struct Document {
    name: String,
    text: String,
    images: std::collections::HashMap<String, String>,
}

fn check_path(path: &Path) -> Result<(), String> {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") => {
            Ok(())
        }
        _ => Err("请选择 .md 或 .markdown 文件".into()),
    }
}

fn read_document(path: &Path) -> Result<Document, String> {
    check_path(path)?;
    let text = fs::read_to_string(path).map_err(|e| format!("无法读取 UTF-8 文件：{e}"))?;
    Ok(Document {
        images: images::previews(path, &text),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        text,
    })
}

fn write_copy(path: &Path, text: &str) -> Result<(), String> {
    check_path(path)?;
    let parent = path.parent().ok_or("无效目录")?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes())
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| format!("写入临时文件失败：{e}"))?;
    tmp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "文件已存在。请使用新文件名，原型不会覆盖文件。".to_string()
        } else {
            format!("创建副本失败：{}", e.error)
        }
    })?;
    Ok(())
}

fn picker() -> AsyncFileDialog {
    AsyncFileDialog::new().add_filter("Markdown", &["md", "markdown"])
}

#[tauri::command]
async fn open_document() -> Result<Option<Document>, String> {
    let file = picker().set_title("打开 Markdown 文件").pick_file().await;
    file.map(|f| read_document(f.path())).transpose()
}

#[tauri::command]
async fn save_copy(text: String) -> Result<Option<String>, String> {
    let Some(file) = picker()
        .set_title("另存副本 · 请使用新文件名")
        .set_file_name("笔记副本.md")
        .save_file()
        .await
    else {
        return Ok(None);
    };
    write_copy(file.path(), &text)?;
    Ok(Some(file.file_name()))
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_document, save_copy])
        .run(tauri::generate_context!())
        .expect("启动桌面窗口失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_bytes_and_no_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("中文 副本.MD");
        let text = "\u{feff}# 测试\r\n\r\n**中文** $x$";
        write_copy(&path, text).unwrap();
        assert!(write_copy(&path, "覆盖").is_err());
        assert_eq!(read_document(&path).unwrap().text, text);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn reject_non_markdown_and_invalid_utf8() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_copy(&dir.path().join("note.js"), "").is_err());
        let path = dir.path().join("bad.md");
        fs::write(&path, [0xff]).unwrap();
        assert!(read_document(&path).is_err());
    }
}
