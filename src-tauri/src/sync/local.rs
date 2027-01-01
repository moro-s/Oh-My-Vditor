//! Pin and verify the local NTFS side before a conditional operation.
use super::{
    manifest::{Content, Manifest},
    scope::{self, Root},
    Result,
};
use crate::storage::{self, transaction};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io::Seek, path::Path};

pub(super) fn pin_chain(
    root: &Root,
    parents: &BTreeMap<String, storage::Id>,
    path: &str,
    allow_missing: bool,
) -> Result<Vec<storage::Parent>> {
    let mut pins = vec![root.pin()?];
    let mut prefix = String::new();
    for part in path.split('/').take(path.matches('/').count()) {
        if !prefix.is_empty() {
            prefix.push('/')
        }
        prefix.push_str(part);
        let dir = root.path.join(&prefix);
        if !parents.contains_key(&prefix) {
            if !allow_missing {
                return Err("parent");
            }
            absent(&dir)?;
            break;
        }
        let parent = storage::directory(&dir).map_err(|_| "directory")?;
        if parents.get(&prefix).is_some_and(|id| *id != parent.id) {
            return Err("parent");
        }
        pins.push(parent);
    }
    Ok(pins)
}
pub(in crate::library) fn verify(file: &mut fs::File, expected: &Content) -> Result<()> {
    let mut h = Sha256::new();
    let bytes = super::manifest::stream(file, &mut h, false)?;
    if bytes != expected.bytes || super::manifest::digest(h) != expected.sha256 {
        return Err("digest");
    }
    Ok(())
}

pub(super) fn absent(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err("stale"),
    }
}

// Pin existing ancestors even for an expected absence. Never traverse a new
// intermediate directory just to prove that a leaf does not exist.
pub(in crate::library) fn checked(
    root: &Root,
    data: &Manifest,
    path: &str,
) -> Result<(Vec<storage::Parent>, Option<fs::File>)> {
    scope::validate(path)?;
    if let Some(entry) = data.files.get(path) {
        let pins = pin_chain(root, &data.dirs, path, false)?;
        let (mut f, id) = storage::binary(&root.path.join(path)).map_err(|_| "source")?;
        if id != entry.id || transaction::revision(&f)? != entry.revision {
            return Err("stale");
        }
        verify(&mut f, &entry.content)?;
        f.rewind().map_err(|_| "rewind")?;
        return Ok((pins, Some(f)));
    }
    let mut pins = vec![root.pin()?];
    for (end, _) in path.match_indices('/') {
        let p = &path[..end];
        let Some(expected) = data.dirs.get(p) else {
            absent(&root.path.join(p))?;
            return Ok((pins, None));
        };
        let dir = storage::directory(&root.path.join(p)).map_err(|_| "directory")?;
        if *expected != dir.id {
            return Err("parent");
        }
        pins.push(dir);
    }
    absent(&root.path.join(path))?;
    Ok((pins, None))
}
