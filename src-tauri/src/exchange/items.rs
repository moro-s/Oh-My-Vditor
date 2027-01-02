use super::*;
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};
use std::collections::BTreeSet;

const RELATION: &str = "笔记本、标签或资源关系不完整";
const UNSUPPORTED: &str = "包含不支持的对象、共享、已删除或锁定的笔记";
type Fields = BTreeMap<String, String>;
fn props(s: &str) -> R<Fields> {
    let mut fields = Fields::new();
    for line in s.trim_end().split('\n') {
        let (key, v) = line.split_once(':').ok_or(BAD)?;
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || fields.insert(key.to_owned(), v.trim().to_owned()).is_some()
        {
            return Err(BAD);
        }
    }
    Ok(fields)
}
fn value<'a>(f: &'a Fields, key: &str) -> &'a str {
    f.get(key).map(String::as_str).unwrap_or("")
}

pub(super) struct Item {
    pub kind: u8,
    pub title: String,
    body: String,
    metadata: String,
    fields: Fields,
    pub path: String,
    pub tags: Vec<String>,
}
impl Item {
    pub fn parse(id: &str, data: &[u8], keys: &Keys) -> R<Self> {
        let outer = props(std::str::from_utf8(data).map_err(|_| BAD)?)
            .map_err(|_| "存在普通 Markdown 或未知对象，请分开迁移")?;
        if value(&outer, "encryption_applied") != "1" || value(&outer, "id") != id {
            return Err(BAD);
        }
        let text = native::text(value(&outer, "encryption_cipher_text"), keys)?;
        let (content, metadata) = text.rsplit_once("\n\n").unwrap_or(("", &text));
        let (title, body) = content.split_once("\n\n").unwrap_or((content, ""));
        let fields = props(metadata)?;
        let kind = value(&fields, "type_").parse::<u8>().map_err(|_| BAD)?;
        if !matches!(kind, 1 | 2 | 4 | 5 | 6)
            || !value(&fields, "share_id").is_empty()
            || [
                "deleted_time",
                "is_locked",
                "encryption_applied",
                "is_shared",
            ]
            .iter()
            .any(|k| !matches!(value(&fields, k), "" | "0"))
            || kind == 1 && !matches!(value(&fields, "markup_language"), "" | "1")
            || kind != 1 && !body.is_empty()
            || title.contains(['\n', '\r'])
            || title.len() > 1024
        {
            return Err(UNSUPPORTED);
        }
        for k in ["type_", "id", "parent_id", "note_id", "tag_id"] {
            if value(&outer, k) != value(&fields, k) {
                return Err(BAD);
            }
        }
        Ok(Self {
            kind,
            title: title.into(),
            body: body.into(),
            metadata: metadata.into(),
            fields,
            path: String::new(),
            tags: vec![],
        })
    }
    fn get(&self, k: &str) -> &str {
        value(&self.fields, k)
    }
    pub fn check_size(&self, n: usize) -> R<()> {
        if self.get("size").parse::<usize>() != Ok(n) {
            return Err("附件长度不符或分段缺失");
        }
        Ok(())
    }
    pub fn wrap(&self, body: &str, id: &str, key: &str) -> R<Vec<u8>> {
        let mut text = String::new();
        if self.kind != 6 {
            text.push_str(&self.title);
            text.push_str("\n\n");
        }
        if !body.is_empty() {
            text.push_str(body);
            text.push_str("\n\n");
        }
        text.push_str(&self.metadata);
        let bytes = Zeroizing::new(
            text.encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        let ciphertext = native::encrypt(&bytes, false, id, key)?;
        let mut outer = String::new();
        // The CLI inserts the wrapper before decrypting it. A missing field
        // becomes SQL NULL, so emit empty placeholders for private fields.
        for name in self.fields.keys().map(String::as_str) {
            let v = match name {
                "type_" | "encryption_cipher_text" | "encryption_applied" => continue,
                "id" | "parent_id" | "note_id" | "tag_id" | "updated_time" | "deleted_time"
                | "is_locked" => self.get(name),
                _ => "",
            };
            if !v.is_empty() {
                if name == "updated_time"
                    && (v.len() != 24
                        || !v
                            .bytes()
                            .all(|b| b.is_ascii_digit() || b"-:.TZ".contains(&b)))
                {
                    return Err(BAD);
                }
                if matches!(name, "id" | "parent_id" | "note_id" | "tag_id") && !valid(v) {
                    return Err(BAD);
                }
            }
            outer.push_str(&format!("{name}: {v}\n"));
        }
        outer.push_str("encryption_cipher_text: ");
        outer.push_str(std::str::from_utf8(&ciphertext).map_err(|_| BAD)?);
        outer.push_str(&format!("\nencryption_applied: 1\ntype_: {}", self.kind));
        Ok(outer.into_bytes())
    }
}
fn label(s: &str) -> String {
    let clean: String = s
        .chars()
        .take(42)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*%".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = clean.trim().trim_matches('.');
    if name.is_empty() {
        "未命名".into()
    } else {
        name.into()
    }
}
fn folder_path(items: &Items, mut parent: String) -> R<String> {
    let mut segments = vec![];
    while !parent.is_empty() {
        let folder = items.get(&parent).filter(|i| i.kind == 2).ok_or(RELATION)?;
        if segments.len() >= 16 {
            return Err("笔记本层级过深或存在循环");
        }
        segments.push(format!("{}-{}/", label(&folder.title), &parent[..8]));
        parent = folder.get("parent_id").to_owned();
    }
    Ok(segments.into_iter().rev().collect())
}
pub(super) fn map(items: &mut Items) -> R<()> {
    let mut paths = BTreeSet::new();
    for id in items.keys().cloned().collect::<Vec<_>>() {
        let item = &items[&id];
        let path = match item.kind {
            1 => format!(
                "{}{}-{}.md",
                folder_path(items, item.get("parent_id").to_owned())?,
                label(&item.title),
                &id[..8]
            ),
            2 => folder_path(items, id.clone())?,
            4 => {
                let ext = item.get("file_extension");
                if !ext.bytes().all(|b| b.is_ascii_alphanumeric()) || ext.len() > 16 {
                    return Err(BAD);
                }
                format!(
                    "_resources/{id}.{}",
                    if ext.is_empty() { "bin" } else { ext }
                )
            }
            5 => continue,
            6 => {
                let tag = items
                    .get(item.get("tag_id"))
                    .filter(|v| v.kind == 5)
                    .ok_or(RELATION)?
                    .title
                    .clone();
                let note = item.get("note_id").to_owned();
                items
                    .get_mut(&note)
                    .filter(|v| v.kind == 1)
                    .ok_or(RELATION)?
                    .tags
                    .push(tag);
                continue;
            }
            _ => return Err(UNSUPPORTED),
        };
        if !paths.insert(path.to_uppercase()) {
            return Err("同名路径冲突，已停止");
        }
        for segment in path.trim_end_matches('/').split('/') {
            crate::names::segment(segment).map_err(|_| BAD)?;
        }
        items.get_mut(&id).unwrap().path = path;
    }
    Ok(())
}

// Rewrite only parsed inline Markdown destinations. Code and link labels are literal.
fn links(
    items: &Items,
    item: &Item,
    body: &str,
    reverse: bool,
    issues: &mut Vec<String>,
) -> R<String> {
    let mut edits = vec![];
    for (event, range) in
        Parser::new_ext(body, Options::ENABLE_TABLES | Options::ENABLE_FOOTNOTES).into_offset_iter()
    {
        let (href, kind) = match event {
            Event::Start(
                Tag::Link {
                    dest_url,
                    link_type,
                    ..
                }
                | Tag::Image {
                    dest_url,
                    link_type,
                    ..
                },
            ) => (dest_url, link_type),
            _ => continue,
        };
        let (base, anchor) = href
            .split_once('#')
            .map_or((href.as_ref(), ""), |(v, _)| (v, &href[v.len()..]));
        let dest = if reverse {
            if base.is_empty() || base.contains(':') {
                continue;
            }
            let Ok(rel) = crate::names::target(&item.path, base) else {
                continue;
            };
            let Some((id, _)) = items.iter().find(|(_, v)| v.path == rel) else {
                continue;
            };
            format!(":/{id}{anchor}")
        } else {
            let Some(id) = base.strip_prefix(":/") else {
                continue;
            };
            let Some(target) = items.get(id).filter(|v| matches!(v.kind, 1 | 4)) else {
                if issues.len() < 50 {
                    issues.push(format!(
                        "{} · 未找到 {}",
                        item.path,
                        base.chars().take(40).collect::<String>()
                    ));
                }
                continue;
            };
            format!(
                "{}{anchor}",
                crate::names::relative(&item.path, &target.path)
            )
        };
        if kind != LinkType::Inline {
            return Err("暂不支持引用式内部链接，请先改成行内链接");
        }
        let raw = &body[range.clone()];
        let offset = raw.rfind("](").ok_or(BAD)? + 2;
        let url = raw[offset..].trim_start().trim_start_matches('<');
        if !url.starts_with(href.as_ref()) {
            return Err("链接包含不支持的转义");
        }
        let from = range.end - url.len();
        edits.push((from..from + href.len(), dest));
    }
    let mut output = body.to_owned();
    edits.sort_by_key(|(range, _)| range.start);
    let mut end = body.len();
    for (range, dest) in edits.into_iter().rev() {
        if range.end > end {
            return Err(BAD);
        }
        end = range.start;
        output.replace_range(range, &dest);
    }
    Ok(output)
}
impl Item {
    pub fn markdown(
        &self,
        items: &Items,
        local: Option<&[u8]>,
        issues: &mut Vec<String>,
    ) -> R<String> {
        let header = format!(
            "---\nid: {}\ntitle: {}\ntags: {}\n---\n",
            self.get("id"),
            json!(self.title),
            json!(self.tags)
        );
        let visible = links(items, self, &self.body, false, issues)?;
        if let Some(data) = local {
            let text = std::str::from_utf8(data).map_err(|_| BAD)?;
            let body = text
                .strip_prefix(&header)
                .ok_or("笔记头部已修改，请恢复原有 ID、标题和标签")?;
            if body == visible {
                return Ok(self.body.clone());
            }
            links(items, self, body, true, &mut Vec::new())
        } else {
            Ok(header + &visible)
        }
    }
}
