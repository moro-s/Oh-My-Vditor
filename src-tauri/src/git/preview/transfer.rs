//! Confirmed, single-parent transfers. No user config, checkout or git add.
mod publish;
use super::*;
use crate::{library::sync::local::checked, vault};
use oh_my_vditor::compare::{Action, Checkpoint as Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::library::dav::git_settings) struct Checkpoint {
    schema: u8,
    pub(in crate::library::dav::git_settings) fingerprint: String,
    head: Option<String>,
    tree: Option<String>,
    pub(super) files: Baseline,
    identities: BTreeMap<String, storage::Id>,
    batch: Uuid,
    success: u64,
}
impl Checkpoint {
    pub(in crate::library::dav::git_settings) fn valid(&self, t: &Target) -> bool {
        self.schema == 1
            && self.fingerprint.len() == 64
            && self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
            && self.head.is_some() == self.tree.is_some()
            && self
                .head
                .iter()
                .chain(&self.tree)
                .all(|v| advertisement::oid(v, &t.format))
            && self.files.keys().eq(self.identities.keys())
            && self.files.iter().all(|(p, v)| {
                crate::library::sync::scope::validate(p).is_ok()
                    && v.content().is_some_and(|c| c.sha256.len() == 64)
            })
    }
}

#[derive(Serialize)]
pub(super) struct Outcome {
    head: Option<String>,
    pushed: bool,
    downloads: BTreeMap<String, String>,
    success: u64,
}
pub(super) fn qualified(root: &Root, t: &Target) -> bool {
    // No general deployment has yet demonstrated branch lifetime protection.
    #[cfg(test)]
    if crate::library::dav::tests::DESKTOP.get().is_some() {
        let Ok(home) = std::env::var("OMV_GT04_HOME") else {
            return false;
        };
        let Ok(url) = std::env::var("OMV_GT04_URL") else {
            return false;
        };
        return url.starts_with("https://127.0.0.1:")
            && t.url == url
            && t.reference == "refs/heads/notes"
            && ["A", "B"].iter().any(|n| {
                std::path::Path::new(&home)
                    .join(n)
                    .canonicalize()
                    .is_ok_and(|p| p == root.path)
            });
    }
    let _ = (root, t);
    false
}
pub(super) fn supported(plan: &Plan) -> bool {
    plan.steps
        .iter()
        .all(|s| matches!(s.action, Action::Upload | Action::Download | Action::Align))
}
fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "clock")?
        .as_secs())
}
fn oid(raw: Vec<u8>, t: &Target) -> Result<String> {
    let s = String::from_utf8(raw).map_err(|_| "objects")?;
    if !advertisement::oid(s.trim(), &t.format) {
        return Err("objects");
    }
    Ok(s.trim().to_owned())
}
const MAX: usize = 512 * 1024 * 1024;
const MESSAGE: &str = "Sync notes with Oh-My-Vditor";
struct Candidate {
    head: Option<String>,
    tree: Option<String>,
    files: tree::Files,
    push: Option<Vec<u8>>,
}
fn candidate(f: &Frame, root: &Root, t: &Target, create: bool) -> Result<Candidate> {
    let db = &f.db;
    let plan = f.view.plan.as_ref().ok_or("blocked")?;
    if !supported(plan)
        || !t.valid()
        || t.author.trim() != t.author
        || t.author.starts_with('.')
        || t.author.ends_with('.')
    {
        return Err("invalid");
    }
    let old = &f.view.remote;
    let upload = plan.steps.iter().any(|s| s.action == Action::Upload);
    if create != (old.is_none() && upload) {
        return Err("initial");
    }
    let mut entries = f.theirs.entries.clone();
    let mut files = f.theirs.files.clone();
    // No index-only adoption of a changed out-of-scope path.
    for p in f.ours.entries.keys().chain(entries.keys()) {
        if f.ours.entries.get(p) != entries.get(p)
            && (!files.contains_key(p)
                || f.view.remote_skipped.contains_key(p)
                || f.view.local_skipped.contains_key(p))
        {
            return Err("scope");
        }
    }
    files.retain(|p, _| !f.view.remote_skipped.contains_key(p));
    if !upload {
        return Ok(Candidate {
            head: old.clone(),
            tree: f.theirs.id.clone(),
            files,
            push: None,
        });
    }
    if let Some(parent) = old {
        db.run(&["read-tree", parent], &[])?;
    }
    let mut changes = Vec::new();
    let mut total = 0u64;
    for step in plan.steps.iter().filter(|s| s.action == Action::Upload) {
        let p = &step.path;
        let content = step.expected.local.as_ref().ok_or("stale")?;
        total = total
            .checked_add(content.bytes)
            .filter(|n| *n <= 256 * 1024 * 1024)
            .ok_or("limit")?;
        let (_pins, file) = checked(root, &f.snapshot.manifest, p)?;
        let mut bytes = Vec::new();
        file.ok_or("stale")?
            .take(content.bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "source")?;
        if hash(&bytes) != content.sha256 {
            return Err("stale");
        }
        let blob = oid(
            db.run(&["hash-object", "--no-filters", "-w", "--stdin"], &bytes)?,
            t,
        )?;
        let mode = entries.get(p).map_or("100644", |v| &v.0).to_owned();
        changes.extend_from_slice(format!("{mode} {blob}\t{p}\0").as_bytes());
        entries.insert(p.clone(), (mode, blob));
        files.insert(p.clone(), content.clone());
    }
    db.run(&["update-index", "-z", "--index-info"], &changes)?;
    let tree = oid(db.run(&["write-tree"], &[])?, t)?;
    if Some(&tree) == f.theirs.id.as_ref() {
        return Err("stale");
    }
    let parent = old
        .as_ref()
        .map(|id| format!("parent {id}\n"))
        .unwrap_or_default();
    let who = format!("{} <{}> {} +0000", t.author, t.email, now()?);
    let raw = format!("tree {tree}\n{parent}author {who}\ncommitter {who}\n\n{MESSAGE}\n");
    let head = oid(
        db.run(
            &["hash-object", "-t", "commit", "-w", "--stdin"],
            raw.as_bytes(),
        )?,
        t,
    )?;
    if db.run(&["cat-file", "commit", &head], &[])? != raw.as_bytes() {
        return Err("objects");
    }
    let actual = Tree::load(db, Some(&head), &t.format, &mut Names::default(), true)?;
    if actual.entries != entries || actual.files != files || actual.id.as_ref() != Some(&tree) {
        return Err("scope");
    }
    let exclude = old
        .as_ref()
        .map(|id| format!("^{id}\n"))
        .unwrap_or_default();
    let revs = format!("{head}\n{exclude}");
    let (_, pack) = db.exec(
        &["pack-objects", "--stdout", "--revs"],
        revs.as_bytes(),
        MAX,
        false,
    )?;
    let zero = "0".repeat(head.len());
    let from = old.as_ref().unwrap_or(&zero);
    let line = format!(
        "{from} {head} {}\0report-status object-format={}\n",
        t.reference, t.format
    );
    let mut body = format!("{:04x}{line}0000", line.len() + 4).into_bytes();
    body.extend(pack);
    Ok(Candidate {
        head: Some(head),
        tree: Some(tree),
        files,
        push: Some(body),
    })
}

async fn push(t: &Target, secret: &Secret, body: Vec<u8>) -> Result<()> {
    // The single receive-pack command itself carries the expected old oid.
    let mut response = http::git_pack()?
        .post(format!("{}/git-receive-pack", t.url))
        .header("Content-Type", "application/x-git-receive-pack-request")
        .header("Accept", "application/x-git-receive-pack-result")
        .basic_auth(&t.account, Some(secret.as_str()))
        .body(body)
        .send()
        .await
        .map_err(|_| "pending")?;
    if response.status().as_u16() != 200
        || response
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            != Some("application/x-git-receive-pack-result")
    {
        return Err("pending");
    }
    let mut reply = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "pending")? {
        if reply.len() + chunk.len() > 65536 {
            return Err("pending");
        }
        reply.extend(chunk)
    }
    let ok = format!("ok {}\n", t.reference);
    let expected = format!("000eunpack ok\n{:04x}{ok}0000", ok.len() + 4);
    if reply == expected.as_bytes() {
        Ok(())
    } else {
        Err("pending")
    }
}

async fn verify_remote(t: &Target, secret: &Secret, c: &Candidate) -> Result<()> {
    if advertisement::read(t, secret).await? != c.head {
        return Err("changed");
    }
    if let Some(id) = &c.head {
        let pack = fetch(t, secret, id).await?;
        let (fmt, head, tree) = (t.format.clone(), id.clone(), c.tree.clone());
        work(move || {
            let db = Private::new(&fmt)?;
            db.unpack(&pack)?;
            if Tree::load(&db, Some(&head), &fmt, &mut Names::default(), true)?.id != tree {
                return Err("objects");
            }
            Ok(())
        })
        .await?;
        if advertisement::read(t, secret).await? != c.head {
            return Err("changed");
        }
    }
    Ok(())
}

pub(super) async fn apply(
    frame: Frame,
    profile: Profile,
    root: Root,
    b: Binding,
    secret: Secret,
    create: bool,
    mut approved: Paths,
) -> Result<Preview> {
    let t = b.effective();
    let batch = Uuid::new_v4();
    let backup = profile.dir.join(format!("git-batch-{batch}"));
    let (r, target) = (root.clone(), t.clone());
    let binding_id = b.id;
    let (mut view, mut candidate, staged, born) = work(move || {
        let repo = repository::inspect(&r)?;
        if !target.matches(&repo) || target.reference != format!("refs/heads/{}", repo.branch) {
            return Err("branch");
        }
        let candidate = candidate(&frame, &r, &target, create)?;
        fs::create_dir(&backup).map_err(|_| "backup")?;
        let receipt = serde_json::json!({
            "schema":1,"batch":batch,"binding":binding_id,"local":frame.snapshot.tip,
            "index":hash(&frame.snapshot.index),"remote":frame.view.remote,
            "candidate":candidate.head,"tree":candidate.tree,"plan":frame.view.plan
        });
        vault::store(&backup.join("intent.json"), &receipt).map_err(|_| "backup")?;
        let staged = publish::prepare(&frame, &r, &candidate, &target, backup)?;
        Ok((frame.view, candidate, staged, repo.born_fingerprint))
    })
    .await?;
    let pushed = candidate.push.is_some();
    let mut cfg = profile.load()?;
    let binding = cfg.git.as_mut().filter(|v| v.id == b.id).ok_or("stale")?;
    if advertisement::read(&t, &secret).await? != view.remote {
        return Err("changed");
    }
    if let Some(body) = candidate.push.take() {
        binding.pending = candidate.head.clone();
        profile.write(&cfg)?;
        push(&t, &secret, body).await?;
    }
    verify_remote(&t, &secret, &candidate)
        .await
        .map_err(|e| if pushed { "pending" } else { e })?;
    staged
        .finish()
        .map_err(|e| if pushed { "repair" } else { e })?;
    let mut target = t.clone();
    if candidate.head.is_some() {
        target.fingerprint = born;
    }
    approved.extend(candidate.files.keys().cloned());
    let (r, t2) = (root.clone(), target.clone());
    let check = work(move || {
        let after = local(&r, &t2, &approved)?;
        let (tree, staged) = local_tree(&r, &after, &t2.format, &mut Names::default())?;
        if !staged.is_empty() {
            return Err("index");
        }
        Ok((after, tree.id))
    })
    .await
    .map_err(|_| "repair")?;
    if check.0.tip != candidate.head || check.1 != candidate.tree {
        return Err("repair");
    }
    let mut identities = BTreeMap::new();
    let mut files = Baseline::new();
    for (name, content) in candidate.files {
        let entry = check.0.manifest.files.get(&name).ok_or("repair")?;
        if content != entry.content {
            return Err("repair");
        }
        identities.insert(name.clone(), entry.id.clone());
        files.insert(name, Value::Present(content));
    }
    if advertisement::read(&t, &secret)
        .await
        .map_err(|_| "repair")?
        != candidate.head
    {
        return Err("repair");
    }
    let success = now()?;
    let binding = cfg.git.as_mut().ok_or("stale")?;
    binding.checkpoint = Some(Checkpoint {
        schema: 1,
        fingerprint: target.fingerprint,
        head: candidate.head.clone(),
        tree: candidate.tree,
        files,
        identities,
        batch,
        success,
    });
    binding.pending = None;
    binding.observed = candidate.head.clone();
    if let Some(id) = &candidate.head {
        vault::store(
            &profile
                .dir
                .join(format!("git-seen-{}-{}.json", profile.scope, b.id)),
            id,
        )
        .map_err(|_| "repair")?;
    }
    profile.write(&cfg).map_err(|_| "repair")?;
    let downloads = view
        .plan
        .iter()
        .flat_map(|v| &v.steps)
        .filter(|s| s.action == Action::Download)
        .filter_map(|s| {
            s.expected
                .remote
                .as_ref()
                .map(|c| (s.path.clone(), c.sha256.clone()))
        })
        .collect();
    view.outcome = Some(Outcome {
        head: candidate.head,
        pushed,
        downloads,
        success,
    });
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git04_identity_and_gate() {
        let temp = tempfile::tempdir().unwrap();
        let root = Root {
            path: temp.path().into(),
            id: storage::directory(temp.path()).unwrap().id,
        };
        let mut t = Target {
            fingerprint: "a".repeat(64),
            remote: "origin".into(),
            reference: "refs/heads/notes".into(),
            url: "https://example.invalid/R.git".into(),
            format: "sha256".into(),
            author: "测试".into(),
            email: "test@example.invalid".into(),
            account: "demo".into(),
        };
        assert!(!qualified(&root, &t));
        let data = Manifest::default();
        let mut view = compare_trees(
            Local {
                manifest: data.clone(),
                tip: None,
                index: vec![],
                ignored: Paths::new(),
            },
            Tree::default(),
            Tree::default(),
            None,
            vec![],
            None,
            &Baseline::new(),
        )
        .unwrap();
        assert!(view.plan.as_ref().unwrap().steps.is_empty());
        let db = Private::new(&t.format).unwrap();
        view.writable = true;
        let frame = Frame {
            db,
            snapshot: Local {
                manifest: data,
                tip: None,
                index: vec![],
                ignored: Paths::new(),
            },
            ours: Tree::default(),
            theirs: Tree::default(),
            view,
        };
        let empty = candidate(&frame, &root, &t, false).unwrap();
        assert!(empty.head.is_none() && empty.push.is_none());
        t.author.clear();
        assert_eq!(candidate(&frame, &root, &t, true).err(), Some("invalid"));
        t.author = "Fixture".into();
        t.email.clear();
        assert_eq!(candidate(&frame, &root, &t, true).err(), Some("invalid"));
    }
    #[test]
    fn git04_rollback() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("unpublished.md");
        let tx = storage::transaction::Batch::new().unwrap();
        tx.stage(&path, &[], None, false, |_, file| {
            file.unwrap().write_all(b"new bytes").map_err(|_| "stage")
        })
        .unwrap();
        let occupied = dir.path().join("index");
        fs::write(&occupied, b"external").unwrap();
        assert!(tx
            .stage(&occupied, &[], None, false, |_, _| Ok(()))
            .is_err());
        drop(tx);
        assert!(!path.exists());
        assert_eq!(fs::read(occupied).unwrap(), b"external");
    }
}
