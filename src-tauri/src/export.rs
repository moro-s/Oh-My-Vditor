//! Export a copy without assigning a document handle or accepting a destination path from JS.
use crate::{names, publish_copy, storage};
use base64::prelude::*;
use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag};
use rfd::AsyncFileDialog;
use std::path::Path;

const MAX: usize = 96 * 1024 * 1024;

// Only layout information crosses the renderer boundary. Never pass raw HTML, link
// destinations or document-supplied styles to the browser's HTML parser.
#[tauri::command]
pub async fn layout(text: String) -> Result<Vec<(String, String)>, String> {
    use Event::*;
    let options = Options::ENABLE_FOOTNOTES
        | Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH;
    let mut out = Vec::new();
    let mut alt = 0;
    for event in Parser::new_ext(text.trim_start_matches('\u{feff}'), options) {
        if alt > 0 {
            match event {
                Start(_) => alt += 1,
                End(_) => alt -= 1,
                _ => (),
            }
            continue;
        }
        let mut value = String::new();
        let kind = match event {
            Start(tag) => match tag {
                Tag::Heading { level, .. } => {
                    value = level.to_string();
                    "heading"
                }
                Tag::Paragraph => "p",
                Tag::BlockQuote(_) => "blockquote",
                Tag::Strong => "strong",
                Tag::Emphasis => "em",
                Tag::Strikethrough => "del",
                Tag::Table(_) => "table",
                Tag::TableHead => "head",
                Tag::TableRow => "tr",
                Tag::TableCell => "td",
                Tag::List(Some(n)) => {
                    value = n.to_string();
                    "ol"
                }
                Tag::List(None) => "ul",
                Tag::Item => "li",
                Tag::CodeBlock(language) => {
                    if let CodeBlockKind::Fenced(info) = language {
                        value = info
                            .split_whitespace()
                            .next()
                            .unwrap_or_default()
                            .to_lowercase();
                    }
                    "pre"
                }
                Tag::Image { dest_url, .. } => {
                    alt = 1;
                    value = dest_url.into_string();
                    "image"
                }
                Tag::Link { .. } => "link",
                Tag::FootnoteDefinition(id) => {
                    value = id.into_string();
                    "footnote"
                }
                _ => "span",
            },
            End(_) => "end",
            Text(s) => {
                value = s.into_string();
                "text"
            }
            Code(s) => {
                value = s.into_string();
                "code"
            }
            InlineMath(s) => {
                value = s.into_string();
                "math"
            }
            DisplayMath(s) => {
                value = s.into_string();
                "display"
            }
            SoftBreak => "space",
            HardBreak => "br",
            Rule => "hr",
            TaskListMarker(done) => {
                value = if done { "☑ " } else { "☐ " }.into();
                "text"
            }
            FootnoteReference(id) => {
                value = id.into_string();
                "sup"
            }
            Html(_) | InlineHtml(_) => "blocked",
        };
        out.push((kind.to_string(), value));
        if out.len() > 200_000 {
            return Err("排版元素过多，请改用 Markdown".into());
        }
    }
    Ok(out)
}

fn validate(ext: &str, bytes: &[u8]) -> Result<(), String> {
    let valid = match ext {
        "png" => crate::images::mime(bytes) == Some("image/png"),
        "pdf" => bytes.starts_with(b"%PDF-1.4\n") && bytes.ends_with(b"%%EOF\n"),
        "html" => bytes.starts_with(b"<!doctype html>") && std::str::from_utf8(bytes).is_ok(),
        _ => false,
    };
    if !valid || bytes.len() > MAX {
        return Err("导出内容无效或过大，请改用 Markdown".into());
    }
    Ok(())
}

fn publish(path: &Path, ext: &str, bytes: &[u8]) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        return Err(format!("请选择 .{ext} 文件"));
    }
    names::segment(
        path.file_name()
            .and_then(|s| s.to_str())
            .ok_or("文件名无效")?,
    )?;
    let _pin = storage::directory(path.parent().ok_or("无效目录")?)?;
    publish_copy(path, bytes)
}

#[tauri::command]
pub async fn save_export(
    ext: String,
    encoded: String,
    name: String,
) -> Result<Option<String>, String> {
    if encoded.len() > MAX * 4 / 3 {
        return Err("导出内容超过 96 MiB，请改用 Markdown".into());
    }
    let bytes = BASE64_STANDARD
        .decode(encoded)
        .map_err(|_| "导出数据损坏")?;
    validate(&ext, &bytes)?;
    let suggestion = format!("{name}.{ext}");
    let suggestion = if names::segment(&suggestion).is_ok() {
        suggestion
    } else {
        format!("笔记.{ext}")
    };
    let Some(target) = AsyncFileDialog::new()
        .set_title("导出副本 · 请使用新文件名")
        .add_filter(ext.to_uppercase(), &[&ext])
        .set_file_name(suggestion)
        .save_file()
        .await
    else {
        return Ok(None);
    };
    publish(target.path(), &ext, &bytes)?;
    Ok(Some(target.file_name()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copy_never_clobbers() {
        let dir = tempfile::tempdir().unwrap();
        for ext in ["png", "pdf", "html"] {
            let path = dir.path().join(format!("副本 1.{ext}"));
            assert!(validate(ext, b"invalid").is_err());
            assert!(publish(&path, "exe-other", b"").is_err());
            publish(&path, ext, b"first").unwrap();
            assert!(publish(&path, ext, b"second").is_err());
            assert_eq!(std::fs::read(path).unwrap(), b"first");
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }
}
