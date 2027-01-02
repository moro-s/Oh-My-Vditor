//! Confirmed transfers with explicitly reviewed history. No user config, checkout or git add.
mod publish;
mod recovery;
use super::*;
use crate::{library::sync::local::checked, vault};
use oh_my_vditor::compare::{Action, Checkpoint as Value};
pub(super) use recovery::recover;
pub(in crate::library::dav::git_settings) use recovery::Journal;
use recovery::Phase;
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
    #[serde(default)]
    pub(super) parents: std::collections::HashMap<String, storage::Id>,
    batch: Uuid,
    pub(in crate::library::dav::git_settings) success: u64,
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
            && self
                .parents
                .keys()
                .all(|p| crate::library::sync::scope::validate(p).is_ok())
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
    removed: Paths,
    downloads: BTreeMap<String, String>,
    success: u64,
    again: bool,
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
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::library::dav::git_settings) struct Rejected {
    pub(super) head: String,
    tree: String,
    base: String,
    batch: Uuid,
    stamp: String,
}
// No inference from commit messages or author names. Only the private batch
// recorded by this binding after a definitive rejection can supply parent two.
pub(super) fn check_line(
    f: &mut Frame,
    line: Rejected,
    dir: &std::path::Path,
    t: &Target,
) -> Result<()> {
    for id in [&line.head, &line.base, &line.tree] {
        if !advertisement::oid(id, &t.format) {
            return Err("history");
        }
    }
    if !f.theirs.ancestors.contains(&line.base) {
        return Err("rewritten");
    }
    if f.view.remote.as_ref() == Some(&line.base) || f.theirs.ancestors.contains(&line.head) {
        return Ok(());
    }
    if f.snapshot.stamp()? != line.stamp {
        // Changed input invalidates the old merge option. Keep the private
        // archive for recovery and compare today's working bytes independently.
        return Ok(());
    }
    let path = dir.join(format!("git-batch-{}", line.batch));
    let _pin = storage::directory(&path).map_err(|_| "history")?;
    f.db.unpack(&isolated::read(&path.join("candidate.pack"), MAX as u64)?)?;
    let parents =
        f.db.run(&["rev-list", "--parents", "-1", &line.head, "--"], &[])?;
    let common = f.db.run(
        &[
            "merge-base",
            "--all",
            &line.head,
            f.view.remote.as_ref().ok_or("history")?,
        ],
        &[],
    )?;
    if parents != format!("{} {}\n", line.head, line.base).as_bytes()
        || common != format!("{}\n", line.base).as_bytes()
        || Tree::load(
            &f.db,
            Some(&line.head),
            &t.format,
            &mut Names::default(),
            true,
        )?
        .id
        .as_ref()
            != Some(&line.tree)
    {
        return Err("history");
    }
    f.view.fork = Some(line);
    Ok(())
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
    entries: tree::Entries,
    local_changes: BTreeMap<String, Option<oh_my_vditor::compare::Content>>,
    push: Option<Vec<u8>>,
}
fn candidate(f: &Frame, root: &Root, t: &Target, create: bool, message: &str) -> Result<Candidate> {
    let db = &f.db;
    let plan = f.view.plan.as_ref().ok_or("blocked")?;
    if !f.view.review.pending.is_empty()
        || !t.valid()
        || t.author.trim() != t.author
        || t.author.starts_with('.')
        || t.author.ends_with('.')
    {
        return Err("invalid");
    }
    let old = &f.view.remote;
    let mut entries = f.theirs.entries.clone();
    let mut files = f.theirs.files.clone();
    // No index-only adoption of a changed out-of-scope path.
    for p in f.ours.entries.keys().chain(entries.keys()) {
        if f.ours.entries.get(p) != entries.get(p)
            && ((!files.contains_key(p)
                && !plan.steps.iter().any(|s| {
                    &s.path == p
                        && (s.expected.base.is_some()
                            || (s.action == Action::Upload
                                && s.expected.local.is_some()
                                && s.expected.remote.is_none()
                                && !entries.contains_key(p)))
                }))
                || f.view.remote_skipped.contains_key(p)
                || f.view.local_skipped.contains_key(p))
        {
            return Err("scope");
        }
    }
    files.retain(|p, _| !f.view.remote_skipped.contains_key(p));
    let previous = files.clone();
    for step in plan.steps.iter().filter(|s| s.action == Action::Upload) {
        files.insert(
            step.path.clone(),
            step.expected.local.clone().ok_or("stale")?,
        );
    }
    for (p, value) in &f.view.review.changes {
        if let Some(v) = value {
            files.insert(p.clone(), v.clone());
        } else {
            files.remove(p);
        }
    }
    let mut local_changes = BTreeMap::new();
    for p in files.keys().chain(f.view.review.changes.keys()) {
        if files.get(p) != f.snapshot.manifest.files.get(p).map(|v| &v.content) {
            local_changes.insert(p.clone(), files.get(p).cloned());
        }
    }
    let upload = files != previous || f.view.fork.is_some();
    if create != (old.is_none() && upload) {
        return Err("initial");
    }
    if !upload {
        return Ok(Candidate {
            head: old.clone(),
            tree: f.theirs.id.clone(),
            files,
            entries,
            local_changes,
            push: None,
        });
    }
    if let Some(parent) = old {
        db.run(&["read-tree", parent], &[])?;
    }
    let mut changes = Vec::new();
    for p in previous.keys().filter(|p| !files.contains_key(*p)) {
        let (_, id) = entries.remove(p).ok_or("scope")?;
        changes.extend_from_slice(format!("0 {}\t{p}\0", "0".repeat(id.len())).as_bytes());
    }
    let mut total = 0u64;
    let mut paths = Vec::new();
    let mut names = String::new();
    for (p, content) in &files {
        if previous.get(p) == Some(content) {
            continue;
        }
        total = total
            .checked_add(content.bytes)
            .filter(|n| *n <= 256 * 1024 * 1024)
            .ok_or("limit")?;
        let bytes = match f.view.review.bodies.get(p) {
            Some(v) => v.clone(),
            None => review::local_bytes(root, &f.snapshot, p)?,
        };
        if hash(&bytes) != content.sha256 {
            return Err("stale");
        }
        // Git sees only generated ASCII names inside this private repository.
        // One process for the whole batch, with the same byte and tree checks.
        let name = format!("input-{}", paths.len());
        let mut file = fs::File::create_new(db.dir.path().join(&name)).map_err(|_| "private")?;
        std::io::Write::write_all(&mut file, &bytes).map_err(|_| "private")?;
        paths.push(p);
        names.push_str(&name);
        names.push('\n');
    }
    let ids = if paths.is_empty() {
        vec![]
    } else {
        db.run(
            &["hash-object", "--no-filters", "-w", "--stdin-paths"],
            names.as_bytes(),
        )?
    };
    let mut blobs = std::str::from_utf8(&ids)
        .map_err(|_| "objects")?
        .lines()
        .map(str::as_bytes);
    for p in paths {
        let blob = oid(blobs.next().ok_or("objects")?.to_vec(), t)?;
        let mode = entries.get(p).map_or("100644", |v| &v.0).to_owned();
        changes.extend_from_slice(format!("{mode} {blob}\t{p}\0").as_bytes());
        entries.insert(p.clone(), (mode, blob));
    }
    if blobs.next().is_some() {
        return Err("objects");
    }
    db.run(&["update-index", "-z", "--index-info"], &changes)?;
    let tree = oid(db.run(&["write-tree"], &[])?, t)?;
    if Some(&tree) == f.theirs.id.as_ref() && f.view.fork.is_none() {
        return Err("stale");
    }
    let mut parent = old
        .as_ref()
        .map(|id| format!("parent {id}\n"))
        .unwrap_or_default();
    if let Some(line) = &f.view.fork {
        parent.push_str(&format!("parent {}\n", line.head));
    }
    let who = format!("{} <{}> {} +0000", t.author, t.email, now()?);
    let raw = format!("tree {tree}\n{parent}author {who}\ncommitter {who}\n\n{message}\n");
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
    let actual = Tree::tracked(
        db,
        Some(&head),
        &t.format,
        &mut Names::default(),
        true,
        &files.keys().cloned().collect(),
    )?;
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
        entries,
        local_changes,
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
    } else if rejected(&reply, &t.reference) {
        Err("rejected")
    } else {
        Err("pending")
    }
}

fn rejected(reply: &[u8], reference: &str) -> bool {
    let Some(packet) = reply
        .strip_prefix(b"000eunpack ok\n")
        .and_then(|p| p.strip_suffix(b"0000"))
    else {
        return false;
    };
    let Some(line) = packet.get(4..) else {
        return false;
    };
    packet.starts_with(format!("{:04x}", packet.len()).as_bytes())
        && line
            .strip_prefix(format!("ng {reference} ").as_bytes())
            .and_then(|s| s.strip_suffix(b"\n"))
            .is_some_and(|s| !s.is_empty() && !s.iter().any(u8::is_ascii_control))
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

pub(super) struct Execution {
    pub clean_only: bool,
    pub create: bool,
    pub approved: Paths,
    pub message: Option<String>,
}
fn subject(input: Option<&str>) -> Result<&str> {
    let value = input.unwrap_or(MESSAGE);
    if value.trim() != value
        || value.is_empty()
        || value.chars().count() > 120
        || value.chars().any(char::is_control)
    {
        return Err("message");
    }
    Ok(value)
}

// Only the isolated test worker, after root and endpoint qualification, can
// pause at a fixed boundary. No IPC parameter selects paths or fault modes.
pub(super) fn point(_name: &str) -> Result<()> {
    #[cfg(test)]
    if crate::library::dav::tests::DESKTOP.get().is_some() && std::env::var_os("OMV_GT06").is_some()
    {
        let home = std::path::PathBuf::from(std::env::var_os("OMV_GT04_HOME").ok_or("fixture")?);
        let signal = home.join("fault");
        let Ok(mode) = fs::read_to_string(&signal) else {
            return Ok(());
        };
        if mode == format!("fail-{_name}") {
            return Err("fixture");
        }
        if mode == _name {
            fs::write(home.join("reached"), _name).map_err(|_| "fixture")?;
            let start = Instant::now();
            while signal.exists() {
                if start.elapsed().as_secs() > 60 {
                    return Err("fixture");
                }
                std::thread::sleep(std::time::Duration::from_millis(30))
            }
        }
    }
    Ok(())
}

pub(super) fn unchanged(frame: &Frame, b: &Binding) -> bool {
    // Confirmation already fetched and validated the complete pack and local
    // history, checked the index, then scanned the working tree a second time.
    // Only a byte- and identity-identical checkpoint can omit the write phase.
    !b.compare_again
        && b.conflicts.is_empty()
        && b.rejected.is_none()
        && frame
            .view
            .plan
            .as_ref()
            .is_some_and(|plan| plan.steps.is_empty())
        && frame.view.local == frame.view.remote
        && frame.ours.id == frame.theirs.id
        && frame.view.fork.is_none()
        && frame.view.review.changes.is_empty()
        && b.checkpoint.as_ref().is_some_and(|c| {
            c.success != 0
                && c.head == frame.view.remote
                && c.tree == frame.theirs.id
                && c.files.len() == frame.theirs.files.len()
                && frame.theirs.files.iter().all(|(path, v)| {
                    frame.snapshot.manifest.files.get(path).is_some_and(|e| {
                        &e.content == v
                            && c.identities.get(path) == Some(&e.id)
                            && c.files.get(path).and_then(Value::content) == Some(v)
                    })
                })
        })
}
pub(super) async fn apply(
    frame: Frame,
    profile: Profile,
    root: Root,
    b: Binding,
    secret: Secret,
    execution: Execution,
    active: impl Fn() -> Result<()>,
) -> Result<Preview> {
    let Execution {
        clean_only,
        create,
        approved,
        message,
    } = execution;
    let t = b.effective();
    if !create && unchanged(&frame, &b) {
        subject(message.as_deref())?;
        let repo = repository::inspect(&root)?;
        if !t.matches(&repo) || t.reference != format!("refs/heads/{}", repo.branch) {
            return Err("branch");
        }
        if advertisement::read(&t, &secret).await? != frame.view.remote {
            return Err("changed");
        }
        active()?;
        let mut cfg = profile.load()?;
        let check = cfg
            .git
            .as_mut()
            .filter(|entry| entry.id == b.id)
            .and_then(|entry| entry.checkpoint.as_mut())
            .ok_or("stale")?;
        let success = now()?;
        check.success = success;
        profile.write(&cfg)?;
        let mut view = frame.view;
        view.outcome = Some(Outcome {
            head: view.remote.clone(),
            pushed: false,
            removed: Paths::new(),
            downloads: BTreeMap::new(),
            success,
            again: false,
        });
        return Ok(view);
    }
    if clean_only {
        return Err("changed");
    }
    let batch = Uuid::new_v4();
    let backup = profile.dir.join(format!("git-batch-{batch}"));
    let (r, target) = (root.clone(), t.clone());
    let binding_id = b.id;
    let (view, mut candidate, staged, journal, stamp) = work(move || {
        let repo = repository::inspect(&r)?;
        if !target.matches(&repo) || target.reference != format!("refs/heads/{}", repo.branch) {
            return Err("branch");
        }
        point("before-candidate")?;
        let candidate = candidate(&frame, &r, &target, create, subject(message.as_deref())?)?;
        point("candidate")?;
        fs::create_dir(&backup).map_err(|_| "backup")?;
        let staged = publish::prepare(&frame, &r, &candidate, &target, backup.clone())?;
        let journal = recovery::record(
            &backup,
            batch,
            binding_id,
            &frame,
            &candidate,
            repo.born_fingerprint,
            &staged,
        )?;
        Ok((
            frame.view,
            candidate,
            staged,
            journal,
            frame.snapshot.stamp()?,
        ))
    })
    .await?;
    active()?;
    let pushed = candidate.push.is_some();
    let mut cfg = profile.load()?;
    let binding = cfg.git.as_mut().filter(|v| v.id == b.id).ok_or("stale")?;
    if advertisement::read(&t, &secret).await? != view.remote {
        return Err("changed");
    }
    active()?;
    binding.recovery = journal.clone();
    if let Some(body) = candidate.push.take() {
        binding.pending = candidate.head.clone();
        profile.write(&cfg)?;
        point("before-push")?;
        active()?;
        match push(&t, &secret, body).await {
            Err("rejected") => {
                let binding = cfg.git.as_mut().ok_or("pending")?;
                binding.pending = None;
                binding.recovery = None;
                binding.compare_again = true;
                if view.fork.is_none() {
                    if let (Some(base), Some(head), Some(tree)) =
                        (&view.remote, &candidate.head, &candidate.tree)
                    {
                        binding.rejected = Some(Rejected {
                            head: head.clone(),
                            base: base.clone(),
                            tree: tree.clone(),
                            batch,
                            stamp,
                        });
                    }
                }
                profile.write(&cfg).map_err(|_| "pending")?;
                return Err("rejected");
            }
            result => result?,
        }
        point("received")?;
    }
    active()?;
    verify_remote(&t, &secret, &candidate)
        .await
        .map_err(|e| if pushed { "pending" } else { e })?;
    if let Some(mut journal) = journal.clone() {
        journal.phase = Phase::Remote;
        cfg.git.as_mut().ok_or("stale")?.recovery = Some(journal);
        profile.write(&cfg).map_err(|_| "repair")?;
    }
    point("verified")?;
    active()?;
    staged.finish().map_err(|_| "repair")?;
    if let Some(j) = cfg.git.as_mut().and_then(|b| b.recovery.as_mut()) {
        j.phase = Phase::Local;
        profile.write(&cfg).map_err(|_| "repair")?;
    }
    point("local")?;
    active()?;
    let born = journal
        .map(|j| j.born)
        .unwrap_or_else(|| t.fingerprint.clone());
    let remote = candidate.head.clone();
    finish(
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
            pushed,
        },
        active,
    )
    .await
}

struct Completion {
    profile: Profile,
    root: Root,
    t: Target,
    secret: Secret,
    approved: Paths,
    batch: Uuid,
    born: String,
    remote: Option<String>,
    pushed: bool,
}
async fn finish(
    mut view: Preview,
    candidate: Candidate,
    context: Completion,
    active: impl Fn() -> Result<()>,
) -> Result<Preview> {
    let Completion {
        profile,
        root,
        t,
        secret,
        approved,
        batch,
        born,
        remote,
        pushed,
    } = context;
    let mut cfg = profile.load()?;
    let again = remote != candidate.head;
    let mut target = t.clone();
    if candidate.head.is_some() {
        target.fingerprint = born;
    }
    let tracked = candidate.files.keys().cloned().collect();
    let (r, t2) = (root.clone(), target.clone());
    let check = work(move || {
        let after = local(&r, &t2, &approved, &tracked)?;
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
    let removed: Paths = candidate
        .local_changes
        .iter()
        .filter(|(_, v)| v.is_none())
        .map(|(p, _)| p.clone())
        .collect();
    // Also verify absences that required no local transaction (remote
    // deletion and simultaneous deletion). A recreated path is a new edit.
    if view
        .plan
        .iter()
        .flat_map(|plan| &plan.steps)
        .map(|step| &step.path)
        .filter(|p| !candidate.files.contains_key(*p))
        .any(|p| check.0.manifest.files.contains_key(p) || check.0.manifest.skipped.contains_key(p))
    {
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
        != remote
    {
        return Err("repair");
    }
    point("checkpoint")?;
    active()?;
    let success = if again {
        cfg.git
            .as_ref()
            .and_then(|b| b.checkpoint.as_ref())
            .map_or(0, |c| c.success)
    } else {
        now()?
    };
    let binding = cfg.git.as_mut().ok_or("stale")?;
    // Pin the directories containing synchronized files, not unrelated folders.
    let mut parents = std::collections::HashMap::new();
    for path in files.keys() {
        for (i, _) in path.match_indices('/') {
            let dir = &path[..i];
            let id = check.0.manifest.dirs.get(dir).ok_or("repair")?;
            parents.insert(dir.to_owned(), id.clone());
        }
    }
    binding.checkpoint = Some(Checkpoint {
        parents,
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
    binding.rejected = None;
    binding.recovery = None;
    binding.published = None;
    binding.conflicts.clear();
    binding.compare_again = again;
    binding.observed = remote.clone();
    if let Some(id) = &remote {
        vault::store(
            &profile
                .dir
                .join(format!("git-seen-{}-{}.json", profile.scope, binding.id)),
            id,
        )
        .map_err(|_| "repair")?;
    }
    profile.write(&cfg).map_err(|_| "repair")?;
    let downloads = candidate
        .local_changes
        .into_iter()
        .filter_map(|(p, v)| v.map(|c| (p, c.sha256)))
        .collect();
    view.outcome = Some(Outcome {
        head: candidate.head,
        pushed,
        removed,
        downloads,
        again,
        success,
    });
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git05_only_complete_negative_status_clears_transport_guard() {
        let branch = "refs/heads/notes";
        for reason in [
            "non-fast-forward",
            "pre-receive hook declined",
            "failed to update ref",
        ] {
            let line = format!("ng {branch} {reason}\n");
            let frame = format!("000eunpack ok\n{:04x}{line}0000", line.len() + 4);
            assert!(rejected(frame.as_bytes(), branch));
            assert!(!rejected(frame.as_bytes(), "refs/heads/other"));
            assert!(!rejected(
                frame.replace("unpack ok", "unpack ng").as_bytes(),
                branch
            ));
            assert!(!rejected(format!("{frame}0000").as_bytes(), branch));
            for length in 0..frame.len() {
                assert!(!rejected(&frame.as_bytes()[..length], branch));
            }
        }
    }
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
        let empty = candidate(&frame, &root, &t, false, MESSAGE).unwrap();
        assert!(empty.head.is_none() && empty.push.is_none());
        t.author.clear();
        assert_eq!(
            candidate(&frame, &root, &t, true, MESSAGE).err(),
            Some("invalid")
        );
        t.author = "Fixture".into();
        t.email.clear();
        assert_eq!(
            candidate(&frame, &root, &t, true, MESSAGE).err(),
            Some("invalid")
        );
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
