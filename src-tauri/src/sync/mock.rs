//! A disk-backed fake endpoint. M3.0 deliberately only supports filling absent
//! destinations in disposable fixtures. Updates/deletes require M3.1/2 plans.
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
        if self.last.as_ref() != Some(&data) {
            self.version += 1;
            self.last = Some(Manifest::scan(&self.root, approved, tracked)?);
            if self.last.as_ref() != Some(&data) {
                return Err("changed");
            }
        }
        let mut entries = std::mem::take(&mut data.files)
            .into_iter()
            .collect::<Vec<_>>();
        if reverse {
            entries.reverse()
        }
        for (i, page) in entries.chunks(2).enumerate() {
            self.counts.pages += 1;
            if matches!(fault, Fault::Disconnect) && i == 1 {
                return Err("offline");
            }
            if matches!(fault, Fault::Truncate) && i == 0 {
                break;
            }
            for (path, item) in page {
                if data.files.insert(path.clone(), item.clone()).is_some() {
                    return Err("duplicate");
                }
            }
            if matches!(fault, Fault::Duplicate) {
                return Err("duplicate");
            }
        }
        if entries.is_empty() {
            self.counts.pages += 1
        }
        if data.files.len() != entries.len() {
            return Err("incomplete");
        }
        Ok(data)
    }
}

// Reject aliases and collisions across both sets, even when they arrive on
// different pages. Never use a manifest path to access an unenumerated file.
pub(super) fn compatible(a: &Manifest, b: &Manifest) -> Result<()> {
    let mut names = Names::default();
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
pub(super) fn create_missing(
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
    if n != expected.bytes {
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
    if bytes != expected.bytes || super::manifest::digest(h) != expected.sha256 {
        return Err("digest");
    }
    Ok(())
}
