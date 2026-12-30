//! Read-only inventory. An ID is meaningful only in a unique export mapping.
//! Never fall back to a basename match or use metadata as a file capability.
use super::*;
use members::physical;
use pulldown_cmark::{Event, Options, Parser, Tag};
use serde_json::{json, Value};
use std::io::Read;

fn valid_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn note_ids(text: &str) -> impl Iterator<Item = &str> {
    let mut lines = text.lines();
    let front = lines.next() == Some("---") && lines.clone().any(|s| s == "---");
    lines
        .take_while(move |s| front && *s != "---")
        .filter_map(|s| s.strip_prefix("id:").map(str::trim))
        .filter(|s| valid_id(s))
}

pub(super) fn resolve(scan: &Scan, path: &str, link: &str) -> Result<String> {
    let Some(id) = link.strip_prefix(":/") else {
        return crate::names::target(path, link);
    };
    if !valid_id(id) {
        return Err("ID 格式错误".into());
    }
    let mut candidates = Vec::new();
    for n in &scan.nodes {
        if let Some(d) = scan.docs.get(&n.id) {
            for key in note_ids(&d.source) {
                if key.eq_ignore_ascii_case(id) {
                    candidates.push(n.path.clone());
                }
            }
        }
    }
    let dir = scan.entry.path.join("_resources");
    if dir.try_exists().map_err(|_| "无法检查资源库")? {
        let _pin = storage::directory(&dir)?;
        for item in fs::read_dir(&dir).map_err(|_| "资源目录不可读")? {
            let name = item.map_err(|_| "资源目录不可读")?.file_name();
            if let Some(s) = name.to_str().filter(|s| {
                s.split_once('.')
                    .is_some_and(|(stem, _)| stem.eq_ignore_ascii_case(id))
            }) {
                segment(s)?;
                candidates.push(format!("_resources/{s}"));
            }
        }
    }
    match candidates.len() {
        0 => Err("没有对应的 ID 映射".into()),
        1 => Ok(candidates.pop().unwrap()),
        _ => Err("ID 映射有歧义".into()),
    }
}
fn classify(
    scan: &Scan,
    path: &str,
    source: &str,
    image: bool,
    href: &str,
) -> (&'static str, &'static str, String) {
    let base = href.split('#').next().unwrap_or("");
    let mut kind = if image {
        "图片"
    } else if base.is_empty() || crate::check_path(Path::new(base)).is_ok() {
        "笔记"
    } else if base.starts_with(":/") {
        "ID"
    } else {
        "附件"
    };
    let result = (|| -> Result<()> {
        if base.contains(':') && !base.starts_with(":/") && !base.starts_with("file:") {
            return Err("外部链接或不支持的协议".into());
        }
        let rel = if base.is_empty() {
            path.to_owned()
        } else {
            resolve(scan, path, base)?
        };
        if !image && crate::check_path(Path::new(&rel)).is_ok() {
            kind = "笔记";
            attachments::navigate(scan, path, source, href)?;
            return Ok(());
        }
        if !image {
            kind = "附件";
        }
        let file = physical(&scan.entry.path, &rel);
        let _pin = storage::directory(file.parent().ok_or("路径无效")?)?;
        let mut bytes = [0; 1024];
        let mut input = storage::binary(&file).map_err(|_| "缺失或不可读")?.0;
        let n = input.read(&mut bytes).map_err(|_| "读取失败")?;
        if image {
            let mime = attachments::raster(&rel).ok_or("不支持的图片类型")?;
            if crate::images::mime(&bytes[..n]) != Some(mime)
                || input.metadata().map_err(|_| "读取失败")?.len() > 8 * 1024 * 1024
            {
                return Err("格式损坏或超限".into());
            }
        } else {
            attachments::validate(&rel, &bytes[..n])?;
        }
        Ok(())
    })();
    let Err(detail) = result else {
        return (kind, "成功", String::new());
    };
    let status = if ["重名", "歧义", "多个"].iter().any(|s| detail.contains(s)) {
        "歧义"
    } else if ["越根", "不允许", "联接", "链接或", "重解析", "数据流"]
        .iter()
        .any(|s| detail.contains(s))
        || base.starts_with(['/', '\\'])
    {
        "越界"
    } else if [
        "缺失",
        "无对应",
        "没有对应",
        "未找到",
        "找不到",
        "无法检查文件目录",
    ]
    .iter()
    .any(|s| detail.contains(s))
    {
        "缺失"
    } else {
        "不支持"
    };
    (kind, status, detail)
}

pub(super) fn report(scan: &Scan) -> Result<Vec<Value>> {
    let _pin = scan.entry.pin()?;
    let mut out = vec![];
    for node in &scan.nodes {
        let Some(doc) = scan.docs.get(&node.id) else {
            continue;
        };
        let source = &doc.source;
        let mut last = 0;
        let mut offset = 0;
        for (event, range) in Parser::new_ext(
            source,
            Options::ENABLE_FOOTNOTES | Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS,
        )
        .into_offset_iter()
        {
            let (image, href) = match event {
                Event::Start(Tag::Image { dest_url, .. }) => (true, dest_url),
                Event::Start(Tag::Link { dest_url, .. }) => (false, dest_url),
                _ => continue,
            };
            offset += source[last..range.start].encode_utf16().count();
            last = range.start;
            let (kind, status, detail) = classify(scan, &node.path, source, image, &href);
            out.push(json!({"id":node.id,"kind":kind,"status":status,"detail":detail,"offset":offset,"line":&source[range]}));
        }
    }
    Ok(out)
}
#[tauri::command]
pub async fn link_report(books: tauri::State<'_, Books>, epoch: String) -> Result<Vec<Value>> {
    report(books.lock()?.current(&epoch)?)
}
