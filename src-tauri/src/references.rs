//! Byte ranges refer to the original UTF-8 (including BOM and CRLF).
use super::*;
use pulldown_cmark::{CowStr, Event, LinkType, Options, Parser, Tag};
use std::ops::Range;

#[derive(Default, PartialEq, Serialize)]
pub(super) struct Impact {
    changes: Vec<(String, String, String)>,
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

fn positions(text: &str) -> (Vec<Range<usize>>, Vec<String>) {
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
            Event::Html(s) | Event::InlineHtml(s) if !s.trim().is_empty() => {
                unknown.push(format!("HTML 需核对 · 字节 {}", range.start + offset))
            }
            _ => {}
        }
    }
    warnings.extend(unknown);
    if text.contains("[[") {
        warnings.push("双链需人工核对".into());
    }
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
        let (ranges, warnings) = positions(&raw);
        result
            .issues
            .extend(warnings.iter().map(|w| format!("{path} · {w}")));
        for range in ranges.into_iter().rev() {
            let old = &raw[range.clone()];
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
