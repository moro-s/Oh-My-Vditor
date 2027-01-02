//! Conditional transfers for a qualified WebDAV deployment.
#[path = "conflicts.rs"]
mod conflicts;
#[path = "reconcile.rs"]
mod reconcile;
use super::{
    hash, http,
    listing::{self, Item},
    remote::{self, Preview, Remote},
    Result, TTL,
};
use crate::{
    library::{
        attachments,
        sync::{
            local::{checked, verify},
            manifest::{self, Content, Kind, Manifest, Paths},
            scope::Root,
        },
    },
    names, storage, vault,
};
pub(super) use conflicts::Choices;
use conflicts::{Batch, Review};
use oh_my_vditor::compare::{Action, Baseline, Checkpoint, Step};
pub(super) use reconcile::advice;
use reconcile::Backup;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Seek, Write},
    time::{Duration, Instant},
};
use uuid::Uuid;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Approval {
    pub updates: bool,
    pub selected: Option<Vec<usize>>,
    pub confirm_deletes: Paths,
}

#[derive(Default, Serialize)]
pub(super) struct Outcome {
    pub verified: usize,
    pub remaining: Option<usize>,
    pub downloads: BTreeMap<String, String>,
    pub refresh: bool,
    pub error: Option<&'static str>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
struct Intent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    multipart: Option<super::s3::Upload>,
    id: Uuid,
    path: String,
    to_server: bool,
    prior: Option<Content>,
    expected: Option<Content>,
    version: Option<String>,
    local: Option<manifest::Entry>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
struct State {
    schema: u8,
    binding: String,
    base: Baseline,
    versions: BTreeMap<String, String>,
    pending: Option<Intent>,
    // Exclusive creations only. Keep the serialized v2 checksum unchanged
    // when no group is outstanding.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    awaiting: Vec<Intent>,
    blocked: bool,
    backups: BTreeMap<Uuid, Backup>,
    disputed: Paths,
    batch: Option<Batch>,
    success: Option<u128>,
}

impl State {
    fn unverified(&self) -> bool {
        self.pending.is_some() || !self.awaiting.is_empty()
    }
}

// Switching backends must not orphan an operation awaiting verification.
pub(super) fn can_leave(dir: &std::path::Path) -> Result<()> {
    if !dir.try_exists().map_err(|_| "state")? {
        return Ok(());
    }
    let _pin = storage::directory(dir).map_err(|_| "state")?;
    let path = dir.join("dav-transfer.json");
    if !path.try_exists().map_err(|_| "state")? {
        return if dir
            .join("dav-initialized")
            .try_exists()
            .map_err(|_| "state")?
        {
            Err("state")
        } else {
            Ok(())
        };
    }
    let (file, _) = storage::binary(&path).map_err(|_| "state")?;
    let (state, sum): (State, String) =
        serde_json::from_reader(std::io::BufReader::new(file)).map_err(|_| "state")?;
    if state.schema != 2 || hash(serde_json::to_vec(&state).map_err(|_| "state")?) != sum {
        return Err("state");
    }
    if state.unverified() || state.batch.is_some() {
        return Err("pending");
    }
    Ok(())
}

#[derive(PartialEq)]
struct Frame {
    local: Manifest,
    view: Preview,
    state: State,
}
pub(super) struct Ticket {
    pub(super) siblings: bool,
    id: Uuid,
    issued: Instant,
    frame: Frame,
    review: Option<Review>,
}

pub(super) struct Session {
    pub(super) folders: std::collections::HashMap<String, storage::Id>,
    pub(super) siblings: bool,
    local: Root,
    private: Root,
    remote: Remote,
    binding: String,
    pub(super) ticket: Option<Ticket>,
}

// The observer cannot choose a destination, version or body. Production callers
// must also invalidate a transfer if the workspace/save generation has changed.
pub(super) trait Guard {
    fn check(&mut self, stage: &str, path: &str) -> Result<()>;
}

fn strong(item: &Item) -> Result<&str> {
    item.tag
        .as_deref()
        .filter(|s| listing::strong(s))
        .ok_or("weak")
}
fn links(path: &str, bytes: &[u8]) -> Result<Paths> {
    if manifest::attachment(path) {
        return Ok(Paths::new());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "utf8")?;
    Ok(attachments::links(text)
        .filter_map(|(_, href)| names::target(path, &href).ok())
        .filter(|p| {
            manifest::attachment(p) && (manifest::managed(p) || manifest::sibling_image(path, p))
        })
        .collect())
}

impl Remote {
    async fn file_version(&self, path: &str) -> Result<Item> {
        if let Some(bucket) = &self.s3 {
            return bucket.head(&self.client, path).await;
        }
        let mut rows = self.props(path, false, false).await?;
        let item = rows.remove(path).ok_or("missing")?;
        strong(&item)?;
        Ok(item)
    }

    async fn bytes(&self, path: &str, item: &Item, expected: &Content) -> Result<Vec<u8>> {
        let version = strong(item)?;
        if item.bytes != Some(expected.bytes) {
            return Err("changed");
        }
        let mut response = self.read_file(path, Some(version)).await?;
        remote::status(&response, &[200])?;
        remote::original(&response)?;
        if remote::tag(&response)? != Some(version) {
            return Err("changed");
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(http::transport)? {
            if (body.len() + chunk.len()) as u64 > expected.bytes {
                return Err("mismatch");
            }
            body.extend_from_slice(&chunk);
        }
        if body.len() as u64 != expected.bytes || hash(&body) != expected.sha256 {
            return Err("mismatch");
        }
        Ok(body)
    }

    async fn parents(&self, path: &str, guard: &mut impl Guard) -> Result<()> {
        if self.s3.is_some() {
            return Ok(());
        }
        self.props("", true, false).await?;
        for (i, _) in path.match_indices('/') {
            let dir = &path[..i];
            match self.props(dir, true, false).await {
                Ok(_) => continue,
                Err("missing") => (),
                Err(e) => return Err(e),
            }
            guard.check("parent", dir)?;
            let response = self
                .request("MKCOL", dir, true)?
                .header("If-None-Match", "*")
                .send()
                .await
                .map_err(http::transport)?;
            remote::status(&response, &[201, 405, 412])?;
            // Never infer collection type from the MKCOL response alone.
            self.props(dir, true, false).await?;
        }
        Ok(())
    }

    async fn unchanged(&self, path: &str, version: Option<&Item>) -> Result<()> {
        match version {
            Some(old) if &self.file_version(path).await? == old => Ok(()),
            Some(_) => Err("changed"),
            None => self.missing(path).await,
        }
    }

    async fn written(&self, path: &str, prior: Option<&Item>, expected: &Content) -> Result<Item> {
        let item = match self.file_version(path).await {
            Err("weak") => {
                tokio::time::sleep(Duration::from_secs(2)).await;
                self.file_version(path).await?
            }
            other => other?,
        };
        if prior.is_some_and(|old| old.tag == item.tag) || item.bytes != Some(expected.bytes) {
            return Err("mismatch");
        }
        self.bytes(path, &item, expected).await?;
        Ok(item)
    }
}

impl Session {
    // generation is a private binding id, never a credential.
    pub(super) fn qualified(
        local: Root,
        private: Root,
        remote: Remote,
        generation: Uuid,
    ) -> Result<Self> {
        let binding = hash(
            serde_json::to_vec(&(
                &local.id,
                &local.path,
                remote.root.as_str(),
                &remote.account,
                generation,
            ))
            .map_err(|_| "binding")?,
        );
        let _pin = private.pin()?;
        let instance = Self {
            local,
            private,
            remote,
            binding,
            folders: Default::default(),
            siblings: false,
            ticket: None,
        };
        // Opening must still permit local export when the receipt is corrupt.
        Ok(instance)
    }
    fn save(&self, state: &State) -> Result<()> {
        let sum = hash(serde_json::to_vec(state).map_err(|_| "state")?);
        // Large receipts contain thousands of fields. Flush the serializer
        // before the atomic writer syncs the temporary file and replaces it.
        vault::write_atomic(&self.private.path.join("dav-transfer.json"), |file| {
            let mut output = std::io::BufWriter::new(file);
            serde_json::to_writer(&mut output, &(state, sum)).map_err(|e| e.to_string())?;
            output.flush().map_err(|e| e.to_string())
        })
        .map_err(|_| "state")?;
        File::options()
            .create(true)
            .append(true)
            .open(self.private.path.join("dav-initialized"))
            .map_err(|_| "state")?;
        Ok(())
    }
    fn lock(&self) -> Result<File> {
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.private.path.join("transfer.lock"))
            .map_err(|_| "lock")?;
        file.try_lock().map_err(|_| "busy")?;
        Ok(file)
    }
    fn scan(&self, state: &State) -> Result<Manifest> {
        Manifest::scan_with_images(
            &self.local,
            &Paths::new(),
            &state.base.keys().cloned().collect(),
            self.siblings,
            &self.folders,
        )
    }
    async fn snapshot(&self) -> Result<Frame> {
        let state = self.load()?;
        if state.blocked {
            return Err("unsafe");
        }
        if state.unverified() {
            return Err("pending");
        }
        self.observe(state).await
    }
    async fn observe(&self, state: State) -> Result<Frame> {
        let local = self.scan(&state)?;
        let mut view = self
            .remote
            .compare(
                &local,
                &state.base,
                &mut String::new(),
                Some(&state.versions),
                self.siblings,
            )
            .await?;
        if !view.weak.is_empty() {
            return Err("weak");
        }
        for step in &mut view.plan.steps {
            if state.disputed.contains(&step.path) && step.action != Action::Align {
                step.action = Action::Conflict;
                step.reason = "uncertain_change";
            }
        }
        Ok(Frame { local, view, state })
    }

    // An explicit capability recheck invalidates every unconsumed approval.
    // Losing a condition on a disposable object disqualifies this binding.
    #[cfg(test)]
    pub(super) async fn requalify(&mut self) -> Result<super::probe::Report> {
        self.cancel();
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let mut state = self.load()?;
        if state.blocked || state.unverified() {
            return Err("unsafe");
        }
        let report = self.remote.probe(true).await;
        if report.failure.is_some() {
            state.blocked = true;
            self.save(&state)?;
        }
        Ok(report)
    }
    pub(super) fn cancel(&mut self) {
        self.ticket = None
    }
    pub(super) async fn preview(&mut self) -> Result<serde_json::Value> {
        self.cancel();
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let frame = self.snapshot().await?;
        let id = Uuid::new_v4();
        let plan = &frame.view.plan;
        let resume = frame.state.batch.as_ref();
        let result = serde_json::json!({"token":id,"items":plan.items(),"plan":plan,
            "resume":resume,"last_success":frame.state.success,
            "local":{"skipped":frame.view.local_skipped},"remote":{"skipped":frame.view.skipped},
            "writable":resume.is_some()||!plan.steps.iter().any(|s|s.action==Action::Conflict)});
        self.ticket = Some(Ticket {
            siblings: self.siblings,
            id,
            issued: Instant::now(),
            frame,
            review: None,
        });
        Ok(result)
    }
    pub(super) fn status(&self) -> Result<(Option<u128>, bool)> {
        let _pin = self.private.pin()?;
        let state = self.load()?;
        Ok((state.success, state.unverified()))
    }
    pub(super) async fn readonly(&self) -> Result<serde_json::Value> {
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let state = self.load()?;
        if state.unverified() {
            return Err("pending");
        }
        let local = self.scan(&state)?;
        let view = self
            .remote
            .preview(&local, &state.base, &mut String::new())
            .await?;
        Ok(
            serde_json::json!({"token":"","items":view.plan.items(),"plan":view.plan,
            "local":{"skipped":view.local_skipped},"remote":{"skipped":view.skipped},
            "last_success":state.success,"writable":false}),
        )
    }
    #[cfg(test)]
    pub(super) async fn confirm(
        &mut self,
        id: Uuid,
        approval: Approval,
        guard: &mut impl Guard,
    ) -> Outcome {
        let mut outcome = Outcome::default();
        outcome.error = self.run(id, approval, guard, &mut outcome).await.err();
        outcome
    }

    pub(super) async fn run(
        &mut self,
        id: Uuid,
        approval: Approval,
        guard: &mut impl Guard,
        out: &mut Outcome,
    ) -> Result<()> {
        let ticket = self
            .ticket
            .take()
            .filter(|t| t.id == id && t.issued.elapsed() < TTL)
            .ok_or("stale")?;
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let mut steps = ticket.frame.view.plan.steps.clone();
        if let Some(indices) = approval.selected {
            let chosen: std::collections::BTreeSet<_> = indices.iter().copied().collect();
            if chosen.len() != indices.len()
                || chosen.is_empty()
                || chosen.last().is_some_and(|i| *i >= steps.len())
                || ticket.frame.state.batch.is_some()
            {
                return Err("selection");
            }
            steps = chosen.into_iter().map(|i| steps[i].clone()).collect();
            if steps
                .iter()
                .any(|s| !matches!(s.action, Action::Upload | Action::Download | Action::Align))
            {
                return Err("selection");
            }
        } else if ticket.review.is_some() || ticket.frame.state.batch.is_some() {
            if !approval.updates || !approval.confirm_deletes.is_empty() {
                return Err("updates");
            }
            return self.publish(ticket, guard, out).await;
        }
        let mut deletes = Paths::new();
        for s in &steps {
            match s.action {
                Action::Conflict => return Err("conflict"),
                Action::DeleteLocal | Action::DeleteRemote => {
                    deletes.insert(s.path.clone());
                }
                Action::Upload | Action::Download
                    if s.expected.local.is_some()
                        && s.expected.remote.is_some()
                        && !approval.updates =>
                {
                    return Err("updates")
                }
                _ => (),
            }
        }
        if approval.confirm_deletes != deletes {
            return Err("delete-confirmation");
        }
        // Remove referring notes before dropping their now-unreferenced resources.
        steps.sort_by_key(|s| {
            matches!(s.action, Action::DeleteLocal | Action::DeleteRemote)
                && manifest::attachment(&s.path)
        });
        let mut current = self.snapshot().await?;
        if ticket.frame != current || ticket.issued.elapsed() >= TTL {
            return Err("stale");
        }
        // Reject an omitted attachment before writing any independent sibling.
        if steps.len() != current.view.plan.steps.len() {
            for step in &steps {
                let p = &step.path;
                if manifest::attachment(p) || step.action == Action::Align {
                    continue;
                }
                let data = if step.action == Action::Upload {
                    self.local_bytes(&current, p)?
                } else {
                    self.remote
                        .bytes(p, &current.view.versions[p], &current.view.contents[p])
                        .await?
                };
                for target in links(p, &data)? {
                    if !steps
                        .iter()
                        .any(|x| x.path == target && x.action == step.action)
                        && (!current.view.contents.contains_key(&target)
                            || current.view.contents.get(&target)
                                != current.local.files.get(&target).map(|e| &e.content))
                    {
                        return Err("dependency");
                    }
                }
            }
        }
        if self.remote.s3.is_none()
            && steps.len() >= 16
            && steps
                .iter()
                .all(|s| s.action == Action::Upload && s.expected.remote.is_none())
        {
            self.create_groups(&mut current, &steps, guard, out).await?;
            guard.check("final", "")?;
            return self.finish(out).await;
        }
        for (index, step) in steps.into_iter().enumerate() {
            if index > 0 {
                guard.check("between", &step.path)?;
                // Per-object identity, digest, strong version and dependencies are
                // checked again in apply. Deletions also need a new reverse-link scan.
                if matches!(step.action, Action::DeleteLocal | Action::DeleteRemote) {
                    current = self.snapshot().await?;
                }
            }
            let p = &step.path;
            if !current.view.plan.steps.contains(&step)
                || current.local.files.get(p) != ticket.frame.local.files.get(p)
                || current.view.versions.get(p) != ticket.frame.view.versions.get(p)
            {
                return Err("stale");
            }
            guard.check("verified", p)?;
            self.apply(&mut current, &step, guard, out).await?;
            out.verified += 1;
            guard.check("progress", p)?;
        }
        if out.verified != 0 {
            guard.check("final", "")?;
            self.finish(out).await?;
        }
        Ok(())
    }
}

fn local_commit(
    root: &Root,
    local: &Manifest,
    p: &str,
    body: Option<&[u8]>,
    expected: Option<&Content>,
    guard: &mut impl Guard,
) -> Result<Option<storage::Id>> {
    let (pins, file) = checked(root, local, p)?;
    drop(file);
    let missing = p
        .match_indices('/')
        .skip(pins.len() - 1)
        .map(|(i, _)| root.path.join(&p[..i]))
        .collect::<Vec<_>>();
    let old = local.files.get(p);
    storage::transaction::commit(
        &root.path.join(p),
        &missing,
        old.map(|e| (&e.id, e.revision)),
        body.is_none(),
        |target, output| {
            if let Some(file) = target {
                verify(file, &old.ok_or("stale")?.content)?;
            }
            if let Some(file) = output {
                file.write_all(body.ok_or("source")?)
                    .map_err(reconcile::io_error)?;
                let stage = guard.check("stage", p);
                #[cfg(test)]
                let stage = match stage {
                    Err("truncate-test-output") => file.set_len(0).map_err(|_| "stage"),
                    other => other,
                };
                stage?;
                file.sync_all()
                    .and_then(|_| file.rewind())
                    .map_err(reconcile::io_error)?;
                verify(file, expected.ok_or("source")?)?;
            }
            Ok(())
        },
        || Ok(()),
    )
}

impl Session {
    async fn protect_delete(&self, frame: &Frame, path: &str) -> Result<()> {
        if frame.local.links.contains(path) {
            return Err("dependency");
        }
        if !manifest::attachment(path) {
            return Ok(());
        }
        for (p, content) in &frame.view.contents {
            if content.kind != Kind::Note {
                continue;
            }
            let bytes = self
                .remote
                .bytes(p, &frame.view.versions[p], content)
                .await?;
            if links(p, &bytes)?.contains(path) {
                return Err("dependency");
            }
        }
        Ok(())
    }
    async fn dependencies(&self, frame: &Frame, path: &str, body: &[u8]) -> Result<()> {
        for target in links(path, body)? {
            let expected = frame.local.files.get(&target).ok_or("dependency")?;
            if frame.view.contents.get(&target) != Some(&expected.content) {
                return Err("dependency");
            }
            let _pin = checked(&self.local, &frame.local, &target)?;
            self.remote
                .unchanged(&target, frame.view.versions.get(&target))
                .await?;
        }
        Ok(())
    }

    // Some DAV servers initially publish weak validators. Issue only
    // independent, conditional creations before waiting for strong readback.
    // No note is submitted until its attachments have verified receipts.
    async fn create_groups(
        &self,
        frame: &mut Frame,
        steps: &[Step],
        guard: &mut impl Guard,
        out: &mut Outcome,
    ) -> Result<()> {
        for resources in [true, false] {
            let items = steps
                .iter()
                .filter(|s| manifest::attachment(&s.path) == resources)
                .collect::<Vec<_>>();
            for group in items.chunks(64) {
                let mut tags = Vec::new();
                for step in group {
                    let path = &step.path;
                    if out.verified != 0 || !tags.is_empty() {
                        guard.check("between", path)?;
                    }
                    guard.check("verified", path)?;
                    let (_pins, file) = checked(&self.local, &frame.local, path)?;
                    let mut body = Vec::new();
                    let mut source = file.ok_or("source")?;
                    source.read_to_end(&mut body).map_err(|_| "read")?;
                    let data = step.expected.local.as_ref().ok_or("source")?;
                    if hash(&body) != data.sha256 {
                        return Err("stale");
                    }
                    self.dependencies(frame, path, &body).await?;
                    self.remote.parents(path, guard).await?;
                    self.remote.missing(path).await?;
                    guard.check("submit", path)?;
                    frame.state.awaiting.push(Intent {
                        multipart: None,
                        id: Uuid::new_v4(),
                        path: path.clone(),
                        to_server: true,
                        prior: None,
                        expected: Some(data.clone()),
                        version: None,
                        local: frame.local.files.get(path).cloned(),
                    });
                    self.save(&frame.state)?;
                    let response = self
                        .remote
                        .request("PUT", path, false)?
                        .header("If-None-Match", "*")
                        .body(body)
                        .send()
                        .await
                        .map_err(http::transport)?;
                    remote::status(&response, &[201])?;
                    tags.push(
                        remote::tag(&response)?
                            .filter(|tag| listing::strong(tag))
                            .map(str::to_owned),
                    );
                }
                for (step, tag) in group.iter().zip(tags) {
                    let path = &step.path;
                    guard.check("readback", path)?;
                    let _source = checked(&self.local, &frame.local, path)?;
                    let data = step.expected.local.as_ref().ok_or("source")?;
                    let item = match self.remote.written(path, None, data).await {
                        Err(code @ ("weak" | "unsafe" | "mismatch" | "response")) => {
                            frame.state.blocked = true;
                            self.save(&frame.state)?;
                            return Err(code);
                        }
                        result => result?,
                    };
                    let version = strong(&item)?;
                    if tag.is_some_and(|t| t != version) {
                        return Err("changed");
                    }
                    frame
                        .state
                        .versions
                        .insert(path.clone(), version.to_owned());
                    frame.view.versions.insert(path.clone(), item);
                    frame.view.contents.insert(path.clone(), data.clone());
                    frame
                        .state
                        .base
                        .insert(path.clone(), Checkpoint::Present(data.clone()));
                    frame.state.disputed.remove(path);
                    frame.state.awaiting.remove(0);
                    self.save(&frame.state)?;
                    out.verified += 1;
                    guard.check("progress", path)?;
                }
            }
        }
        Ok(())
    }

    async fn apply(
        &self,
        frame: &mut Frame,
        step: &Step,
        guard: &mut impl Guard,
        out: &mut Outcome,
    ) -> Result<()> {
        use Action::*;
        let path = &step.path;
        let peer = &self.remote;
        let version = frame.view.versions.get(path);
        let to_server = matches!(step.action, Upload | DeleteRemote);
        let deletion = matches!(step.action, DeleteLocal | DeleteRemote);
        let (prior, expected) = if to_server {
            (&step.expected.remote, &step.expected.local)
        } else {
            (&step.expected.local, &step.expected.remote)
        };
        let (pins, mut file) = checked(&self.local, &frame.local, path)?;
        let mut local = Vec::new();
        if let Some(f) = &mut file {
            f.read_to_end(&mut local).map_err(|_| "read")?;
        }
        if deletion {
            self.protect_delete(frame, path).await?;
        }
        let remote = if let Some(item) = version {
            Some(
                peer.bytes(path, item, step.expected.remote.as_ref().ok_or("stale")?)
                    .await?,
            )
        } else {
            None
        };
        if let Some(data) = expected {
            let bytes = if to_server {
                &local
            } else {
                remote.as_ref().ok_or("source")?
            };
            if hash(bytes) != data.sha256 {
                return Err("stale");
            }
            if step.action != Align {
                self.dependencies(frame, path, bytes).await?;
            }
        }
        let id = Uuid::new_v4();
        if step.action != Align {
            if let Some(old) = prior {
                guard.check("backup", path)?;
                self.retain(
                    &mut frame.state,
                    id,
                    path,
                    old,
                    if to_server {
                        remote.as_ref().ok_or("backup")?
                    } else {
                        &local
                    },
                )?;
            }
            frame.state.pending = Some(Intent {
                multipart: None,
                id,
                path: path.clone(),
                to_server,
                prior: prior.clone(),
                expected: expected.clone(),
                version: version.and_then(|item| item.tag.clone()),
                local: frame.local.files.get(path).cloned(),
            });
            self.save(&frame.state)?;
        }
        let mut ambiguous = false;
        let result = async {
            if to_server && !deletion && version.is_none() {
                peer.parents(path, guard).await?;
            }
            peer.unchanged(path, version).await?;
            // Keep the source and ancestor handles pinned until the remote result is known.
            if !to_server {
                drop(file);
            }
            guard.check("submit", path)?;
            if step.action == Align {
                return Ok(version.cloned());
            }
            if !to_server {
                let next = local_commit(
                    &self.local,
                    &frame.local,
                    path,
                    remote.as_deref(),
                    expected.as_ref(),
                    guard,
                )?;
                ambiguous = true;
                out.refresh = true;
                guard.check("readback", path)?;
                let actual = if deletion {
                    let after = self.scan(&frame.state)?;
                    if after.files.contains_key(path) {
                        return Err("mismatch");
                    }
                    None
                } else {
                    Some(frame.local.readback(&self.local, path)?)
                };
                if actual.map(|e| &e.content) != expected.as_ref()
                    || actual.map(|e| &e.id) != next.as_ref()
                {
                    return Err("mismatch");
                }
                peer.unchanged(path, version).await?;
                if let Some(data) = expected {
                    out.downloads.insert(path.clone(), data.sha256.clone());
                }
                return Ok(version.cloned());
            }
            let response_tag = if let Some(bucket) = &peer.s3 {
                let prior = match (version, remote.as_deref()) {
                    (Some(item), Some(content)) => Some((strong(item)?, content)),
                    (None, None) => None,
                    _ => return Err("stale"),
                };
                ambiguous = true;
                let result = bucket
                    .change(
                        &peer.client,
                        path,
                        prior,
                        (!deletion).then_some(local),
                        |task| {
                            frame.state.pending.as_mut().ok_or("state")?.multipart =
                                Some(task.clone());
                            self.save(&frame.state)?;
                            guard.check("part", path)
                        },
                    )
                    .await;
                if matches!(
                    result,
                    Err("changed" | "denied" | "auth" | "later" | "parent")
                ) && frame
                    .state
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.multipart.is_none())
                {
                    ambiguous = false
                }
                result?
            } else {
                let mut req = peer.request(if deletion { "DELETE" } else { "PUT" }, path, false)?;
                req = match version {
                    Some(item) => req.header("If-Match", strong(item)?),
                    None if !deletion => req.header("If-None-Match", "*"),
                    None => return Err("missing"),
                };
                if !deletion {
                    req = req.body(local);
                }
                ambiguous = true;
                let response = req.send().await.map_err(http::transport)?;
                if matches!(
                    response.status().as_u16(),
                    401 | 403 | 409 | 412 | 423 | 429
                ) {
                    ambiguous = false;
                }
                let success: &[u16] = if deletion || version.is_some() {
                    &[200, 204]
                } else {
                    &[201]
                };
                remote::status(&response, success)?;
                remote::tag(&response)?.map(str::to_owned)
            };
            guard.check("readback", path)?;
            if deletion {
                peer.missing(path).await?;
                Ok(None)
            } else {
                let updated = peer
                    .written(path, version, expected.as_ref().ok_or("source")?)
                    .await?;
                if let Some(tag) = response_tag.as_deref().filter(|tag| listing::strong(tag)) {
                    if tag != strong(&updated)? {
                        return Err("changed");
                    }
                }
                Ok(Some(updated))
            }
        }
        .await;
        drop(pins);
        match result {
            Err(code) => {
                if !ambiguous {
                    frame.state.pending = None;
                }
                if ambiguous && matches!(code, "mismatch" | "unsafe" | "weak" | "response") {
                    frame.state.blocked = true;
                }
                self.save(&frame.state)?;
                Err(code)
            }
            Ok(new) => {
                frame.state.pending = None;
                frame.state.disputed.remove(path);
                if let Some(item) = new {
                    frame.view.versions.insert(path.clone(), item.clone());
                    if let Some(content) = expected {
                        frame.view.contents.insert(path.clone(), content.clone());
                    }
                    frame
                        .state
                        .versions
                        .insert(path.clone(), strong(&item)?.to_owned());
                } else {
                    frame.state.versions.remove(path);
                }
                frame.state.base.insert(
                    path.clone(),
                    expected
                        .clone()
                        .map_or(Checkpoint::Absent, Checkpoint::Present),
                );
                self.save(&frame.state)
            }
        }
    }
}

// Drop the in-flight future on cancellation. The pre-request intent is already
// durable; no later request can be issued by a detached background task.
pub(super) async fn cancellable<T>(
    operation: impl std::future::Future<Output = Result<T>>,
    cancel: tokio::sync::oneshot::Receiver<()>,
) -> Result<T> {
    use std::{
        future::{poll_fn, Future},
        task::Poll,
    };
    let mut operation = std::pin::pin!(operation);
    let mut cancel = std::pin::pin!(cancel);
    poll_fn(|cx| {
        if cancel.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err("cancelled"));
        }
        operation.as_mut().poll(cx)
    })
    .await
}
