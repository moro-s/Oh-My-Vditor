//! References are observations of saved files. Only the live scan can grant access.
//! Use ranges locate the sentence; destination ranges identify the bytes to patch.
use super::*;
use pulldown_cmark::{CowStr, Event, LinkType, Options, Parser, Tag, TagEnd};
use serde_json::{json, Value};
use std::{ops::Range, sync::LazyLock};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Occurrence {
    pub span: Range<usize>,
    pub destination: Option<Range<usize>>,
    pub href: String,
    pub wiki: bool,
    pub shared: bool,
    pub problem: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Heading {
    text: String,
    span: Range<usize>,
}
#[derive(Clone, Default, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Parsed {
    pub uses: Vec<Occurrence>,
    headings: Vec<Heading>,
}

impl Parsed {
    pub(super) fn same_titles(&self, other: &Self) -> bool {
        self.headings
            .iter()
            .map(|h| &h.text)
            .eq(other.headings.iter().map(|h| &h.text))
    }
}
fn markdown_path(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    path.ends_with(".md") || path.ends_with(".markdown")
}

fn original_span(raw: &str, value: &CowStr<'_>) -> Option<Range<usize>> {
    let CowStr::Borrowed(slice) = value else {
        return None;
    };
    let start = (slice.as_ptr() as usize).checked_sub(raw.as_ptr() as usize)?;
    let end = start.checked_add(slice.len())?;
    (raw.get(start..end) == Some(*slice)).then_some(start..end)
}

fn escaped(raw: &str, start: usize) -> bool {
    raw[..start]
        .bytes()
        .rev()
        .take_while(|b| *b == b'\\')
        .count()
        % 2
        == 1
}

pub(super) fn parse(raw: &str) -> Parsed {
    let mut result = Parsed::default();
    if !raw.contains(['[', '#', '=', '-']) {
        return result;
    }
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let bom = raw.len() - text.len();
    let parser = Parser::new_ext(
        text,
        Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS | Options::ENABLE_FOOTNOTES,
    );
    let mut title = None;
    let mut inline_html = 0usize;
    let wiki = text.contains("[[");
    // Only ordinary text emitted by the Markdown parser can contain a wiki use.
    let mut plain = if wiki { vec![false; raw.len()] } else { vec![] };
    let mut depth = 0usize;
    let mut definitions = HashMap::new();
    static DEFINITION: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?m)^ {0,3}\[([^\]\r\n]+)\]:").unwrap());
    for m in DEFINITION.captures_iter(text) {
        *definitions
            .entry(
                m[1].split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .to_lowercase(),
            )
            .or_insert(0usize) += 1;
    }
    for (event, range) in parser.into_offset_iter() {
        let span = range.start + bom..range.end + bom;
        match event {
            Event::Start(Tag::Heading { .. }) => {
                title = Some(Heading {
                    text: String::new(),
                    span,
                })
            }
            Event::End(TagEnd::Heading(_)) => {
                if let Some(mut h) = title.take() {
                    h.text = h.text.trim().to_owned();
                    if !h.text.is_empty() {
                        result.headings.push(h)
                    }
                }
            }
            Event::InlineHtml(s) => {
                if s.starts_with("</") {
                    inline_html = inline_html.saturating_sub(1)
                } else if !s.ends_with("/>") && !s.starts_with("<!") && !s.starts_with("<br") {
                    inline_html += 1
                }
            }
            Event::End(TagEnd::Paragraph) => inline_html = 0,
            Event::Start(Tag::Image { .. } | Tag::CodeBlock(_)) => depth += 1,
            Event::End(TagEnd::Image | TagEnd::CodeBlock | TagEnd::Link) => {
                depth = depth.saturating_sub(1)
            }
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                id,
                ..
            }) => {
                depth += 1;
                let path = dest_url.split('#').next().unwrap_or("");
                if depth > 1
                    || inline_html != 0
                    || matches!(link_type, LinkType::Autolink | LinkType::Email)
                    || (!path.is_empty() && !path.starts_with(":/") && !markdown_path(path))
                    || path.contains("://")
                    || path.starts_with("mailto:")
                {
                    continue;
                }
                let shared = link_type != LinkType::Inline;
                let duplicate = shared
                    && definitions
                        .get(&id.to_lowercase())
                        .is_some_and(|count| *count > 1);
                let destination = original_span(raw, &dest_url)
                    .filter(|d| shared || (d.start >= span.start && d.end <= span.end));
                result.uses.push(Occurrence {
                    span,
                    destination,
                    href: dest_url.into_string(),
                    wiki: false,
                    shared,
                    problem: duplicate.then(|| "引用定义重复".into()),
                });
            }
            Event::Text(s) => {
                if let Some(h) = &mut title {
                    h.text.push_str(&s)
                }
                if wiki && depth == 0 && inline_html == 0 {
                    plain[span].fill(true)
                }
            }
            Event::Code(s) => {
                if let Some(h) = &mut title {
                    h.text.push_str(&s)
                }
            }
            _ => {}
        }
    }
    if wiki {
        static WIKI: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"\[\[([^\[\]\r\n]+)\]\]").unwrap());
        for m in WIKI.captures_iter(raw) {
            let span = m.get(0).unwrap().range();
            if escaped(raw, span.start)
                || raw[..span.start].ends_with('!')
                || !plain[span.clone()].iter().all(|v| *v)
            {
                continue;
            }
            let body = &m[1];
            let href = body.split('|').next().unwrap();
            let start = span.start + 2;
            let uncertain = body.matches('|').count() > 1
                || href.matches('#').count() > 1
                || href.is_empty()
                || raw[..span.start].ends_with('[')
                || raw[span.end..].starts_with(']');
            result.uses.push(Occurrence {
                span,
                destination: Some(start..start + href.len()),
                href: href.to_owned(),
                wiki: true,
                shared: false,
                problem: uncertain.then(|| "双链分隔符不明确".into()),
            });
        }
        result.uses.sort_by_key(|u| u.span.start);
    }
    result
}

// Keep the original bytes for repair. Display offsets refer to the normalized
// textarea, not the original file or the rendered DOM.
fn anchor(raw: &str, span: Range<usize>) -> Value {
    let before = raw[..span.start]
        .strip_prefix('\u{feff}')
        .unwrap_or(&raw[..span.start])
        .replace("\r\n", "\n");
    let line = raw[span].replace("\r\n", "\n");
    json!({"offset":before.encode_utf16().count(),"length":line.encode_utf16().count(),"line":line})
}
fn heading(parsed: &Parsed, name: &str) -> Result<Option<Range<usize>>> {
    if name.is_empty() {
        return Ok(None);
    }
    let mut iter = parsed.headings.iter().filter(|h| h.text == name);
    let item = iter.next().ok_or("找不到目标标题")?;
    if iter.next().is_some() {
        return Err("目标标题重名，无法唯一定位".into());
    }
    Ok(Some(item.span.clone()))
}

#[derive(Default)]
pub(super) struct Names {
    paths: HashMap<String, Vec<String>>,
}
impl Names {
    pub fn add(&mut self, path: &str) {
        if !markdown_path(path) {
            return;
        }
        let key = path.to_lowercase();
        for s in [key.as_str(), key.rsplit('/').next().unwrap()] {
            for part in [s, s.rsplit_once('.').unwrap().0] {
                let items = self.paths.entry(part.to_owned()).or_default();
                if items.last().is_none_or(|p| p != path) {
                    items.push(path.to_owned());
                }
            }
        }
    }
    pub fn find(&self, source: &str, link: &str, wiki: bool) -> Result<String> {
        if link.is_empty() {
            return Ok(source.to_owned());
        }
        let target = if wiki {
            for s in link.split('/') {
                segment(s)?
            }
            link.to_owned()
        } else {
            crate::names::target(source, link)?
        };
        let Some(items) = self.paths.get(&target.to_lowercase()) else {
            return Err("找不到库内笔记".into());
        };
        let mut matches = items.iter().filter(|p| {
            let part = if wiki && !link.contains('/') {
                p.rsplit('/').next().unwrap()
            } else {
                p.as_str()
            };
            let expected = if wiki && !markdown_path(link) {
                part.rsplit_once('.').unwrap().0
            } else {
                part
            };
            expected.to_lowercase() == target.to_lowercase()
        });
        let path = matches.next().ok_or("找不到库内笔记")?;
        if matches.next().is_some() {
            return Err("存在多个同名目标".into());
        }
        Ok(path.clone())
    }
}

fn parts(u: &Occurrence) -> Result<(&str, String)> {
    if let Some(reason) = &u.problem {
        return Err(reason.clone());
    }
    let (path, name) = u.href.split_once('#').unwrap_or((&u.href, ""));
    if u.wiki {
        return Ok((path, name.into()));
    }
    if name.match_indices('%').any(|(i, _)| {
        !name
            .as_bytes()
            .get(i + 1..i + 3)
            .is_some_and(|b| b.iter().all(u8::is_ascii_hexdigit))
    }) {
        return Err("标题编码无效".into());
    }
    let title = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_err(|_| "标题编码无效")?;
    Ok((path, title.into_owned()))
}

#[derive(Default)]
pub(super) struct Graph {
    names: Names,
    nodes: HashMap<String, String>,
    incoming: HashMap<String, Vec<(String, usize)>>,
    outgoing: HashMap<String, Vec<Result<String>>>,
}
impl Graph {
    fn build(scan: &Scan) -> Self {
        let mut g = Graph::default();
        for n in &scan.nodes {
            if scan.docs.contains_key(&n.id) {
                g.names.add(&n.path);
                g.nodes.insert(n.path.clone(), n.id.clone());
            }
        }
        for n in &scan.nodes {
            let Some(doc) = scan.docs.get(&n.id) else {
                continue;
            };
            let mut targets = vec![];
            for (i, u) in doc.refs.uses.iter().enumerate() {
                let target = g.resolve(scan, &n.path, u);
                if let Ok(id) = &target {
                    g.incoming
                        .entry(id.clone())
                        .or_default()
                        .push((n.id.clone(), i))
                }
                targets.push(target);
            }
            g.outgoing.insert(n.id.clone(), targets);
        }
        g
    }
    fn resolve(&self, scan: &Scan, source: &str, u: &Occurrence) -> Result<String> {
        let (path, fragment) = parts(u)?;
        let resolved = if !u.wiki && path.starts_with(":/") {
            joplin::resolve(scan, source, path)?
        } else {
            self.names.find(source, path, u.wiki)?
        };
        let id = self.nodes.get(&resolved).ok_or("目标不可用")?;
        heading(&scan.docs[id].refs, &fragment)?;
        Ok(id.clone())
    }
}
impl Scan {
    // A save cannot change paths. Only headings and Joplin front matter can
    // change the resolution of other sources without a new directory scan.
    pub(super) fn refresh_source(&mut self, id: &str, dependencies_changed: bool) {
        let Some(mut graph) = self.relations.take() else {
            return;
        };
        if dependencies_changed {
            return;
        }
        let Some(node) = self.nodes.iter().find(|n| n.id == id) else {
            return;
        };
        let order: HashMap<_, _> = self
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.as_str(), i))
            .collect();
        if let Some(old) = graph.outgoing.remove(id) {
            for dest in old.into_iter().flatten() {
                if let Some(rows) = graph.incoming.get_mut(&dest) {
                    rows.retain(|(s, _)| s != id);
                }
            }
        }
        let mut targets = Vec::new();
        for (i, u) in self.docs[id].refs.uses.iter().enumerate() {
            let dest = graph.resolve(self, &node.path, u);
            if let Ok(target) = &dest {
                let rows = graph.incoming.entry(target.clone()).or_default();
                let at = rows.partition_point(|(s, _)| order[s.as_str()] <= order[id]);
                rows.insert(at, (id.to_owned(), i));
            }
            targets.push(dest);
        }
        graph.outgoing.insert(id.to_owned(), targets);
        let _ = self.relations.set(graph);
    }
    fn graph(&self) -> &Graph {
        self.relations.get_or_init(|| Graph::build(self))
    }
    fn record(&self, id: &str) -> Result<(&Node, &Document)> {
        let doc = self.docs.get(id).ok_or("笔记已失效")?;
        let n = self.nodes.iter().find(|n| n.id == id).ok_or("笔记已失效")?;
        Ok((n, doc))
    }
    pub(super) fn verified(&self, id: &str) -> Result<(&Node, &Document)> {
        let (n, d) = self.record(id)?;
        if self.read(id)? != d.raw {
            return Err("笔记已变化，请刷新工作区".into());
        }
        Ok((n, d))
    }
    fn summary(&self, id: &str, i: usize) -> Value {
        let doc = &self.docs[id];
        let u = &doc.refs.uses[i];
        let src = &doc.raw;
        let before = src[..u.span.start]
            .rsplit('\n')
            .next()
            .unwrap_or("")
            .trim_start_matches('\u{feff}');
        let left = before
            .chars()
            .rev()
            .take(32)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<String>();
        let right = src[u.span.end..]
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(40)
            .collect::<String>();
        let section = doc
            .refs
            .headings
            .iter()
            .rev()
            .find(|h| h.span.start <= u.span.start)
            .map(|h| &h.text);
        let res = &self.graph().outgoing[id][i];
        json!({"source":id,"ordinal":i,"digest":doc.digest,"target":res.as_ref().ok(),
            "issue":res.as_ref().err(),"left":left,"right":right,"section":section,
            "text":src[u.span.clone()].chars().take(160).collect::<String>(),
            "repairable":u.problem.is_none() && u.destination.is_some() && !u.href.starts_with(":/"),
            "wiki":u.wiki})
    }
    fn panel(&self, id: &str, limit: Option<usize>) -> Result<Value> {
        let (node, doc) = self.verified(id)?;
        let graph = self.graph();
        let mut incoming = vec![];
        let mut checked = std::collections::HashSet::new();
        let rows = graph
            .incoming
            .get(id)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let sources = rows
            .iter()
            .map(|pair| &pair.0)
            .collect::<std::collections::HashSet<_>>()
            .len();
        {
            for (source, i) in rows.iter().take(limit.unwrap_or(rows.len())) {
                if checked.insert(source) {
                    self.verified(source)?;
                }
                incoming.push(self.summary(source, *i))
            }
        }
        let outgoing = (0..doc.refs.uses.len())
            .filter(|&i| {
                let href = &doc.refs.uses[i].href;
                !href.starts_with(":/")
                    || !joplin::resolve(self, &node.path, href)
                        .is_ok_and(|s| s.starts_with("_resources/"))
            })
            .map(|i| self.summary(id, i))
            .collect::<Vec<_>>();
        Ok(
            json!({"incoming":incoming,"sources":sources,"total":rows.len(),"outgoing":outgoing,"digest":doc.digest}),
        )
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Candidates,
    Headings {
        id: String,
    },
    Panel {
        id: String,
        limit: Option<usize>,
    },
    Locate {
        source: String,
        ordinal: usize,
        digest: String,
        back: bool,
        target: Option<String>,
    },
    Format {
        source: String,
        target: String,
        heading: String,
        label: String,
        left: String,
        right: String,
        selected: String,
    },
}
fn fragment(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii() && !c.is_ascii_alphanumeric() && !"-._~".contains(c) {
            out.push_str(&format!("%{:02X}", c as u8))
        } else {
            out.push(c)
        }
    }
    out
}
pub(super) fn format_target(from: &str, to: &str, name: &str) -> Result<String> {
    let mut href = if from == to && !name.is_empty() {
        String::new()
    } else {
        let path = crate::names::relative(from, to);
        if crate::names::target(from, &path).as_deref() != Ok(to) {
            return Err("无法安全编码此路径".into());
        }
        path
    };
    if !name.is_empty() {
        href.push('#');
        href.push_str(&fragment(name))
    }
    Ok(href)
}
fn request(scan: &Scan, r: Request) -> Result<Value> {
    let _pin = scan.entry.pin()?;
    match r {
        Request::Candidates=>Ok(Value::Array(scan.nodes.iter().filter_map(|n|{
            let d=scan.docs.get(&n.id)?;
            Some(json!({"id":n.id,"path":n.path,"title":d.refs.headings.first().map(|h|&h.text)}))
        }).collect())),
        Request::Headings{id}=>{
            let (_,d)=scan.verified(&id)?;
            Ok(json!(d.refs.headings.iter().map(|h|&h.text).collect::<Vec<_>>()))
        }
        Request::Panel{id,limit}=>scan.panel(&id,limit),
        Request::Locate{source,ordinal,digest,back,target}=>{
            let (src,d)=scan.verified(&source)?;
            if d.digest!=digest{return Err("引用已更新，请刷新后定位".into())}
            let u=d.refs.uses.get(ordinal).ok_or("引用已移除")?;
            if back {
                if let Some(expected)=target {
                    if scan.graph().resolve(scan,&src.path,u)?!=expected {return Err("目标已改变".into())}
                    scan.verified(&expected)?;
                }
                return Ok(json!({"id":source,"anchor":anchor(&d.raw,u.span.clone()),"digest":d.digest}))
            }
            let id=scan.graph().resolve(scan,&src.path,u)?;
            if target.as_ref().is_some_and(|t|*t!=id){return Err("目标已改变".into())}
            let (_,dest)=scan.verified(&id)?;
            let at=heading(&dest.refs,&parts(u)?.1)?.map(|span|anchor(&dest.raw,span));
            Ok(json!({"id":id,"anchor":at,"digest":dest.digest}))
        }
        Request::Format{source,target,heading:name,label,left,right,selected}=>{
            let (src,_)=scan.verified(&source)?;
            let (to,doc)=scan.verified(&target)?;
            heading(&doc.refs,&name)?;
            let href=format_target(&src.path,&to.path,&name)?;
            if label.trim().is_empty() || label.chars().any(char::is_control){return Err("请输入单行显示文字".into())}
            let mut alias=String::new();
            for c in label.chars(){
                if "\\[]`*_<>|~&".contains(c){alias.push('\\')}
                alias.push(c);
            }
            let md=format!("[{alias}]({href})");
            let old=format!("{left}{selected}{right}");
            let start=left.len();
            let end=start+selected.len();
            if selected.contains(['\r','\n']) || escaped(&old,start) || left.ends_with('!') ||
                parse(&old).uses.iter().any(|u|u.span.start<end && u.span.end>start) ||
                Parser::new_ext(&old,Options::ENABLE_TABLES).into_offset_iter().any(|(event,span)|{
                    matches!(event,Event::Start(Tag::Link{..}|Tag::Image{..}|Tag::CodeBlock(_))|Event::Code(_)|Event::Html(_)|Event::InlineHtml(_))
                    && span.start<end && span.end>start
                }) { return Err("请选择普通文本，不能在代码或已有链接中插入".into()) }
            let parsed=parse(&format!("{left}{md}{right}"));
            let u=parsed.uses.iter().find(|u|u.span==(start..start+md.len())).ok_or("当前位置不能插入笔记链接")?;
            if scan.graph().resolve(scan,&src.path,u)?!=target{
                return Err("链接无法准确回读".into())
            }
            Ok(json!({"markdown":md,"href":href}))
        }
    }
}
#[tauri::command]
pub async fn reference(
    books: tauri::State<'_, Books>,
    epoch: String,
    request_data: Request,
) -> Result<Value> {
    let state = books.lock()?;
    request(state.current(&epoch)?, request_data)
}

pub(super) fn wiki_path(old: &str, target: &str, names: &Names) -> Result<String> {
    if target.contains(['#', '|', '[', ']']) {
        return Err("双链路径含分隔符，请手动核对".into());
    }
    let path = if markdown_path(old) {
        target
    } else {
        target.rsplit_once('.').unwrap().0
    };
    if !old.contains('/') && !old.is_empty() {
        let short = path.rsplit('/').next().unwrap();
        if names.find("", short, true).as_deref() == Ok(target) {
            return Ok(short.into());
        }
    }
    if names.find("", path, true).as_deref() != Ok(target) {
        return Err("双链无法唯一定位，请手动核对".into());
    }
    Ok(path.into())
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    pub ordinal: usize,
    pub digest: String,
    pub target: String,
    pub heading: String,
}
pub(super) fn replacement(
    scan: &Scan,
    src: &Node,
    d: &Document,
    selection: &Selection,
) -> Result<(Range<usize>, String, usize)> {
    let u = d.refs.uses.get(selection.ordinal).ok_or("引用已移除")?;
    if selection.digest != d.digest || u.href.starts_with(":/") || u.problem.is_some() {
        return Err("引用已变化或无法安全修改".into());
    }
    let range = u.destination.clone().ok_or("无法定位原始字节")?;
    let (node, doc) = scan.verified(&selection.target)?;
    let name = &selection.heading;
    heading(&doc.refs, name)?;
    let original = u.href.split('#').next().unwrap();
    let same = scan
        .graph()
        .names
        .find(&src.path, original, u.wiki)
        .as_deref()
        == Ok(&node.path);
    let href = if u.wiki {
        if name.contains(['#', '|', '[', ']', '\r', '\n']) {
            return Err("标题含双链分隔符".into());
        }
        let path = if same && (!original.is_empty() || !name.is_empty()) {
            original.into()
        } else {
            wiki_path(original, &node.path, &scan.graph().names)?
        };
        if name.is_empty() {
            path
        } else {
            format!("{path}#{name}")
        }
    } else if same && !original.is_empty() {
        if name.is_empty() {
            original.into()
        } else {
            format!("{original}#{}", fragment(name))
        }
    } else {
        format_target(&src.path, &node.path, name)?
    };
    if href == u.href {
        return Err("目标没有变化".into());
    }
    let count = d
        .refs
        .uses
        .iter()
        .filter(|item| item.destination == u.destination)
        .count();
    let mut updated = d.raw.clone();
    updated.replace_range(range.clone(), &href);
    let parsed = parse(&updated);
    if parsed.uses.len() != d.refs.uses.len() {
        return Err("修复将改变其他引用，请手动核对".into());
    }
    for (a, b) in d.refs.uses.iter().zip(&parsed.uses) {
        if a.destination == u.destination {
            if b.href != href || scan.graph().resolve(scan, &src.path, b)? != node.id {
                return Err("修复后不能准确回读".into());
            }
        } else if a.href != b.href {
            return Err("修复将改变其他引用".into());
        }
    }
    Ok((range, href, count))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coordinates_and_exclusions() {
        let raw="\u{feff}📌 [查](a.md#结论)\r\n另见 [周报][r] [again][r]\r\n\r\n[r]: ../周报.md \"原题\"\r\n\r\n[[甲/周报#结论|别名]] [[#标题]]";
        let parsed = parse(raw);
        assert_eq!(parsed.uses.len(), 5, "{parsed:?}");
        let item = &parsed.uses[1];
        assert_eq!(&raw[item.span.clone()], "[周报][r]");
        assert_eq!(item.destination, parsed.uses[2].destination);
        assert_eq!(&raw[item.destination.clone().unwrap()], "../周报.md");
        assert_eq!(anchor(raw, parsed.uses[0].span.clone())["offset"], 3);
        assert_eq!(parsed.uses[3].href, "甲/周报#结论");
        let excluded="\\[[甲]] ![[甲]] `[[甲]]` [txt](a.txt) ![](a.md)\n\n~~~\n[[甲]]\n~~~\n\n<span>[[甲]]</span>\n\n<div>[[甲]]</div>";
        assert_eq!(parse(excluded).uses, vec![]);
        assert_eq!(parse("[![img](a.png)](a.md)").uses.len(), 1);
        assert!(parse("[x][r]\n\n[r]: a.md\n[r]: b.md").uses[0]
            .problem
            .is_some());
    }
    #[test]
    fn names_and_encodings() {
        let mut n = Names::default();
        n.add("项目甲/周报.md");
        assert_eq!(n.find("首页.md", "周报", true).unwrap(), "项目甲/周报.md");
        assert!(n.find("首页.md", "周报.md", false).is_err());
        n.add("项目乙/周报.markdown");
        assert!(n.find("首页.md", "周报", true).is_err());
        for bad in ["../x", "D:/x", "%2e%2e/x", "/x", "x\\y"] {
            assert!(n.find("首页.md", bad, true).is_err());
        }
        assert_eq!(
            format_target("周记/本周.md", "资料/周报 #1(终).markdown", "结果 100%").unwrap(),
            "../资料/周报%20%231%28终%29.markdown#结果%20100%25"
        );
    }
}
