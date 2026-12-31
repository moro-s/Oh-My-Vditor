//! Inspect the final graph, including unchanged referring notes. Work on
//! original UTF-8 ranges, never a normalized editor representation.
use super::*;
use crate::library::{citations, operations::references::positions};

impl Review {
    fn moves(&mut self, s: &Session, f: &Frame, c: &Choices) -> Result<()> {
        for (old, new) in c.recorded.iter().chain(&c.moves) {
            let file = self.files.get(new).ok_or("move")?;
            let side = file.side;
            if !self.risks.contains(old)
                || self.files.contains_key(old)
                || file.from != *new
                || s.receipt.tracked.contains(new)
                || s.receipt
                    .base()
                    .get(old)
                    .and_then(Checkpoint::content)
                    .map(|v| v.kind)
                    != Some(file.content.kind)
                || self.moves.values().any(|p| p == new)
                || self.moves.contains_key(old)
                || side.data(f).files.contains_key(old)
            {
                return Err("move");
            }
            if c.recorded.contains_key(old)
                && s.receipt.identity(old, side == Local) != Some(&side.data(f).files[new].id)
            {
                return Err("move-record");
            }
            self.moves.insert(old.clone(), new.clone());
        }
        Ok(())
    }
    pub(super) fn links(&mut self, s: &Session, f: &Frame, mut c: Choices) -> Result<()> {
        self.moves(s, f, &c)?;
        let targets: Paths = self.files.keys().cloned().collect();
        for (path, file) in &mut self.files {
            if file.content.kind != Kind::Note {
                continue;
            }
            let merged = file.text.is_some();
            let text = match &file.text {
                Some(text) => text.clone(),
                None => file.side.text(s, f, &file.from)?,
            };
            let origin = self
                .moves
                .iter()
                .find(|(_, new)| *new == path)
                .map_or(&file.from, |(old, _)| old);
            let ambiguous = merged
                || f.local
                    .files
                    .get(&file.from)
                    .zip(f.remote.files.get(&file.from))
                    .is_some_and(|(a, b)| a.content == b.content);
            let (spans, warnings) = positions(&text);
            let sensitive = !self.copies.is_empty() || !self.risks.is_empty();
            if sensitive
                && (!warnings.is_empty()
                    || citations::parse(&text)
                        .uses
                        .iter()
                        .any(|u| u.wiki || u.shared))
            {
                self.pending.insert(format!("inspect:{path}"));
            }
            let mut patches = Vec::new();
            for range in spans {
                let raw = &text[range.clone()];
                let Ok(old) = names::target(origin, raw) else {
                    continue;
                };
                let key = format!("{path}@{}", range.start);
                let mut dest = self.moves.get(&old).unwrap_or(&old);
                let mut side = file.side;
                if let Some(copy) = self.copies.get(&old) {
                    if ambiguous {
                        if let Some(selection) = c.picks.remove(&key) {
                            side = selection;
                        } else {
                            self.pending.insert(key.clone());
                            continue;
                        }
                    }
                    if side == copy.side {
                        dest = &copy.path;
                    }
                }
                if !targets.contains(dest) {
                    let issue = format!("{key} → {dest}");
                    self.broken.insert(issue.clone());
                    // A user may knowingly leave a dangling note link when
                    // explicitly deleting its target. Never waive an asset.
                    let acknowledged = self.deletes.contains(dest)
                        && s.receipt
                            .base()
                            .get(dest)
                            .and_then(Checkpoint::content)
                            .is_some_and(|v| v.kind == Kind::Note)
                        && c.acknowledge_broken.remove(&issue);
                    if !acknowledged
                        && (self.risks.contains(dest) || s.receipt.tracked.contains(dest) || merged)
                    {
                        self.pending.insert(format!("referenced:{dest}"));
                    }
                    continue;
                }
                if dest != path {
                    self.dependencies
                        .entry(path.clone())
                        .or_default()
                        .insert(dest.clone());
                }
                if names::target(path, raw).is_ok_and(|p| p == *dest) {
                    continue;
                }
                let new = names::relative(path, dest);
                if names::target(path, &new).as_ref() != Ok(dest) {
                    return Err("link");
                }
                self.edits.insert(key,json!({"note":path,"side":side,"range":range,"old":raw,"new":new,"target":dest}));
                patches.push((range, new));
            }
            if !patches.is_empty() {
                let mut output = text;
                let mut end = output.len();
                for (range, new) in patches.into_iter().rev() {
                    if range.end > end {
                        return Err("overlap");
                    }
                    end = range.start;
                    output.replace_range(range, &new);
                }
                file.replace(output);
            }
        }
        if !c.acknowledge_broken.is_empty() {
            return Err("acknowledgment");
        }
        if !c.picks.is_empty() {
            return Err("pick");
        }
        Ok(())
    }

    pub(super) fn schedule(&mut self, f: &Frame) -> Result<()> {
        if self.files.is_empty() {
            return Err("review-empty");
        }
        let mut todo: Paths = self
            .files
            .iter()
            .filter(|(path, file)| {
                [Local, Remote].iter().any(|side| {
                    side.data(f)
                        .files
                        .get(*path)
                        .is_none_or(|e| e.content != file.content)
                })
            })
            .map(|(p, _)| p.clone())
            .collect();
        // Keep the losing attachment at its old location until the notes
        // pointing at its copy are safe. A failed note commit can then
        // retry against the same original pair and deterministic names.
        for (old, copy) in &self.copies {
            let mut required = Paths::from([copy.path.clone()]);
            if self.files[old].content.kind == Kind::Attachment {
                for (note, links) in &self.dependencies {
                    if links.contains(&copy.path) {
                        required.insert(note.clone());
                    }
                }
            }
            self.dependencies
                .entry(old.clone())
                .or_default()
                .extend(required);
        }
        while !todo.is_empty() {
            let next = todo
                .iter()
                .filter(|p| {
                    self.dependencies
                        .get(*p)
                        .is_none_or(|d| d.is_disjoint(&todo))
                })
                .min_by_key(|p| self.files[*p].content.kind == Kind::Note)
                .cloned();
            let Some(path) = next else {
                self.pending.insert("dependency-cycle".into());
                break;
            };
            todo.remove(&path);
            self.order.push(path);
        }
        self.order.extend(self.deletes.iter().cloned());
        Ok(())
    }
}
