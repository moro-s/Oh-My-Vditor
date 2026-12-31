//! Test-only bootstrap receipt. A verified path that disappears is blocked,
//! never silently re-created. Three-way decisions belong to the next stage.
use super::{
    manifest::{Manifest, Paths},
    scope::{Names, Root},
    Result,
};
use crate::storage;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    local: storage::Id,
    remote: storage::Id,
    files: BTreeMap<String, String>,
}
pub(super) struct Receipt {
    path: PathBuf,
    original: Option<(storage::Id, String)>,
    record: Record,
    pub tracked: Paths,
}

impl Receipt {
    pub fn load(profile: &Path, endpoint: &str, local: &Root, remote: &Root) -> Result<Self> {
        let path = profile.join(format!("verified-{endpoint}.json"));
        let original = match path.symlink_metadata() {
            Ok(_) => Some(storage::read(&path).map_err(|_| "receipt")?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err("receipt"),
        };
        let record: Record = match &original {
            Some((_, data)) => serde_json::from_str(data).map_err(|_| "receipt")?,
            None => Record {
                local: local.id.clone(),
                remote: remote.id.clone(),
                files: BTreeMap::new(),
            },
        };
        if record.local != local.id || record.remote != remote.id {
            return Err("receipt");
        }
        let mut names = Names::default();
        for (path, digest) in &record.files {
            names.register(path, false)?;
            if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("receipt");
            }
        }
        let tracked = record.files.keys().cloned().collect();
        Ok(Self {
            path,
            original,
            record,
            tracked,
        })
    }
    pub fn check(&self, data: &Manifest) -> Result<()> {
        if !self
            .tracked
            .iter()
            .all(|path| data.files.contains_key(path))
        {
            return Err("missing-tracked");
        }
        Ok(())
    }
    pub fn store(&mut self, data: &Manifest) -> Result<()> {
        self.check(data)?;
        let files = data
            .files
            .iter()
            .map(|(p, e)| (p.clone(), e.sha256.clone()))
            .collect();
        if self.record.files == files {
            return Ok(());
        }
        let next = Record {
            local: self.record.local.clone(),
            remote: self.record.remote.clone(),
            files,
        };
        let text = serde_json::to_string(&next).map_err(|_| "receipt")?;
        if let Some((id, old)) = &self.original {
            storage::replace(&self.path, id, old, &text, |_, _| Ok(())).map_err(|_| "receipt")?;
        } else {
            crate::publish_copy(&self.path, text.as_bytes()).map_err(|_| "receipt")?;
        }
        let saved = storage::read(&self.path).map_err(|_| "receipt")?;
        if saved.1 != text {
            return Err("receipt");
        }
        self.original = Some(saved);
        self.tracked = next.files.keys().cloned().collect();
        self.record = next;
        Ok(())
    }
}
