//! Disk-backed fake endpoint. All writes are confined to disposable fixtures.
use super::{
    manifest::{Entry, Manifest, Paths},
    scope::{self, Names, Root},
    Result,
};
use crate::storage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs};

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Fault {
    #[default]
    None,
    Disconnect,
    Truncate,
    Duplicate,
    Contradiction,
    Empty,
    Denied,
    BeforeCommit,
}

#[derive(Default, Serialize)]
pub(super) struct Counts {
    pub lists: u64,
    pub pages: u64,
    pub reads: u64,
    pub creates: u64,
    pub attempts: u64,
    pub replacements: u64,
    pub removals: u64,
}

pub(super) struct Remote {
    pub root: Root,
    pub counts: Counts,
    pub version: u64,
    last: Option<Manifest>,
}
impl Remote {
    pub fn new(root: Root) -> Self {
        Self {
            root,
            counts: Counts::default(),
            version: 0,
            last: None,
        }
    }
    pub fn list(
        &mut self,
        approved: &Paths,
        tracked: &Paths,
        reverse: bool,
        fault: Fault,
    ) -> Result<Manifest> {
        self.counts.lists += 1;
        if matches!(fault, Fault::Denied) {
            return Err("denied");
        }
        let mut data = Manifest::scan(&self.root, approved, tracked)?;
        if matches!(fault, Fault::Empty) {
            data.files.clear();
        }
        if data.files.is_empty()
            && (!tracked.is_empty() || self.last.as_ref().is_some_and(|m| !m.files.is_empty()))
        {
            return Err("review-empty");
        }
        let changed = self.last.as_ref() != Some(&data);
        if changed && Manifest::scan(&self.root, approved, tracked)? != data {
            return Err("changed");
        }
        let mut entries = std::mem::take(&mut data.files)
            .into_iter()
            .collect::<Vec<_>>();
        if reverse {
            entries.reverse()
        }
        let expected = entries.len();
        if expected <= 2 && matches!(fault, Fault::Disconnect) {
            return Err("offline");
        }
        if expected == 0 && matches!(fault, Fault::Truncate) {
            return Err("incomplete");
        }
        if matches!(fault, Fault::Duplicate | Fault::Contradiction) {
            let mut repeated = entries.first().ok_or("incomplete")?.clone();
            if matches!(fault, Fault::Contradiction) {
                repeated.1.content.bytes ^= 1;
            }
            entries.push(repeated);
        }
        for (i, page) in entries.chunks(2).enumerate() {
            self.counts.pages += 1;
            if matches!(fault, Fault::Disconnect) && i == 1 {
                return Err("offline");
            }
            if matches!(fault, Fault::Truncate) && i == 0 {
                return Err("incomplete");
            }
            for (path, item) in page {
                if let Some(old) = data.files.insert(path.clone(), item.clone()) {
                    return Err(if old == *item {
                        "duplicate"
                    } else {
                        "contradiction"
                    });
                }
            }
        }
        if entries.is_empty() {
            self.counts.pages += 1;
        }
        if data.files.len() != expected {
            return Err("incomplete");
        }
        Ok(data)
    }

    // A rejected or colliding manifest must not become an observation.
    pub fn accept(&mut self, data: &Manifest) {
        if self.last.as_ref() != Some(data) {
            self.version += 1;
            self.last = Some(data.clone());
        }
    }
}

// Reject aliases and collisions across both sets, even when they arrive on
// different pages. Never use a manifest path to access an unenumerated file.
pub(super) fn compatible(
    a: &Manifest,
    b: &Manifest,
    base: &super::receipt::Baseline,
) -> Result<()> {
    let mut names = Names::default();
    for path in base.keys() {
        names.register(path, false)?;
    }
    for data in [a, b] {
        for path in data.dirs.keys().filter(|p| !p.is_empty()) {
            names.register(path, true)?;
        }
        for path in data.files.keys() {
            names.register(path, false)?;
        }
    }
    for (src, dst) in [(a, b), (b, a)] {
        for path in src.files.keys() {
            if dst.skipped.keys().any(|p| p.eq_ignore_ascii_case(path)) {
                return Err("excluded-target");
            }
        }
    }
    Ok(())
}

fn pin_chain(
    root: &Root,
    parents: &BTreeMap<String, storage::Id>,
    path: &str,
    create: bool,
) -> Result<Vec<storage::Parent>> {
    let mut pins = vec![root.pin()?];
    let mut prefix = String::new();
    for part in path.split('/').take(path.matches('/').count()) {
        if !prefix.is_empty() {
            prefix.push('/')
        }
        prefix.push_str(part);
        let dir = root.path.join(&prefix);
        if !parents.contains_key(&prefix) && create {
            fs::create_dir(&dir).map_err(|_| "create-directory")?;
        }
        let parent = storage::directory(&dir).map_err(|_| "directory")?;
        if parents.get(&prefix).is_some_and(|id| *id != parent.id) {
            return Err("parent");
        }
        pins.push(parent);
    }
    Ok(pins)
}
fn create_missing(
    source: &Root,
    src: &Manifest,
    target: &Root,
    dst: &mut Manifest,
    path: &str,
    fault: Fault,
) -> Result<()> {
    scope::validate(path)?;
    let expected = src.files.get(path).ok_or("source")?;
    if dst.files.contains_key(path) {
        return Err("exists");
    }
    let _source = pin_chain(source, &src.dirs, path, false)?;
    let (mut input, id) = storage::binary(&source.path.join(path)).map_err(|_| "source")?;
    if id != expected.id {
        return Err("source");
    }
    let target_pins = pin_chain(target, &dst.dirs, path, true)?;
    let dest = target.path.join(path);
    let mut temp =
        tempfile::NamedTempFile::new_in(dest.parent().ok_or("parent")?).map_err(|_| "temp")?;
    let n = std::io::copy(&mut input, temp.as_file_mut()).map_err(|_| "copy")?;
    if n != expected.content.bytes {
        return Err("length");
    }
    temp.as_file().sync_all().map_err(|_| "flush")?;
    std::io::Seek::rewind(temp.as_file_mut()).map_err(|_| "rewind")?;
    verify(temp.as_file_mut(), expected)?;
    if matches!(fault, Fault::BeforeCommit) {
        return Err("before-commit");
    }
    temp.persist_noclobber(&dest).map_err(|_| "commit")?;
    verify(
        &mut storage::binary(&dest).map_err(|_| "verify")?.0,
        expected,
    )?;
    for (index, (end, _)) in path.match_indices('/').enumerate() {
        dst.dirs
            .insert(path[..end].to_owned(), target_pins[index + 1].id.clone());
    }
    Ok(())
}
fn verify(file: &mut fs::File, expected: &Entry) -> Result<()> {
    let mut h = Sha256::new();
    let bytes = super::manifest::stream(file, &mut h, false)?;
    if bytes != expected.content.bytes || super::manifest::digest(h) != expected.content.sha256 {
        return Err("digest");
    }
    Ok(())
}

// Test executor only. Keep the previous bytes in the bound private profile.
// Never derive a destination from a request: all steps come from the Rust plan.
fn preserve(root: &Root, data: &mut Manifest, path: &str, private: &Root) -> Result<()> {
    scope::validate(path)?;
    let entry = data.files.get(path).ok_or("missing-target")?;
    let _pins = pin_chain(root, &data.dirs, path, false)?;
    let _private = private.pin()?;
    let target = root.path.join(path);
    let archive = private
        .path
        .join(format!("{}.backup", uuid::Uuid::new_v4()));
    let (mut file, id) = storage::binary(&target).map_err(|_| "target")?;
    if id != entry.id {
        return Err("stale");
    }
    verify(&mut file, entry)?;
    drop(file);
    storage::move_exact(&target, &archive, &entry.id).map_err(|_| "backup")?;
    verify(
        &mut storage::binary(&archive).map_err(|_| "backup")?.0,
        entry,
    )?;
    data.files.remove(path);
    Ok(())
}

pub(super) struct Executor<'a> {
    pub local: &'a Root,
    pub private: &'a Root,
    pub endpoint: &'a mut Remote,
    pub confirmed: &'a Paths,
    pub updates: bool,
    pub fault: Fault,
}
impl Executor<'_> {
    pub fn execute(
        &mut self,
        plan: &super::compare::Plan,
        local: &mut Manifest,
        remote: &mut Manifest,
    ) -> Result<()> {
        use super::compare::Action::*;
        let mut deletes = Paths::new();
        for step in &plan.steps {
            match step.action {
                Conflict => return Err("conflict"),
                DeleteLocal | DeleteRemote => {
                    if local.links.contains(&step.path) || remote.links.contains(&step.path) {
                        return Err("referenced");
                    }
                    deletes.insert(step.path.clone());
                }
                Upload if remote.files.contains_key(&step.path) && !self.updates => {
                    return Err("confirm-update")
                }
                Download if local.files.contains_key(&step.path) && !self.updates => {
                    return Err("confirm-update")
                }
                _ => {}
            }
        }
        if &deletes != self.confirmed {
            return Err("confirm-deletion");
        }
        // A completely empty remote needs separate review even on readback.
        // Stop before moving any bytes if the batch would trigger that guard.
        if !deletes.is_empty()
            && remote.files.keys().all(|p| deletes.contains(p))
            && !plan.steps.iter().any(|step| step.action == Upload)
        {
            return Err("review-empty");
        }
        let counts = &mut self.endpoint.counts;
        for step in &plan.steps {
            let path = &step.path;
            let (source, src, target, dst) = match step.action {
                Upload | DeleteRemote => (self.local, &*local, &self.endpoint.root, &mut *remote),
                Download | DeleteLocal => (&self.endpoint.root, &*remote, self.local, &mut *local),
                Align => continue,
                Conflict => return Err("conflict"),
            };
            if matches!(step.action, DeleteLocal | DeleteRemote) {
                preserve(target, dst, path, self.private)?;
                counts.removals += 1;
                continue;
            }
            if step.action == Upload {
                counts.attempts += 1
            } else {
                counts.reads += 1
            }
            let replacing = dst.files.contains_key(path);
            if replacing {
                if matches!(self.fault, Fault::BeforeCommit) {
                    return Err("before-commit");
                }
                preserve(target, dst, path, self.private)?;
            }
            create_missing(source, src, target, dst, path, self.fault)?;
            if replacing {
                counts.replacements += 1
            } else if step.action == Upload {
                counts.creates += 1
            }
        }
        Ok(())
    }
}
