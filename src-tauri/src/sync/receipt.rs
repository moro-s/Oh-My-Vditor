//! Private state of one isolated client / endpoint binding. A missing key
//! carries no history. An explicit Absent is retained across restarts.
use super::{
    manifest::{Content, Entry, Paths},
    recovery::{decode, save, seal, Snapshot},
    scope::{Names, Root},
    Result,
};
use crate::storage;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Checkpoint {
    Absent,
    Present(Content),
}
impl Checkpoint {
    pub fn content(&self) -> Option<&Content> {
        match self {
            Self::Absent => None,
            Self::Present(content) => Some(content),
        }
    }
}
pub(super) type Baseline = BTreeMap<String, Checkpoint>;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    schema: u8,
    local: storage::Id,
    remote: storage::Id,
    files: Baseline,
    // Device identities at the point of agreement. Never compare these
    // across devices or treat an identity-only change as a new revision.
    identities: BTreeMap<String, (storage::Id, storage::Id)>,
}
pub(super) struct Receipt {
    path: PathBuf,
    pub original: Option<Snapshot>,
    record: Record,
    pub tracked: Paths,
}

impl Receipt {
    pub fn open(profile: &Path, endpoint: &str, local: &Root, remote: &Root) -> Result<Self> {
        let path = profile.join(format!("verified-{endpoint}.json"));
        let original = Snapshot::read(&path)?;
        Ok(Self {
            path,
            original,
            record: Record {
                schema: 2,
                local: local.id.clone(),
                remote: remote.id.clone(),
                files: Baseline::new(),
                identities: BTreeMap::new(),
            },
            tracked: Paths::new(),
        })
    }
    pub fn detach(&mut self) {
        self.record.files.clear();
        self.record.identities.clear();
        self.tracked.clear();
    }
    pub fn reset(&mut self) -> Result<()> {
        self.detach();
        self.original = save(&self.path, &self.original, &seal(&self.record)?)?;
        Ok(())
    }
    pub fn load(&mut self) -> Result<()> {
        let Some(raw) = &self.original else {
            return Ok(());
        };
        let record: Record = decode(raw.text()?)?;
        if record.schema != 2
            || record.local != self.record.local
            || record.remote != self.record.remote
        {
            return Err("receipt");
        }
        let mut names = Names::default();
        let mut tracked = Paths::new();
        for (path, point) in &record.files {
            names.register(path, false)?;
            if let Some(value) = point.content() {
                if value.sha256.len() != 64 || !value.sha256.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("receipt");
                }
                tracked.insert(path.clone());
            }
        }
        if !tracked.iter().eq(record.identities.keys()) {
            return Err("receipt");
        }
        self.record = record;
        self.tracked = tracked;
        Ok(())
    }
    pub fn identity(&self, path: &str, local: bool) -> Option<&storage::Id> {
        self.record
            .identities
            .get(path)
            .map(|(a, b)| if local { a } else { b })
    }
    pub fn base(&self) -> &Baseline {
        &self.record.files
    }
    pub fn current(&self) -> Result<()> {
        if Snapshot::read(&self.path)? != self.original {
            return Err("receipt-changed");
        }
        Ok(())
    }
    // Advance only after reading back this path. Unrelated entries keep
    // their previous state, including when a later transfer is interrupted.
    pub fn advance(
        &mut self,
        path: &str,
        local: Option<&Entry>,
        remote: Option<&Entry>,
    ) -> Result<()> {
        self.current()?;
        let mut files = self.record.files.clone();
        let mut identities = self.record.identities.clone();
        match (local, remote) {
            (Some(l), Some(r)) if l.content == r.content => {
                files.insert(path.to_owned(), Checkpoint::Present(l.content.clone()));
                identities.insert(path.to_owned(), (l.id.clone(), r.id.clone()));
            }
            (None, None) => {
                files.insert(path.to_owned(), Checkpoint::Absent);
                identities.remove(path);
            }
            _ => return Err("verify"),
        }
        let next = Record {
            schema: 2,
            local: self.record.local.clone(),
            remote: self.record.remote.clone(),
            files,
            identities,
        };
        self.original = save(&self.path, &self.original, &seal(&next)?)?;
        self.tracked = next.identities.keys().cloned().collect();
        self.record = next;
        Ok(())
    }
}
