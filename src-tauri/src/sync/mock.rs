//! Disk-backed fake endpoint. All writes are confined to disposable fixtures.
use super::{
    manifest::{Manifest, Paths},
    scope::{Names, Root},
    Result,
};
use serde::{Deserialize, Serialize};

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
    ReadOnly,
    Occupied,
    NoSpace,
    ShortStage,
    Flush,
    Unsupported,
    Expired,
    Second,
    AfterCopy,
    AttachmentCommit,
    NoteCommit,
    Interactive,
    Barrier {
        at: super::recovery::Phase,
        index: usize,
    },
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
    pub verified: u64,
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
            fault.signal(super::recovery::Phase::Listing, i + 1)?;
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
