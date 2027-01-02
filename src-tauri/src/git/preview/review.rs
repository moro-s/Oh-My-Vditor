//! Resolve only paths and link spans derived from a freshly verified frame.
use super::*;
use crate::library::{
    citations,
    operations::references::positions,
    sync::{local::checked, manifest, merge_text},
};
use crate::names;
use oh_my_vditor::compare::{Action, Content, Kind};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Side {
    Local,
    Remote,
}
use Side::*;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Local,
    Remote,
    BothLocal,
    BothRemote,
    Merge(String),
    Preserve,
    Delete,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Choices {
    decisions: BTreeMap<String, Decision>,
    picks: BTreeMap<String, Side>,
    history: Option<String>,
}
#[derive(Serialize)]
pub(super) struct Link {
    note: String,
    target: String,
    old: String,
    copy: String,
    owner: Side,
    pick: Option<Side>,
}
#[derive(Default, Serialize)]
pub(super) struct Review {
    pub pending: Paths,
    texts: BTreeMap<String, [Option<String>; 2]>,
    copies: BTreeMap<String, (Side, String)>,
    links: BTreeMap<String, Link>,
    pub changes: BTreeMap<String, Option<Content>>,
    #[serde(skip)]
    pub bodies: BTreeMap<String, Vec<u8>>,
}

pub(super) fn local_bytes(root: &Root, snapshot: &super::Local, p: &str) -> Result<Vec<u8>> {
    let (_pins, file) = checked(root, &snapshot.manifest, p)?;
    let mut bytes = vec![];
    file.ok_or("source")?
        .take(manifest::LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "source")?;
    if hash(&bytes) != snapshot.manifest.files[p].content.sha256 {
        return Err("stale");
    }
    Ok(bytes)
}
fn remote_bytes(f: &Frame, p: &str) -> Result<Vec<u8>> {
    let content = f.theirs.files.get(p).ok_or("objects")?;
    let blob = &f.theirs.entries.get(p).ok_or("objects")?.1;
    let (_, bytes) = f.db.exec(
        &["cat-file", "blob", blob],
        &[],
        content.bytes as usize,
        false,
    )?;
    if hash(&bytes) != content.sha256 {
        return Err("objects");
    }
    Ok(bytes)
}
fn copy_name(p: &str, side: Side, raw: &[u8], names: &mut Names) -> Result<String> {
    let short = &hash(raw)[..8];
    let label = if side == Local { "本机" } else { "远端" };
    let (stem, ext) = p.rsplit_once('.').ok_or("path")?;
    for i in 1..=10000 {
        let suffix = if i == 1 {
            String::new()
        } else {
            format!("-{i}")
        };
        let path = format!("{stem} (冲突-{label}-{short}){suffix}.{ext}");
        if !names.occupied(&path)? {
            names.register(&path, false)?;
            return Ok(path);
        }
    }
    Err("copy-name")
}
impl Review {
    fn put(&mut self, p: &str, bytes: Vec<u8>) -> Result<()> {
        let len = bytes.len() as u64;
        if len > manifest::LIMIT {
            return Err("limit");
        }
        let kind = if manifest::attachment(p) {
            Kind::Attachment
        } else {
            Kind::Note
        };
        self.changes.insert(
            p.into(),
            Some(Content {
                kind,
                bytes: len,
                sha256: hash(&bytes),
            }),
        );
        self.bodies.insert(p.into(), bytes);
        Ok(())
    }
    fn links(&mut self, p: &str, body: Vec<u8>, picks: &mut BTreeMap<String, Side>) -> Result<()> {
        let mut text = String::from_utf8(body).map_err(|_| "utf8")?;
        let (spans, warnings) = positions(&text);
        if !warnings.is_empty()
            || citations::parse(&text)
                .uses
                .iter()
                .any(|u| u.shared || u.wiki)
        {
            self.pending.insert(format!("inspect:{p}"));
        }
        let mut end = text.len();
        let mut edited = false;
        for range in spans.into_iter().rev() {
            if range.end > end {
                return Err("overlap");
            }
            end = range.start;
            let old = text[range.clone()].to_owned();
            let Ok(target) = names::target(p, &old) else {
                continue;
            };
            let Some(&(owner, ref path)) = self.copies.get(&target) else {
                continue;
            };
            let copy = names::relative(p, path);
            if names::target(p, &copy).as_ref() != Ok(path) {
                return Err("link");
            }
            let key = format!("{p}@{}", range.start);
            let pick = picks.remove(&key);
            if pick.is_none() {
                self.pending.insert(key.clone());
            }
            if pick == Some(owner) {
                text.replace_range(range, &copy);
                edited = true;
            }
            self.links.insert(
                key,
                Link {
                    note: p.into(),
                    target,
                    old,
                    copy,
                    owner,
                    pick,
                },
            );
        }
        if edited {
            self.put(p, text.into_bytes())?;
        }
        Ok(())
    }
}

pub(super) fn resolve(f: &Frame, root: &Root, mut c: Choices) -> Result<Review> {
    let plan = f.view.plan.as_ref().ok_or("blocked")?;
    let mut r = Review::default();
    match (&f.view.fork, c.history) {
        (Some(line), Some(id)) if id == line.head => (),
        (Some(_), None) => {
            r.pending.insert("history".into());
        }
        (None, None) => (),
        _ => return Err("history"),
    }
    let mut names = Names::default();
    let m = &f.snapshot.manifest;
    for p in m.dirs.keys().filter(|p| !p.is_empty()) {
        names.register(p, true)?;
    }
    for p in m
        .files
        .keys()
        .chain(m.skipped.keys())
        .chain(f.theirs.entries.keys())
        .chain(f.ours.entries.keys())
    {
        if !p.split('/').any(crate::library::sync::scope::excluded) {
            names.register(p, false)?;
        }
    }
    let mut budget = 256 * 1024 * 1024u64;
    for s in &plan.steps {
        let p = &s.path;
        let e = &s.expected;
        if !matches!(
            s.action,
            Action::Conflict | Action::DeleteLocal | Action::DeleteRemote
        ) {
            continue;
        }
        let choice = c.decisions.remove(p);
        if choice.is_none() {
            r.pending.insert(format!("choose:{p}"));
        }
        for item in e.local.iter().chain(&e.remote) {
            budget = budget.checked_sub(item.bytes).ok_or("limit")?;
        }
        let a = e
            .local
            .as_ref()
            .map(|_| local_bytes(root, &f.snapshot, p))
            .transpose()?;
        let b = e.remote.as_ref().map(|_| remote_bytes(f, p)).transpose()?;
        let note = !manifest::attachment(p);
        if note {
            let text = |bytes: &Vec<u8>| String::from_utf8(bytes.clone()).map_err(|_| "utf8");
            r.texts.insert(
                p.clone(),
                [
                    a.as_ref().map(text).transpose()?,
                    b.as_ref().map(text).transpose()?,
                ],
            );
        }
        let Some(choice) = choice else { continue };
        let body = match (choice, a, b) {
            (Decision::Local, Some(a), Some(_)) => a,
            (Decision::Remote, Some(_), Some(b)) => b,
            (Decision::Merge(text), Some(a), Some(_)) if note => {
                merge_text(std::str::from_utf8(&a).map_err(|_| "utf8")?, &text)
                    .map_err(|_| "merge_format")?
                    .into_bytes()
            }
            (d @ (Decision::BothLocal | Decision::BothRemote), Some(a), Some(b)) => {
                let (owner, keep, copy) = if matches!(d, Decision::BothLocal) {
                    (Remote, a, b)
                } else {
                    (Local, b, a)
                };
                let path = copy_name(p, owner, &copy, &mut names)?;
                r.put(&path, copy)?;
                r.copies.insert(p.clone(), (owner, path));
                keep
            }
            (Decision::Preserve, Some(a), None) | (Decision::Preserve, None, Some(a)) => a,
            (Decision::Delete, _, _)
                if matches!(s.action, Action::DeleteLocal | Action::DeleteRemote) =>
            {
                r.changes.insert(p.clone(), None);
                continue;
            }
            _ => return Err("decision"),
        };
        r.put(p, body)?;
    }
    if !c.decisions.is_empty() {
        return Err("decision");
    }
    if !r.copies.is_empty() && r.pending.is_empty() {
        let mut notes: Paths = f
            .theirs
            .files
            .iter()
            .filter(|(p, v)| v.kind == Kind::Note && !f.view.remote_skipped.contains_key(*p))
            .map(|(p, _)| p.clone())
            .collect();
        let uploads: Paths = plan
            .steps
            .iter()
            .filter(|s| s.action == Action::Upload)
            .map(|s| s.path.clone())
            .collect();
        notes.extend(
            uploads
                .iter()
                .chain(r.bodies.keys())
                .filter(|p| !manifest::attachment(p))
                .cloned(),
        );
        for p in notes {
            if r.changes.get(&p) == Some(&None) {
                continue;
            }
            let body = if let Some(bytes) = r.bodies.get(&p) {
                bytes.clone()
            } else if uploads.contains(&p) {
                local_bytes(root, &f.snapshot, &p)?
            } else {
                remote_bytes(f, &p)?
            };
            r.links(&p, body, &mut c.picks)?;
        }
    }
    if !c.picks.is_empty() {
        return Err("pick");
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git05_normalized_copy_and_individual_spans() {
        let p = "_attachments/图.png";
        let mut names = Names::default();
        let first = copy_name(p, Remote, b"blob", &mut names).unwrap();
        let mut other = Names::default();
        other
            .register(&first.replace(".png", ".PNG"), false)
            .unwrap();
        let next = copy_name(p, Remote, b"blob", &mut other).unwrap();
        assert!(next.ends_with("-2.png"));
        let mut r = Review::default();
        r.copies.insert(p.into(), (Remote, next));
        let note = "记录.md";
        let raw = "\u{feff}![图](_attachments/图.png#一)\r\n![图](_attachments/图.png#二)";
        r.links(note, raw.as_bytes().to_vec(), &mut BTreeMap::new())
            .unwrap();
        assert_eq!(r.pending.len(), 2);
        let mut picks = raw
            .match_indices(p)
            .enumerate()
            .map(|(i, (offset, _))| {
                (
                    format!("{note}@{offset}"),
                    if i == 0 { Local } else { Remote },
                )
            })
            .collect();
        r.pending.clear();
        r.links(note, raw.as_bytes().to_vec(), &mut picks).unwrap();
        assert!(picks.is_empty() && r.pending.is_empty());
        let text = std::str::from_utf8(&r.bodies[note]).unwrap();
        assert!(text.starts_with(raw.split_once("\r\n").unwrap().0));
        assert!(text.contains("\r\n") && text.ends_with("-2.png#二)"));
    }
    #[test]
    fn git05_shared_link_and_untrusted_decision() {
        let mut r = Review::default();
        r.links("记录.md", b"[[other]]".to_vec(), &mut BTreeMap::new())
            .unwrap();
        assert!(r.pending.contains("inspect:记录.md"));
        for invalid in [
            r#"{"paths":["secret.md"]}"#,
            r#"{"decisions":{"a.md":"force"}}"#,
            r#"{"picks":{"a":"custom"}}"#,
        ] {
            assert!(serde_json::from_str::<Choices>(invalid).is_err());
        }
    }
}
