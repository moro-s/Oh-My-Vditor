//! A complete Depth 0/1 response, never a partial inventory.
use super::Result;
use crate::library::sync::scope;
use percent_encoding::percent_decode_str;
use quick_xml::{events::Event, name::ResolveResult, NsReader};
use reqwest::Url;
use std::collections::BTreeMap;

pub(super) const MAX_XML: usize = 1024 * 1024;
pub(super) const MAX_ITEMS: usize = 10_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Item {
    pub dir: bool,
    pub bytes: Option<u64>,
    pub tag: Option<String>,
}

pub(super) fn strong(value: &str) -> bool {
    value.len() >= 2
        && value.starts_with('"')
        && value.ends_with('"')
        && value.as_bytes()[1..value.len() - 1]
            .iter()
            .all(|b| *b == 0x21 || (0x23..=0x7e).contains(b))
}

// The URL parser would silently remove dot segments. Validate original octets first.
fn segments(path: &str) -> Result<Vec<String>> {
    let mut parts = Vec::new();
    let path = path.strip_prefix('/').ok_or("origin")?;
    for raw in path.strip_suffix('/').unwrap_or(path).split('/') {
        if raw.is_empty() {
            return Err("path");
        }
        for (i, _) in raw.match_indices('%') {
            if !raw
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
            {
                return Err("encoding");
            }
        }
        let part = percent_decode_str(raw)
            .decode_utf8()
            .map_err(|_| "encoding")?;
        if part.contains(['/', '\\'])
            || matches!(part.as_ref(), "." | "..")
            || part.chars().any(char::is_control)
        {
            return Err("path");
        }
        if part
            .as_bytes()
            .windows(3)
            .any(|w| w[0] == b'%' && w[1..].iter().all(u8::is_ascii_hexdigit))
        {
            return Err("encoding");
        }
        parts.push(part.into_owned());
    }
    Ok(parts)
}

fn member(href: &str, root: &Url, parent: &str, children: bool) -> Result<String> {
    if href.contains(['\\', '?', '#']) || href.chars().any(char::is_control) {
        return Err("origin");
    }
    let raw = if href.starts_with('/') {
        href
    } else {
        let rest = href.strip_prefix("https://").ok_or("origin")?;
        let n = rest.find('/').ok_or("origin")?;
        if n == 0
            || rest[..n].contains(['@', '%'])
            || Url::parse(href).map_err(|_| "origin")?.origin() != root.origin()
        {
            return Err("origin");
        }
        &rest[n..]
    };
    let parts = segments(raw)?;
    let base = segments(root.path())?;
    let relative = parts.strip_prefix(base.as_slice()).ok_or("outside")?;
    let path = relative.join("/");
    if path != parent
        && (!children || path.is_empty() || path.rsplit_once('/').map_or("", |p| p.0) != parent)
    {
        return Err("outside");
    }
    if !path.is_empty()
        && !matches!(
            parts.last().unwrap().to_ascii_lowercase().as_str(),
            ".git" | ".omv"
        )
    {
        scope::validate(&path)?
    }
    Ok(path)
}

struct Node {
    name: String,
    text: String,
    kids: Vec<Node>,
}
impl Node {
    fn scalar(&self) -> Result<&str> {
        if self.kids.is_empty() {
            Ok(&self.text)
        } else {
            Err("xml")
        }
    }
    fn one(&self, name: &str) -> Result<&Node> {
        let mut nodes = self.kids.iter().filter(|n| n.name == name);
        let n = nodes.next().ok_or("missing-property")?;
        if nodes.next().is_some() {
            return Err("duplicate");
        }
        Ok(n)
    }
    fn only(&self, allow: &[&str]) -> Result<()> {
        if self.text.trim().is_empty() && self.kids.iter().all(|c| allow.contains(&c.name.as_str()))
        {
            Ok(())
        } else {
            Err("incomplete")
        }
    }
}

fn parse(xml: &[u8]) -> Result<Node> {
    if xml.len() > MAX_XML {
        return Err("limit");
    }
    let mut reader = NsReader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = Vec::<Node>::new();
    let mut result = None;
    let mut count = 0;
    loop {
        let (ns, event) = reader.read_resolved_event().map_err(|_| "xml")?;
        match event {
            Event::Start(e) => {
                count += 1;
                if stack.len() >= 32 || count > 100_000 {
                    return Err("limit");
                }
                if !matches!(ns,ResolveResult::Bound(n) if n.as_ref()=="DAV:") {
                    return Err("namespace");
                }
                for attr in e.attributes() {
                    let attr = attr.map_err(|_| "xml")?;
                    let key = attr.key.as_ref();
                    if key != "xmlns" && !key.starts_with("xmlns:") && key != "xml:lang" {
                        return Err("incomplete");
                    }
                }
                stack.push(Node {
                    name: e.local_name().as_ref().to_owned(),
                    text: String::new(),
                    kids: vec![],
                })
            }
            Event::End(_) => {
                let node = stack.pop().ok_or("xml")?;
                if let Some(parent) = stack.last_mut() {
                    parent.kids.push(node)
                } else if result.replace(node).is_some() {
                    return Err("xml");
                }
            }
            Event::Text(t) => {
                if let Some(n) = stack.last_mut() {
                    n.text.push_str(t.as_ref())
                } else if !t.trim().is_empty() {
                    return Err("xml");
                }
            }
            Event::GeneralRef(r) => {
                let c = match r.as_ref() {
                    "amp" => '&',
                    "lt" => '<',
                    "gt" => '>',
                    "apos" => '\'',
                    "quot" => '"',
                    _ => return Err("xml"),
                };
                stack.last_mut().ok_or("xml")?.text.push(c);
            }
            Event::Decl(_) if count == 0 => (),
            Event::Comment(_) => (),
            Event::Eof => break,
            _ => return Err("xml"),
        }
    }
    if !stack.is_empty() {
        return Err("xml");
    }
    result.ok_or("xml")
}

fn properties(row: &Node) -> Result<Item> {
    row.only(&["href", "propstat"])?;
    let mut props = BTreeMap::new();
    for block in row.kids.iter().filter(|n| n.name == "propstat") {
        block.only(&["prop", "status"])?;
        let mut status = block.one("status")?.scalar()?.split_whitespace();
        if !matches!(status.next(), Some("HTTP/1.1" | "HTTP/1.0" | "HTTP/2")) {
            return Err("xml");
        }
        let ok = match status.next() {
            Some("200") => true,
            Some("404") => false,
            _ => return Err("property"),
        };
        let prop = block.one("prop")?;
        prop.only(&["resourcetype", "getcontentlength", "getetag"])?;
        if prop.kids.is_empty() {
            return Err("property");
        }
        for p in &prop.kids {
            if props.insert(p.name.as_str(), ok.then_some(p)).is_some() {
                return Err("duplicate");
            }
        }
    }
    let get = |k: &str| props.get(k).copied().flatten();
    let kind = get("resourcetype").ok_or("missing-property")?;
    kind.only(&["collection"])?;
    let dir = !kind.kids.is_empty();
    if dir {
        kind.one("collection")?.only(&[])?;
    }
    let bytes = get("getcontentlength")
        .map(|n| {
            let text = n.scalar()?;
            if !text.bytes().all(|b| b.is_ascii_digit()) {
                return Err("size");
            }
            text.parse::<u64>().map_err(|_| "size")
        })
        .transpose()?;
    if !dir && bytes.is_none() {
        return Err("missing-property");
    }
    let tag = get("getetag")
        .map(Node::scalar)
        .transpose()?
        .map(str::to_owned);
    Ok(Item { dir, bytes, tag })
}

pub(super) fn list(
    xml: &[u8],
    root: &Url,
    parent: &str,
    children: bool,
) -> Result<BTreeMap<String, Item>> {
    let doc = parse(xml)?;
    if doc.name != "multistatus" {
        return Err("xml");
    }
    doc.only(&["response"])?;
    if doc.kids.len() > MAX_ITEMS + 1 {
        return Err("limit");
    }
    let mut out = BTreeMap::new();
    for row in &doc.kids {
        let raw = row.one("href")?.scalar()?;
        let path = member(raw, root, parent, children)?;
        let item = properties(row)?;
        if !item.dir && raw.ends_with('/') {
            return Err("path");
        }
        if out.insert(path, item).is_some() {
            return Err("duplicate");
        }
    }
    if !out.contains_key(parent) {
        return Err("incomplete");
    }
    Ok(out)
}
