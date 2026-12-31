//! Byte ranges refer to the original UTF-8 (including BOM and CRLF).
use super::*;
use pulldown_cmark::{CowStr, Event, LinkType, Options, Parser, Tag};
use std::ops::Range;

#[derive(Default, PartialEq, Serialize)]
pub(super) struct Impact {
    pub(super) changes: Vec<(String, String, String)>,
    uses: usize,
    pub(super) issues: Vec<String>,
    #[serde(skip)]
    baseline: Vec<(String, Id, String)>,
    #[serde(skip)]
    pub(super) patches: Vec<Patch>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Patch {
    path: String,
    parent: Id,
    id: Id,
    before: String,
    after: String,
    next: Option<Id>,
}

pub(in crate::library) fn positions(text: &str) -> (Vec<Range<usize>>, Vec<String>) {
    let mut spans = vec![];
    let mut warnings = vec![];
    let parser = Parser::new_ext(
        text.strip_prefix('\u{feff}').unwrap_or(text),
        Options::ENABLE_TABLES | Options::ENABLE_FOOTNOTES | Options::ENABLE_TASKLISTS,
    );
    let offset = usize::from(text.starts_with('\u{feff}')) * 3;
    let mut unknown = vec![];
    let mut record = |range: Range<usize>, dest: &CowStr| {
        let path = dest.split('#').next().unwrap();
        if path.is_empty()
            || ["http://", "https://", "mailto:"]
                .iter()
                .any(|s| path.starts_with(s))
        {
            return;
        }
        if let CowStr::Borrowed(raw) = dest {
            if let Some(i) = (raw.as_ptr() as usize).checked_sub(text.as_ptr() as usize) {
                if i >= range.start + offset
                    && i + raw.len() <= range.end + offset
                    && text.get(i..i + raw.len()) == Some(*raw)
                {
                    spans.push(i..i + path.len());
                    return;
                }
            }
        }
        warnings.push(format!("无法定位原始字节 · {path}"));
    };
    for (_, def) in parser.reference_definitions().iter() {
        record(def.span.clone(), &def.dest);
    }
    for (event, range) in parser.into_offset_iter() {
        match event {
            Event::Start(
                Tag::Link {
                    link_type: LinkType::Inline,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type: LinkType::Inline,
                    dest_url,
                    ..
                },
            ) => record(range, &dest_url),
            Event::Html(s) | Event::InlineHtml(s) if s.contains('=') || s.contains("url(") => {
                unknown.push(format!("HTML 需核对 · 字节 {}", range.start + offset))
            }
            _ => {}
        }
    }
    warnings.extend(unknown);

    spans.sort_by_key(|r| r.start);
    (spans, warnings)
}
fn remap(path: &str, from: &str, to: &str) -> String {
    if under(path, from) {
        format!("{to}{}", &path[from.len()..])
    } else {
        path.to_owned()
    }
}

// Inspect the original location one pinned directory at a time. An
// ancestor may have disappeared or become a junction since deletion.
fn occupied(root: &Path, path: &str) -> Result<bool> {
    let mut current = root.to_owned();
    for part in path.split('/') {
        let _pin = storage::directory(&current)?;
        current.push(part);
        if !exists(&current)? {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn analyze(scan: &Scan, p: &Preview, kind: Kind) -> Result<Impact> {
    let fresh = Scan::build(scan.entry.clone(), &AtomicBool::new(false))?;
    let mut result = Impact::default();
    for w in &fresh.warnings {
        if !w.ends_with(" · 资源或内部文件，未索引") {
            result.issues.push(w.clone());
        }
    }
    let mut sources = vec![];
    let root = &scan.entry.path;
    let mut targets = std::collections::BTreeMap::new();
    for n in &fresh.nodes {
        if let Some(doc) = fresh.docs.get(&n.id) {
            sources.push((n.path.clone(), n.path.clone(), doc.identity.clone()));
        }
    }
    let restored = kind == Kind::Restore;
    let record = scan
        .entry
        .changes
        .trash
        .iter()
        .find(|r| r.original == p.from && r.items == p.items);
    for m in &p.items {
        if m.hash.is_none() {
            continue;
        }
        let path = if m.relative.is_empty() {
            p.from.clone()
        } else {
            join(&p.from, &m.relative)
        };
        if restored && crate::check_path(Path::new(&path)).is_ok() {
            let actual = format!(
                "{}{}",
                record.ok_or("回收记录不存在")?.payload(),
                &path[p.from.len()..]
            );
            sources.push((path.clone(), actual, m.id.clone()));
        }
        targets.insert(path, m.id.clone());
    }
    sources.sort_by(|a, b| a.0.cmp(&b.0));
    let mut before = citations::Names::default();
    let mut after = citations::Names::default();
    for (path, actual, _) in &sources {
        before.add(path);
        if !under(path, &p.from) || (restored && path == actual) {
            after.add(path)
        } else if kind != Kind::Delete {
            after.add(&remap(path, &p.from, &p.to))
        }
    }
    for (path, actual, id) in sources {
        let file = physical(root, &actual);
        let _guard = storage::directory(file.parent().unwrap())?;
        let raw = storage::read_checked(&file, Some(&id))?.1;
        result
            .baseline
            .push((actual.clone(), id.clone(), vault::digest(&raw)));
        let inside = under(&path, &p.from) && (!restored || actual != path);
        if kind == Kind::Delete && inside {
            continue;
        }
        let mut patched = raw.clone();
        let dest = if inside {
            remap(&path, &p.from, &p.to)
        } else {
            path.clone()
        };
        let (mut ranges, warnings) = positions(&raw);
        let parsed = citations::parse(&raw);
        let mut wiki = HashMap::new();
        for usage in &parsed.uses {
            if usage.problem.is_some() || usage.destination.is_none() {
                result
                    .issues
                    .push(format!("{path} · 定义重复或目标字节不明确，需人工核对"));
                continue;
            }
            if !usage.wiki {
                continue;
            }
            let item = usage.destination.clone().unwrap();
            let old = usage.href.split('#').next().unwrap();
            if old.is_empty() {
                continue;
            }
            let was = before.find(&path, old, true);
            let now = after.find(&dest, old, true);
            let Ok(target) = was else {
                if now.is_ok() {
                    result.issues.push(format!(
                        "{path} · {old} · 移动会让未确定的双链指向另一篇笔记"
                    ))
                }
                continue;
            };
            let moved = targets.contains_key(&target);
            let next = if moved {
                remap(&target, &p.from, &p.to)
            } else {
                target.clone()
            };
            if kind == Kind::Delete && moved {
                result
                    .issues
                    .push(format!("{path} · {old} · 删除后此双链将失效"));
                continue;
            }
            if now.as_deref() == Ok(next.as_str()) {
                continue;
            }
            match citations::wiki_path(old, &next, &after) {
                Ok(new) => {
                    ranges.push(item.start..item.start + old.len());
                    wiki.insert(item.start, new);
                }
                Err(e) => result.issues.push(format!("{path} · {old} · {e}")),
            }
        }
        ranges.sort_by_key(|r| r.start);
        if ranges.windows(2).any(|rs| rs[0].end > rs[1].start) {
            return Err("存在重叠引用，无法安全修改".into());
        }
        result
            .issues
            .extend(warnings.iter().map(|w| format!("{path} · {w}")));
        for range in ranges.into_iter().rev() {
            let old = &raw[range.clone()];
            if let Some(new) = wiki.remove(&range.start) {
                result.uses += 1;
                result.changes.push((path.clone(), old.into(), new.clone()));
                patched.replace_range(range, &new);
                continue;
            }
            let issue = |reason: &str| format!("{path} · {old} · {reason}");
            let Ok(mut resolved) = crate::names::target(&path, old) else {
                result.issues.push(issue("无映射或不安全的路径"));
                continue;
            };
            if !targets.contains_key(&resolved) {
                let matches = targets
                    .keys()
                    .filter(|s| s.to_lowercase() == resolved.to_lowercase())
                    .collect::<Vec<_>>();
                if matches.len() == 1 {
                    resolved = matches[0].clone();
                }
            }
            let moved = targets.contains_key(&resolved);
            if !inside && !moved {
                let folded = resolved.to_lowercase();
                if under(&folded, &p.from.to_lowercase()) {
                    result.issues.push(issue("原目录内目标缺失，无法确定引用"));
                } else if kind != Kind::Delete && under(&folded, &p.to.to_lowercase()) {
                    result
                        .issues
                        .push(issue("目标位置已有引用，移动后可能指向不同内容"));
                }
                continue;
            }
            if kind == Kind::Delete {
                result.issues.push(issue("删除后此引用将失效"));
                continue;
            }
            if restored && moved && !inside && occupied(root, &resolved)? {
                result
                    .issues
                    .push(issue("原位置已被其他文件占用，入链归属不明"));
                continue;
            }
            let target = if moved {
                remap(&resolved, &p.from, &p.to)
            } else {
                let other = physical(root, &resolved);
                let pin = storage::directory(other.parent().ok_or("目标无父目录")?);
                let Ok(_pin) = pin else {
                    result.issues.push(issue("目标父目录不可用"));
                    continue;
                };
                let Ok((identity, hash)) = storage::fingerprint(&other) else {
                    result.issues.push(issue("目标缺失或不安全"));
                    continue;
                };
                result.baseline.push((resolved.clone(), identity, hash));
                resolved
            };
            if crate::names::target(&dest, old).as_ref() == Ok(&target) {
                continue;
            }
            let new = crate::names::relative(&dest, &target);
            if crate::names::target(&dest, &new).as_ref() != Ok(&target) {
                result.issues.push(issue("路径无法安全编码"));
                continue;
            }
            result.uses += parsed
                .uses
                .iter()
                .filter(|u| {
                    u.destination
                        .as_ref()
                        .is_some_and(|d| d.start == range.start)
                })
                .count()
                .max(1);
            result.changes.push((path.clone(), old.into(), new.clone()));
            patched.replace_range(range, &new);
        }
        if patched != raw {
            let parent = if inside && path == p.from {
                p.new_parent.clone().ok_or("缺少目标目录")?
            } else {
                _guard.id.clone()
            };
            result.patches.push(Patch {
                path: dest,
                parent,
                id,
                before: raw,
                after: patched,
                next: None,
            });
        }
    }
    result.issues.sort();
    result.changes.sort();
    Ok(result)
}

pub(super) fn preflight(entry: &Entry, p: &Preview) -> Result<()> {
    for patch in &p.impact.patches {
        let mut source = remap(&patch.path, &p.to, &p.from);
        if let Some(r) = entry
            .changes
            .trash
            .iter()
            .find(|r| r.original == p.from && r.items == p.items)
        {
            source = remap(&source, &p.from, &r.payload());
        }
        let file = physical(&entry.path, &source);
        let _pin = storage::directory(file.parent().unwrap())?;
        storage::writable(&file, &patch.id)?;
    }
    Ok(())
}

fn checked(entry: &Entry, patch: &Patch) -> Result<bool> {
    let file = physical(&entry.path, &patch.path);
    let _pin = pin_parent(&file, &patch.parent)?;
    if let Some(id) = &patch.next {
        if storage::read_checked(&file, Some(id)).is_ok_and(|(_, s)| s == patch.after) {
            return Ok(true);
        }
    }
    if storage::read_checked(&file, Some(&patch.id)).is_ok_and(|(_, s)| s == patch.before) {
        return Ok(false);
    }
    Err(format!(
        "{} 内容或身份改变，已保留外部版本和原稿，请人工核对",
        patch.path
    ))
}

pub(super) fn verify(entry: &Entry, j: &Journal, to: &Path) -> Result<()> {
    let mut expected = j.items.clone();
    for patch in &j.patches {
        if checked(entry, patch)? {
            if let Some(mark) = expected.iter_mut().find(|m| m.id == patch.id) {
                mark.id = patch.next.clone().unwrap();
                mark.hash = Some(vault::digest(&patch.after));
            }
        }
    }
    if inventory(to)? != expected {
        return Err("移动后内容已变化，保留日志，请人工核对".into());
    }
    Ok(())
}

pub(super) fn complete(
    state: &mut StateData,
    entry: &mut Entry,
    j: &mut Journal,
    hook: &mut impl FnMut(Step),
) -> Result<()> {
    for i in 0..j.patches.len() {
        let patch = j.patches[i].clone();
        if !checked(entry, &patch)? {
            let file = physical(&entry.path, &patch.path);
            let _pin = pin_parent(&file, &patch.parent)?;
            storage::replace(
                &file,
                &patch.id,
                &patch.before,
                &patch.after,
                |step, next| {
                    if step == storage::Step::Commit {
                        j.patches[i].next = Some(next.clone());
                        entry.changes.pending = Some(j.clone());
                        update(state, entry.clone())?;
                    }
                    Ok(())
                },
            )?;
            hook(Step::Patched);
        }
    }
    verify(entry, j, &physical(&entry.path, &j.to))?;
    for patch in &j.patches {
        let next = patch.next.as_ref().ok_or("缺少写入回执")?;
        let file = physical(&entry.path, &patch.path);
        state
            .vaults
            .get_mut(&entry.key)
            .ok_or("恢复库不可用")?
            .repaired(&patch.id, next, &file, &patch.before)?;
        for tab in &mut entry.tabs {
            if tab.identity == patch.id {
                tab.path = patch.path.clone();
                tab.identity = next.clone();
                tab.parent = patch.parent.clone();
            }
        }
    }
    Ok(())
}
pub(super) fn moved(j: &Journal, path: &Path) -> Result<bool> {
    if let Some(id) = j
        .patches
        .iter()
        .find(|p| p.path == j.to)
        .and_then(|p| p.next.as_ref())
    {
        if exact(path, id)? {
            return Ok(true);
        }
    }
    exact(path, &j.items[0].id)
}

// Single-source repairs use the same opaque preview, durable journal and
// compare-before-replace protocol as a move. There is no filesystem rename.
pub(super) fn repair(scan: &Scan, c: &Change, mut preview: Preview) -> Result<Preview> {
    let choice = c.selection.as_ref().ok_or("请重新选择目标")?;
    let (source, doc) = scan.verified(&c.source)?;
    let (target, to) = scan.verified(&choice.target)?;
    let fresh = Scan::build(scan.entry.clone(), &AtomicBool::new(false))?;
    let mut current = fresh.nodes.iter().filter(|n| !n.directory).map(|n| &n.path);
    if !current
        .by_ref()
        .eq(scan.nodes.iter().filter(|n| !n.directory).map(|n| &n.path))
    {
        return Err("目录已变化，请重新扫描".into());
    }
    let (span, href, uses) = citations::replacement(scan, source, doc, choice)?;
    let path = source.path.clone();
    let file = physical(&scan.entry.path, &path);
    let _pin = pin_parent(&file, &doc.parent)?;
    storage::writable(&file, &doc.identity)?;
    preview.old_parent = Some(doc.parent.clone());
    preview.new_parent = preview.old_parent.clone();
    preview.from = path.clone();
    preview.to = path.clone();
    preview.files = 1;
    preview.items = inventory(&file)?;
    preview
        .impact
        .baseline
        .push((target.path.clone(), to.identity.clone(), to.digest.clone()));
    preview.impact.uses = uses;
    preview
        .impact
        .changes
        .push((path.clone(), doc.raw[span.clone()].into(), href.clone()));
    let mut after = doc.raw.clone();
    after.replace_range(span, &href);
    preview.impact.patches.push(Patch {
        path,
        parent: doc.parent.clone(),
        id: doc.identity.clone(),
        before: doc.raw.clone(),
        after,
        next: None,
    });
    Ok(preview)
}
