//! Verification is always read-only. Only an explicit, separately gated confirmation writes.
mod review;
mod transfer;
use super::Profile;
pub(super) use transfer::Rejected;
pub(super) use transfer::{Checkpoint, Journal};
mod isolated;
mod tree;
use super::{
    advertisement, hash, http, locked_profile, repository, Binding, Books, Result, Root, Secret,
    Store, Target, Windows, TTL,
};
use crate::{
    library::sync::{
        manifest::{Manifest, Paths},
        scope::Names,
    },
    storage,
};
use isolated::Private;
use oh_my_vditor::compare::{self, Baseline, Inventory, Plan};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::Read, time::Instant};
use tree::Tree;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    epoch: String,
    revision: Uuid,
    request: Uuid,
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Compare {
        #[serde(default)]
        approved: Paths,
        #[serde(default)]
        confirm_clean: bool,
    },
    Review {
        ticket: Uuid,
        choices: review::Choices,
    },
    Verify {
        ticket: Uuid,
    },
    Apply {
        ticket: Uuid,
        create: bool,
        message: Option<String>,
    },
    Recover {
        batch: Uuid,
        #[serde(default)]
        recompare: bool,
    },
    Cancel {},
}
#[derive(Serialize)]
pub struct Preview {
    local: Option<String>,
    remote: Option<String>,
    tree: Option<String>,
    staged: Vec<String>,
    unpushed: Vec<String>,
    blocked: Option<&'static str>,
    local_skipped: BTreeMap<String, &'static str>,
    remote_skipped: BTreeMap<String, &'static str>,
    unreferenced: Paths,
    plan: Option<Plan>,
    ticket: Option<Uuid>,
    verified: bool,
    writable: bool,
    review: review::Review,
    fork: Option<Rejected>,
    outcome: Option<transfer::Outcome>,
}
struct Ticket {
    token: Uuid,
    at: Instant,
    digest: String,
    choices: review::Choices,
    approved: Paths,
}
pub(super) struct Session {
    request: Uuid,
    revision: Uuid,
    epoch: String,
    ticket: Option<Ticket>,
}
impl Session {
    fn matches(&self, input: &Input) -> bool {
        self.request == input.request
            && self.revision == input.revision
            && self.epoch == input.epoch
    }
    fn consume(&mut self, input: &Input, token: Uuid) -> Result<Ticket> {
        if !self.matches(input) {
            return Err("stale");
        }
        let ticket = self.ticket.take().ok_or("stale")?;
        if ticket.token != token || ticket.at.elapsed() >= TTL {
            return Err("stale");
        }
        Ok(ticket)
    }
}
async fn fetch(target: &Target, secret: &Secret, id: &str) -> Result<Vec<u8>> {
    // No haves, thin packs or sideband. Require one complete self-contained pack.
    let want = format!("want {id}\n");
    let payload = format!("{:04x}{want}00000009done\n", want.len() + 4);
    let mut response = http::git_pack()?
        .post(format!("{}/git-upload-pack", target.url))
        .header("Content-Type", "application/x-git-upload-pack-request")
        .header("Accept", "application/x-git-upload-pack-result")
        .basic_auth(&target.account, Some(secret.as_str()))
        .body(payload)
        .send()
        .await
        .map_err(http::transport)?;
    match response.status().as_u16() {
        200 => (),
        300..=399 => return Err("redirect"),
        401 => return Err("auth"),
        403 => return Err("denied"),
        _ => return Err("objects"),
    }
    if response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        != Some("application/x-git-upload-pack-result")
    {
        return Err("response");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(http::transport)? {
        if bytes.len() + chunk.len() > 512 * 1024 * 1024 {
            return Err("limit");
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"0008NAK\nPACK") {
        return Err("objects");
    }
    Ok(bytes.split_off(8))
}

#[derive(Clone)]
struct Local {
    tip: Option<String>,
    index: Vec<u8>,
    manifest: Manifest,
    ignored: Paths,
}
fn local(root: &Root, target: &Target, approved: &Paths, tracked: &Paths) -> Result<Local> {
    scan_local(root, target, approved, tracked, &Default::default())
}
fn scan_local(
    root: &Root,
    target: &Target,
    approved: &Paths,
    tracked: &Paths,
    parents: &std::collections::HashMap<String, storage::Id>,
) -> Result<Local> {
    let _pin = root.pin()?;
    let repo = repository::inspect(root)?;
    if !target.matches(&repo) {
        return Err("stale");
    }
    let git = root.path.join(".git");
    let _pin = storage::directory(&git).map_err(|_| "repository")?;
    for (name, reason) in [
        ("index.lock", "locked"),
        ("HEAD.lock", "locked"),
        ("packed-refs.lock", "locked"),
        ("rebase-apply", "rebase"),
        ("rebase-merge", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry"),
        ("REVERT_HEAD", "cherry"),
        ("sequencer", "cherry"),
        ("MERGE_HEAD", "merge"),
        ("BISECT_LOG", "bisect"),
    ] {
        match fs::symlink_metadata(git.join(name)) {
            Ok(_) => return Err(reason),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("repository"),
        }
    }
    let index = git.join("index");
    let index = if index.try_exists().map_err(|_| "index")? {
        let raw = isolated::read(&index, 64 * 1024 * 1024)?;
        if !raw.starts_with(b"DIRC") {
            return Err("index");
        }
        raw
    } else if repo.unborn {
        vec![]
    } else {
        return Err("index");
    };
    let manifest = Manifest::scan_checked(
        root,
        approved,
        tracked,
        false,
        parents,
        Some(tree::check_pointer),
    )?;
    let db = Private::new(&target.format)?;
    let paths = manifest.files.keys().cloned().collect::<Vec<_>>();
    let ignored = db
        .ignores(root, &paths, manifest.dirs.keys().cloned())?
        .into_iter()
        .collect();
    Ok(Local {
        tip: repo.tip,
        index,
        manifest,
        ignored,
    })
}
impl Local {
    fn stamp(&self) -> Result<String> {
        Ok(hash(
            serde_json::to_vec(&(&self.tip, hash(&self.index), &self.manifest, &self.ignored))
                .map_err(|_| "local")?,
        ))
    }
}
fn local_tree(
    root: &Root,
    local: &Local,
    format: &str,
    names: &mut Names,
) -> Result<(Tree, Vec<String>)> {
    let db = Private::new(format)?;
    let _pin = root.pin()?;
    let _git = storage::directory(&root.path.join(".git")).map_err(|_| "repository")?;
    let _objects = storage::directory(&root.path.join(".git/objects")).map_err(|_| "objects")?;
    if let Some(id) = &local.tip {
        db.objects(root)?;
        // Validate historical objects as well as the tip, without user refs or index.
        db.run(
            &[
                "fsck",
                "--strict",
                "--no-reflogs",
                "--no-dangling",
                "--no-progress",
                id,
            ],
            &[],
        )?;
    }
    let tree = Tree::load(&db, local.tip.as_deref(), format, names, false)?;
    if !local.index.is_empty() {
        db.index(&local.index)?
    }
    let staged = tree::staged(&db, &tree)?;
    Ok((tree, staged))
}
fn inventory<'a>(files: &'a tree::Files) -> Result<Inventory<'a>> {
    Inventory::complete(files.iter().map(|(p, c)| Ok((p.as_str(), c))))
}
fn compare_trees(
    mut input: Local,
    ours: Tree,
    mut theirs: Tree,
    head: Option<String>,
    staged: Vec<String>,
    prior: Option<&str>,
    base: &Baseline,
) -> Result<Preview> {
    let remote_ids = theirs
        .ancestors
        .iter()
        .collect::<std::collections::BTreeSet<_>>();
    let unpushed = ours
        .ancestors
        .iter()
        .filter(|id| !remote_ids.contains(id))
        .cloned()
        .collect::<Vec<_>>();
    let mut blocked = if !staged.is_empty() {
        Some("staged")
    } else if !ours.ancestors.is_empty()
        && !theirs.ancestors.is_empty()
        && unpushed.len() == ours.ancestors.len()
    {
        Some("unrelated")
    } else if !unpushed.is_empty() {
        Some("unpushed")
    } else if prior.is_some_and(|p| !theirs.ancestors.iter().any(|v| v == p)) {
        Some("rewritten")
    } else {
        None
    };
    let data = &mut input.manifest;
    for p in input.ignored {
        if !ours.entries.contains_key(&p) {
            data.files.remove(&p);
            data.skipped.insert(p.clone(), "ignored");
        }
    }
    // An excluded path on either side is never treated as an absent file.
    for (p, why) in &data.skipped {
        if theirs.files.remove(p).is_some() {
            theirs.skipped.insert(p.clone(), why);
        }
    }
    for (p, why) in &theirs.skipped {
        if data.files.remove(p).is_some() {
            data.skipped.insert(p.clone(), why);
        }
    }
    for p in base.keys() {
        if data.skipped.contains_key(p) || theirs.skipped.contains_key(p) {
            blocked = Some("excluded-tracked")
        }
    }
    data.unreferenced.retain(|p| data.files.contains_key(p));
    theirs.unreferenced.retain(|p| theirs.files.contains_key(p));
    let plan = if blocked.is_none() {
        Some(compare::plan(
            base,
            data.inventory(),
            inventory(&theirs.files),
        )?)
    } else {
        None
    };
    Ok(Preview {
        local: input.tip,
        remote: head,
        tree: theirs.id,
        staged,
        unpushed,
        blocked,
        local_skipped: input.manifest.skipped,
        remote_skipped: theirs.skipped,
        unreferenced: input
            .manifest
            .unreferenced
            .union(&theirs.unreferenced)
            .cloned()
            .collect(),
        plan,
        ticket: None,
        verified: false,
        writable: false,
        review: Default::default(),
        fork: None,
        outcome: None,
    })
}
struct Frame {
    db: Private,
    snapshot: Local,
    ours: Tree,
    theirs: Tree,
    view: Preview,
}
fn build(
    root: &Root,
    b: &Binding,
    input: Local,
    head: Option<String>,
    pack: Option<Vec<u8>>,
    prior: Option<String>,
) -> Result<Frame> {
    let format = &b.target.format;
    let mut names = Names::default();
    for path in input.manifest.dirs.keys().filter(|p| !p.is_empty()) {
        names.register(path, true)?
    }
    for path in input
        .manifest
        .files
        .keys()
        .chain(input.manifest.skipped.keys())
    {
        if !path.split('/').any(crate::library::sync::scope::excluded) {
            names.register(path, false)?
        }
    }
    // The two object stores are independent. Never unpack an untrusted pack
    // into the local verification database, even when their tips match.
    let empty = Baseline::new();
    let base = b.checkpoint.as_ref().map(|c| &c.files).unwrap_or(&empty);
    let (ours, staged, db, theirs, remote_names) = std::thread::scope(|scope| {
        let local = std::thread::Builder::new()
            .spawn_scoped(scope, || local_tree(root, &input, format, &mut names))
            .map_err(|_| "runtime")?;
        let db = Private::new(format)?;
        if let Some(bytes) = pack {
            db.unpack(&bytes)?
        }
        let mut remote_names = Names::default();
        let theirs = Tree::tracked(
            &db,
            head.as_deref(),
            format,
            &mut remote_names,
            true,
            &base.keys().cloned().collect(),
        )?;
        let (ours, staged) = local.join().map_err(|_| "runtime")??;
        Ok::<_, &'static str>((ours, staged, db, theirs, remote_names))
    })?;
    names.check_against(&remote_names)?;
    let mut view = compare_trees(
        input.clone(),
        ours.clone(),
        theirs.clone(),
        head,
        staged,
        prior.as_deref(),
        base,
    )?;
    if let Some(plan) = view.plan.as_mut() {
        for path in &b.conflicts {
            if view.local_skipped.contains_key(path) || view.remote_skipped.contains_key(path) {
                return Err("scope");
            }
            let local = input.manifest.files.get(path).map(|v| v.content.clone());
            let remote = theirs.files.get(path).cloned();
            if local != remote {
                plan.steps.retain(|step| &step.path != path);
                plan.steps.push(compare::Step {
                    path: path.clone(),
                    action: compare::Action::Conflict,
                    reason: "external_edit",
                    expected: compare::Expected {
                        base: base.get(path).cloned(),
                        local,
                        remote,
                    },
                });
            }
        }
    }
    Ok(Frame {
        db,
        snapshot: input,
        ours,
        theirs,
        view,
    })
}
async fn work<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "local")?
}

#[tauri::command]
pub async fn git_preview(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<Preview>> {
    let tauri::ipc::InvokeBody::Json(value) = request.body() else {
        return Err("denied");
    };
    if window.label() != "main" {
        return Err("denied");
    }
    let input: Input = serde_json::from_value(value.clone()).map_err(|_| "denied")?;
    let gate = &books.1;
    let session = || gate.git.lock().map_err(|_| "busy");
    if matches!(input.command, Command::Cancel {}) {
        let mut s = session()?;
        if s.preview.as_ref().is_some_and(|p| p.matches(&input)) {
            s.preview = None
        }
        return Ok(None);
    }
    let _run = gate.running.try_lock().map_err(|_| "busy")?;
    let (profile, root, _lock) = locked_profile(&books, &input.epoch)?;
    let binding = profile
        .load()?
        .git
        .filter(|b| b.id == input.revision)
        .ok_or("stale")?;
    let writable = transfer::qualified(&root, &binding.target);
    if let Command::Recover { batch, recompare } = input.command {
        if !writable {
            return Err("readonly");
        }
        session()?.preview = Some(Session {
            request: input.request,
            epoch: input.epoch.clone(),
            revision: input.revision,
            ticket: None,
        });
        let active = || {
            if session()?
                .preview
                .as_ref()
                .is_some_and(|s| s.matches(&input))
            {
                Ok(())
            } else {
                Err("cancelled")
            }
        };
        return transfer::recover(profile, root, binding, batch, recompare, active)
            .await
            .map(Some);
    }
    if binding.pending.is_some() || binding.recovery.is_some() {
        return Err("pending");
    }
    let applying = match input.command {
        Command::Apply { create, .. } => Some(create),
        _ => None,
    };
    if applying.is_some() && !writable {
        return Err("readonly");
    }
    let (expected, approved, choices) = {
        let mut s = session()?;
        match input.command {
            Command::Compare { ref approved, .. } => {
                for path in approved {
                    crate::library::sync::scope::validate(path)?;
                }
                s.preview = Some(Session {
                    request: input.request,
                    epoch: input.epoch.clone(),
                    revision: input.revision,
                    ticket: None,
                });
                (None, approved.clone(), review::Choices::default())
            }
            Command::Review { ticket, .. }
            | Command::Verify { ticket }
            | Command::Apply { ticket, .. } => {
                let old = s.preview.as_mut().ok_or("stale")?.consume(&input, ticket)?;
                (Some(old.digest), old.approved, old.choices)
            }
            Command::Cancel {} | Command::Recover { .. } => unreachable!(),
        }
    };
    let active = || {
        if session()?
            .preview
            .as_ref()
            .is_some_and(|s| s.matches(&input))
        {
            Ok(())
        } else {
            Err("cancelled")
        }
    };
    let path = profile
        .dir
        .join(format!("git-seen-{}-{}.json", profile.scope, binding.id));
    let prior = if path.try_exists().map_err(|_| "local")? {
        let id: String = crate::vault::load(&path).map_err(|_| "local")?;
        if !advertisement::oid(&id, &binding.target.format) {
            return Err("local");
        }
        Some(id)
    } else {
        binding.observed.clone()
    };
    // A UI approval can admit a linked image once. Only a verified
    // checkpoint can keep it in scope after the last link disappears.
    let tracked: Paths = binding
        .checkpoint
        .iter()
        .flat_map(|c| c.files.keys().cloned())
        .collect();
    let known = tracked.clone();
    let target = binding.effective();
    let (r, t) = (root.clone(), target.clone());
    let selected = approved.clone();
    let parents = binding
        .checkpoint
        .as_ref()
        .map(|c| c.parents.clone())
        .unwrap_or_default();
    let snapshot = work(move || scan_local(&r, &t, &selected, &known, &parents)).await?;
    let stamp = snapshot.stamp()?;
    active()?;
    let secret = Windows.read(&profile.key(&binding.slot()))?;
    let target = &target;
    let head = advertisement::read(target, &secret).await?;
    if prior.is_some() && head.is_none() {
        return Err("vanished");
    }
    active()?;
    let pack = match &head {
        Some(id) => Some(fetch(target, &secret, id).await?),
        None => None,
    };
    active()?;
    if writable && applying.is_some() {
        transfer::point("fetched")?;
    }
    let (r, b, h) = (root.clone(), binding.clone(), head.clone());

    let selected_choices = match &input.command {
        Command::Review { choices, .. } => Some(choices.clone()),
        _ => None,
    };
    let dir = profile.dir.clone();
    let verify_stamp = stamp.clone();
    let (mut frame, digest, choices) = work(move || {
        let mut f = build(&r, &b, snapshot, h, pack, prior)?;
        if f.view.plan.is_some() {
            if let Some(line) = b.rejected {
                transfer::check_line(&mut f, line, &dir, &b.target)?;
            }
        }
        let calculate = |f: &mut Frame, c: &review::Choices| -> Result<String> {
            if f.view.plan.is_some() {
                f.view.review = review::resolve(f, &r, c.clone())?;
                f.view.writable = writable && f.view.review.pending.is_empty();
            }
            Ok(hash(
                serde_json::to_vec(&(&verify_stamp, &f.view, c)).map_err(|_| "local")?,
            ))
        };
        let digest = calculate(&mut f, &choices)?;
        if expected
            .as_ref()
            .is_some_and(|v| v != &digest || f.view.blocked.is_some())
        {
            return Err("stale");
        }
        if let Some(next) = selected_choices {
            let updated = calculate(&mut f, &next)?;
            Ok((f, updated, next))
        } else {
            Ok((f, digest, choices))
        }
    })
    .await?;
    active()?;
    if advertisement::read(target, &secret).await? != head {
        return Err("changed");
    }
    let t = target.clone();
    let r = root.clone();
    let selected = approved.clone();
    if work(move || local(&r, &t, &selected, &tracked))
        .await?
        .stamp()?
        != stamp
    {
        return Err("changed");
    }
    // A dedicated user action may acknowledge a verified, unchanged checkpoint.
    // With any difference it must return a normal preview and require a ticket.
    let clean_only = matches!(
        input.command,
        Command::Compare {
            confirm_clean: true,
            ..
        }
    ) && frame.view.writable
        && transfer::unchanged(&frame, &binding);
    let view = &mut frame.view;
    if let Some(create) = applying.or(clean_only.then_some(false)) {
        active()?;
        if !view.writable {
            return Err("stale");
        }
        let message = match &input.command {
            Command::Apply { message, .. } => message.clone(),
            _ => None,
        };
        return transfer::apply(
            frame,
            profile,
            root,
            binding,
            secret,
            transfer::Execution {
                create,
                clean_only,
                approved,
                message,
            },
            active,
        )
        .await
        .map(Some);
    }
    let mut state = session()?;
    let s = state
        .preview
        .as_mut()
        .filter(|s| s.matches(&input))
        .ok_or("cancelled")?;
    if matches!(input.command, Command::Verify { .. }) {
        view.verified = true;
    } else if view.blocked.is_none() {
        if let Some(id) = head {
            crate::vault::store(&path, &id).map_err(|_| "local")?
        }
        let token = Uuid::new_v4();
        view.ticket = Some(token);
        s.ticket = Some(Ticket {
            token,
            at: Instant::now(),
            digest,
            choices,
            approved,
        });
    }
    Ok(Some(frame.view))
}
#[cfg(test)]
mod tests;
