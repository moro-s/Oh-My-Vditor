//! The profile lock is held from ticket consumption to checkpoint publication.
//! Recovery has no receive-pack path. The candidate must be reachable from a
//! fresh authenticated fetch before we can install its exact local tree.
use super::*;
use crate::library::sync::manifest::Entry;
use std::path::Path;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Phase {
    Sending,
    Remote,
    Local,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::library::dav::git_settings) struct Journal {
    batch: Uuid,
    digest: String,
    pub(super) born: String,
    pub(super) phase: Phase,
    count: usize,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Intent {
    schema: u8,
    binding: Uuid,
    batch: Uuid,
    born: String,
    local: Option<String>,
    index: String,
    remote: Option<String>,
    candidate: String,
    tree: String,
    before: BTreeMap<String, Entry>,
    files: tree::Files,
    absent: Paths,
    backups: BTreeMap<String, String>,
}

pub(super) fn record(
    dir: &Path,
    batch: Uuid,
    binding: Uuid,
    f: &Frame,
    c: &Candidate,
    born: String,
    p: &publish::Pending,
) -> Result<Option<Journal>> {
    if c.head == f.snapshot.tip && c.local_changes.is_empty() {
        return Ok(None);
    }
    let plan = f.view.plan.as_ref().ok_or("blocked")?;
    let absent = plan
        .steps
        .iter()
        .filter(|s| !c.files.contains_key(&s.path))
        .map(|s| s.path.clone())
        .collect();
    let intent = Intent {
        schema: 2,
        binding,
        batch,
        born: born.clone(),
        local: f.snapshot.tip.clone(),
        index: hash(&f.snapshot.index),
        remote: f.view.remote.clone(),
        candidate: c.head.clone().ok_or("branch")?,
        tree: c.tree.clone().ok_or("objects")?,
        before: f.snapshot.manifest.files.clone(),
        files: c.files.clone(),
        absent,
        backups: p.backups.clone(),
    };
    let raw = serde_json::to_vec(&intent).map_err(|_| "backup")?;
    if raw.len() > 64 * 1024 * 1024 {
        return Err("limit");
    }
    vault::store(&dir.join("intent.json"), &intent).map_err(|_| "backup")?;
    let journal = Journal {
        batch,
        digest: hash(raw),
        born,
        phase: Phase::Sending,
        count: plan.steps.len().max(c.local_changes.len()),
    };
    read(dir, &journal, binding)?;
    Ok(Some(journal))
}

fn read(dir: &Path, j: &Journal, id: Uuid) -> Result<Intent> {
    let raw = isolated::read(&dir.join("intent.json"), 64 * 1024 * 1024).map_err(|_| "journal")?;
    if hash(&raw) != j.digest {
        return Err("journal");
    }
    let receipt: Intent = serde_json::from_slice(&raw).map_err(|_| "journal")?;
    if receipt.schema != 2
        || receipt.binding != id
        || receipt.batch != j.batch
        || receipt.born != j.born
    {
        return Err("journal");
    }
    for (key, digest) in &receipt.backups {
        if key != "candidate.pack"
            && (key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err("journal");
        }
        let bytes = isolated::read(&dir.join(key), MAX as u64).map_err(|_| "backup")?;
        if &hash(bytes) != digest {
            return Err("backup");
        }
    }
    Ok(receipt)
}

impl Intent {
    fn changes(
        &self,
        snapshot: &Local,
    ) -> Result<(
        Paths,
        BTreeMap<String, Option<oh_my_vditor::compare::Content>>,
    )> {
        let mut conflicts = Paths::new();
        let mut missing = BTreeMap::new();
        for p in self.files.keys().chain(&self.absent) {
            if snapshot.manifest.skipped.contains_key(p) {
                return Err("scope");
            }
            let actual = snapshot.manifest.files.get(p);
            let desired = self.files.get(p);
            if actual.map(|e| &e.content) == desired {
                continue;
            }
            if actual != self.before.get(p) {
                conflicts.insert(p.clone());
            } else {
                missing.insert(p.clone(), desired.cloned());
            }
        }
        Ok((conflicts, missing))
    }
}

fn recompare(
    profile: &Profile,
    id: Uuid,
    conflicts: Paths,
    head: Option<String>,
    published: Option<String>,
) -> Result<Preview> {
    let mut cfg = profile.load()?;
    let b = cfg.git.as_mut().filter(|b| b.id == id).ok_or("stale")?;
    b.recovery = None;
    b.pending = None;
    b.compare_again = true;
    if let Some(fingerprint) = published {
        b.published = Some(fingerprint);
    }
    b.conflicts.extend(conflicts);
    b.observed = head.clone();
    if let Some(oid) = head {
        vault::store(
            &profile
                .dir
                .join(format!("git-seen-{}-{}.json", profile.scope, id)),
            &oid,
        )
        .map_err(|_| "repair")?;
    }
    profile.write(&cfg)?;
    Err("again")
}

pub(in crate::library::dav::git_settings::preview) async fn recover(
    profile: Profile,
    root: Root,
    b: Binding,
    batch: Uuid,
    allow_conflict: bool,
    active: impl Fn() -> Result<()>,
) -> Result<Preview> {
    let j = b
        .recovery
        .clone()
        .filter(|j| j.batch == batch)
        .ok_or("stale")?;
    let dir = profile.dir.join(format!("git-batch-{batch}"));
    let id = b.id;
    let phase = j.phase;
    let base = dir.clone();
    let receipt = work(move || read(&base, &j, id)).await?;
    let mut t = b.effective();
    if !advertisement::oid(&receipt.candidate, &t.format)
        || !advertisement::oid(&receipt.tree, &t.format)
        || b.pending.as_ref().is_some_and(|p| p != &receipt.candidate)
    {
        return Err("journal");
    }
    let r = root.clone();
    let repo = work(move || repository::inspect(&r)).await?;
    if repo.tip.as_ref() == Some(&receipt.candidate) {
        t.fingerprint = receipt.born.clone();
    }
    if !t.matches(&repo)
        || repo.born_fingerprint != receipt.born
        || (repo.tip != receipt.local && repo.tip.as_ref() != Some(&receipt.candidate))
    {
        return Err("branch");
    }
    active()?;
    let secret = Windows.read(&profile.key(&b.slot()))?;
    let remote = advertisement::read(&t, &secret).await?;
    active()?;
    if remote == receipt.remote
        && b.pending.is_some()
        && phase == Phase::Sending
        && repo.tip == receipt.local
    {
        return recompare(&profile, id, Paths::new(), remote, None);
    }
    let tip = remote.as_ref().ok_or("unreachable")?;
    let pack = fetch(&t, &secret, tip).await?;
    active()?;
    let approved: Paths = receipt
        .files
        .keys()
        .chain(&receipt.absent)
        .cloned()
        .collect();
    let (target, r, current, selected) = (t.clone(), root.clone(), tip.clone(), approved.clone());
    let (view, candidate, stage, conflicts, born) = work(move || {
        let snapshot = local(
            &r,
            &target,
            &selected,
            &receipt.files.keys().cloned().collect(),
        )?;
        if snapshot.tip != repo.tip {
            return Err("stale");
        }
        let applied = snapshot.tip.as_ref() == Some(&receipt.candidate);
        if (!applied && hash(&snapshot.index) != receipt.index)
            || (!applied && phase == Phase::Local)
        {
            return Err("index");
        }
        let (conflicts, local_changes) = receipt.changes(&snapshot)?;
        // Load the candidate from the remote's pack only. A locally saved
        // object by itself is never evidence of acceptance by the server.
        let f = build(
            &r,
            &b,
            snapshot,
            Some(receipt.candidate.clone()),
            Some(pack),
            None,
        )
        .map_err(|e| if e == "objects" { "unreachable" } else { e })?;
        if current != receipt.candidate {
            let line = Tree::load(
                &f.db,
                Some(&current),
                &target.format,
                &mut Names::default(),
                true,
            )?;
            if !line.ancestors.contains(&receipt.candidate) {
                return Err("unreachable");
            }
        }
        if let Some(code) = f.view.blocked {
            return Err(code);
        }
        if f.theirs.id.as_ref() != Some(&receipt.tree) || f.theirs.files != receipt.files {
            return Err("journal");
        }
        let c = Candidate {
            head: Some(receipt.candidate),
            tree: Some(receipt.tree),
            files: receipt.files,
            entries: f.theirs.entries.clone(),
            push: None,
            local_changes,
        };
        let stage = if conflicts.is_empty() && (!applied || !c.local_changes.is_empty()) {
            let retry = dir_for_retry(&r, &dir)?;
            Some(publish::prepare(&f, &r, &c, &target, retry)?)
        } else {
            None
        };
        Ok((f.view, c, stage, conflicts, receipt.born))
    })
    .await?;
    if advertisement::read(&t, &secret).await? != remote {
        return Err("changed");
    }
    active()?;
    if !conflicts.is_empty() {
        if !allow_conflict {
            return Err("external");
        }
        let published = (view.local == candidate.head).then_some(born);
        return recompare(&profile, id, conflicts, remote, published);
    }
    if let Some(pending) = stage {
        pending.finish().map_err(|_| "repair")?;
    }
    let mut view = finish(
        view,
        candidate,
        Completion {
            profile,
            root,
            t,
            secret,
            approved,
            batch,
            born,
            remote,
            pushed: false,
        },
        active,
    )
    .await?;
    // Even a previously committed transaction may still require a view refresh.
    if let Some(out) = &mut view.outcome {
        out.downloads.extend(
            view.plan
                .iter()
                .flat_map(|plan| &plan.steps)
                .filter_map(|s| {
                    s.expected
                        .remote
                        .as_ref()
                        .map(|c| (s.path.clone(), c.sha256.clone()))
                }),
        );
    }
    Ok(view)
}

fn dir_for_retry(root: &Root, dir: &Path) -> Result<std::path::PathBuf> {
    let _pin = root.pin()?;
    let _private = storage::directory(dir).map_err(|_| "backup")?;
    let retry = dir.join(format!("retry-{}", Uuid::new_v4()));
    fs::create_dir(&retry).map_err(|_| "backup")?;
    Ok(retry)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn intent() -> Intent {
        Intent {
            schema: 2,
            batch: Uuid::new_v4(),
            binding: Uuid::new_v4(),
            born: "e".repeat(64),
            local: None,
            index: hash([]),
            remote: None,
            candidate: "a".repeat(40),
            tree: "b".repeat(40),
            before: Default::default(),
            files: Default::default(),
            absent: Default::default(),
            backups: Default::default(),
        }
    }
    #[test]
    fn git06_receipt_and_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let mut i = intent();
        let key = hash("file");
        i.backups.insert(key.clone(), hash("private"));
        let path = tmp.path().join("intent.json");
        vault::store(&path, &i).unwrap();
        let j = Journal {
            digest: hash(fs::read(&path).unwrap()),
            batch: i.batch,
            born: i.born.clone(),
            count: 1,
            phase: Phase::Remote,
        };
        let verify = || read(tmp.path(), &j, i.binding);
        assert_eq!(verify().err(), Some("backup"));
        fs::write(tmp.path().join(&key), "private").unwrap();
        assert!(verify().is_ok());
        assert_eq!(read(tmp.path(), &j, Uuid::new_v4()).err(), Some("journal"));
        fs::write(tmp.path().join(&key), "damaged").unwrap();
        assert_eq!(verify().err(), Some("backup"));
        fs::write(&path, b"{}").unwrap();
        assert_eq!(verify().err(), Some("journal"));
    }
    #[test]
    fn git06_old_desired_external() {
        let mut i = intent();
        let mut snapshot = Local {
            tip: None,
            index: vec![],
            manifest: Manifest::default(),
            ignored: Default::default(),
        };
        let path = "资料.md".to_string();
        let id: storage::Id = serde_json::from_str("[1,2,3]").unwrap();
        let entry = |text: &str| Entry {
            content: oh_my_vditor::compare::Content {
                sha256: hash(text),
                bytes: text.len() as u64,
                kind: oh_my_vditor::compare::Kind::Note,
            },
            parent: id.clone(),
            id: id.clone(),
            revision: 1,
        };
        i.files.insert(path.clone(), entry("new").content);
        i.before.insert(path.clone(), entry("old"));
        for (value, conflict, writes) in [("old", 0, 1), ("new", 0, 0), ("user", 1, 0)] {
            snapshot.manifest.files.insert(path.clone(), entry(value));
            let (c, w) = i.changes(&snapshot).unwrap();
            assert_eq!((c.len(), w.len()), (conflict, writes));
        }
        i.files.clear();
        i.absent.insert(path.clone());
        assert!(i.changes(&snapshot).unwrap().0.contains(&path));
        snapshot.manifest.files.clear();
        assert!(i.changes(&snapshot).unwrap().1.is_empty());
    }
    #[test]
    fn git06_subject() {
        assert_eq!(subject(Some("同步两篇周报")), Ok("同步两篇周报"));
        assert_eq!(subject(None), Ok(MESSAGE));
        for bad in ["", "   ", "ok\nbody", "A\0B", &"a".repeat(121)] {
            assert_eq!(subject(Some(bad)), Err("message"));
        }
    }
}
