//! Authorize exactly one configured HTTPS endpoint in one pinned workspace.
//! Share the WebDAV profile lock and journal so switching cannot leave two owners.
mod advertisement;
pub mod preview;
use super::{
    credentials, hash, http, locked_profile, with_profile, Books, Config, Profile, Result, Secret,
    Store, Windows, TTL,
};
use crate::library::{
    git::{
        check_ref,
        repository::{self, Repository},
    },
    sync::scope::Root,
};
use serde::{Deserialize, Serialize};
use std::time::Instant;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Target {
    fingerprint: String,
    remote: String,
    url: String,
    reference: String,
    format: String,
    account: String,
    author: String,
    email: String,
}
impl Target {
    fn valid(&self) -> bool {
        self.fingerprint.len() == 64
            && self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
            && matches!(self.format.as_str(), "sha1" | "sha256")
            && self
                .reference
                .strip_prefix("refs/heads/")
                .is_some_and(repository::branch_name)
            && !self.remote.is_empty()
            && self
                .remote
                .chars()
                .all(|c| c.is_alphanumeric() || "_-.".contains(c))
            && repository::url(&self.url).is_ok_and(|u| u == self.url)
            && !self.account.is_empty()
            && self.account.len() <= 100
            && self
                .account
                .chars()
                .all(|c| c.is_alphanumeric() || "@-._+".contains(c))
            && !self.author.trim().is_empty()
            && self.author.len() <= 120
            && !self
                .author
                .chars()
                .any(|c| c.is_control() || "<>".contains(c))
            && self.email.len() <= 200
            && self
                .email
                .split_once('@')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
            && !self
                .email
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || "<>".contains(c))
    }
    fn matches(&self, repo: &Repository) -> bool {
        repo.fingerprint == self.fingerprint
            && repo.remotes.get(&self.remote) == Some(&self.url)
            && repo.format == self.format
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    schema: u8,
    scope: String,
    id: Uuid,
    target: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checkpoint: Option<preview::Checkpoint>,
    // Only a matching, authenticated read of the original branch can clear this guard.
    pending: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovery: Option<preview::Journal>,
    // A root commit can be installed before its first checkpoint. Keep the
    // credential target immutable when an external edit forces a fresh review.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    published: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    conflicts: std::collections::BTreeSet<String>,
    #[serde(default)]
    compare_again: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rejected: Option<preview::Rejected>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    observed: Option<String>,
}
impl Binding {
    pub(super) fn valid(&self, scope: &str) -> bool {
        self.schema == 1
            && self.scope == scope
            && self.target.valid()
            && self
                .published
                .as_ref()
                .is_none_or(|f| f.len() == 64 && f.bytes().all(|v| v.is_ascii_hexdigit()))
            && self
                .checkpoint
                .as_ref()
                .is_none_or(|c| c.valid(&self.target))
            && self
                .observed
                .as_ref()
                .is_none_or(|v| advertisement::oid(v, &self.target.format))
            && self
                .pending
                .as_ref()
                .is_none_or(|v| advertisement::oid(v, &self.target.format))
    }
    // The original target is immutable because it also identifies the credential.
    fn effective(&self) -> Target {
        let mut t = self.target.clone();
        if let Some(c) = &self.checkpoint {
            t.fingerprint = c.fingerprint.clone();
        }
        if let Some(f) = &self.published {
            t.fingerprint = f.clone();
        }
        t
    }
    pub(super) fn slot(&self) -> String {
        format!(
            "git-{}",
            hash(serde_json::to_vec(&(&self.target, self.id)).expect("serializable target"))
        )
    }
    fn verify(&mut self, head: Option<&str>) -> Result<()> {
        if self.pending.is_some() && self.pending.as_deref() != head {
            return Err("pending");
        }
        self.pending = None;
        Ok(())
    }
}
#[derive(Serialize, Default)]
pub struct Status {
    revision: Option<Uuid>,
    remote: Option<String>,
    url: Option<String>,
    reference: Option<String>,
    identity: Option<String>,
    author: Option<String>,
    email: Option<String>,
    pending: bool,
    recovery: Option<preview::Journal>,
    last: Option<u64>,
    compare_again: bool,
    repo: Option<Repository>,
    ticket: Option<Uuid>,
    initial: bool,
    cleanup: bool,
}
fn status(cfg: &Config) -> Status {
    let mut s = Status {
        cleanup: !cfg.retired.is_empty(),
        ..Status::default()
    };
    if let Some(b) = &cfg.git {
        let t = &b.target;
        s.revision = Some(b.id);
        s.identity = Some(format!("{}***", t.account.chars().next().unwrap_or('*')));
        s.remote = Some(t.remote.clone());
        s.url = Some(t.url.clone());
        s.reference = Some(t.reference.clone());
        s.author = Some(t.author.clone());
        s.email = Some(t.email.clone());
        s.pending = b.pending.is_some() || b.recovery.is_some();
        s.recovery = b.recovery.clone();
        s.last = b.checkpoint.as_ref().map(|c| c.success).filter(|n| *n != 0);
        s.compare_again = b.compare_again;
    }
    s
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    fingerprint: String,
    remote: String,
    branch: String,
    account: String,
    author: String,
    email: String,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Status {},
    Inspect {},
    Test {
        request: Uuid,
        draft: Draft,
        revision: Option<Uuid>,
    },
    Recheck {
        request: Uuid,
        revision: Uuid,
    },
    Discard {
        request: Uuid,
    },
    Save {
        ticket: Uuid,
        confirm_initial: bool,
    },
    Disconnect {
        revision: Uuid,
    },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    epoch: String,
    command: Command,
}
struct Candidate {
    observed: Option<String>,
    epoch: String,
    revision: Option<Uuid>,
    target: Target,
    secret: Secret,
    ticket: Uuid,
    at: Instant,
    initial: bool,
}
#[derive(Default)]
pub(super) struct Session {
    request: Option<Uuid>,
    candidate: Option<Candidate>,
    preview: Option<preview::Session>,
}
fn ensure(cfg: &Config, revision: Option<Uuid>, verify: bool) -> Result<()> {
    if cfg.binding.is_some() || cfg.s3.is_some() {
        return Err("backend");
    }
    if cfg.git.as_ref().map(|b| b.id) != revision {
        return Err("stale");
    }
    if !verify
        && cfg
            .git
            .as_ref()
            .is_some_and(|b| b.pending.is_some() || b.recovery.is_some())
    {
        return Err("pending");
    }
    Ok(())
}
fn commit(
    profile: &Profile,
    mut cfg: Config,
    next: Option<Candidate>,
    store: &impl Store,
) -> Result<Status> {
    let new = if let Some(c) = next {
        ensure(&cfg, c.revision, false)?;
        if c.at.elapsed() >= TTL {
            return Err("stale");
        }
        let binding = Binding {
            schema: 1,
            scope: profile.scope.clone(),
            id: Uuid::new_v4(),
            target: c.target,
            observed: c.observed,
            checkpoint: None,
            pending: None,
            recovery: None,
            published: None,
            conflicts: Default::default(),
            compare_again: false,
            rejected: None,
        };
        let slot = binding.slot();
        let key = profile.key(&slot);
        cfg.retired.push(slot);
        profile.write(&cfg)?;
        if !matches!(store.write(&key,&c.secret).and_then(|_|store.read(&key)),Ok(ref s) if *s==c.secret)
        {
            if store.remove(&key).is_ok() {
                cfg.retired.pop();
                profile.write(&cfg)?;
            }
            return Err("credentials");
        }
        cfg.retired.pop();
        Some(binding)
    } else {
        None
    };
    let old = cfg.git.take().map(|b| b.slot());
    if let Some(slot) = &old {
        cfg.retired.push(slot.clone())
    }
    cfg.git = new;
    profile.write(&cfg)?;
    if old.is_some_and(|slot| store.remove(&profile.key(&slot)).is_ok()) {
        cfg.retired.pop();
        profile.write(&cfg)?;
    }
    Ok(status(&cfg))
}
async fn inspect(root: Root) -> Result<Repository> {
    tauri::async_runtime::spawn_blocking(move || repository::inspect(&root))
        .await
        .map_err(|_| "repository")?
}
#[tauri::command]
pub async fn git_settings(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    request: tauri::ipc::Request<'_>,
) -> Result<Status> {
    let tauri::ipc::InvokeBody::Json(value) = request.body() else {
        return Err("denied");
    };
    if window.label() != "main" {
        return Err("denied");
    }
    let Input { epoch, command } = serde_json::from_value(value.clone()).map_err(|_| "denied")?;
    let gate = &books.1;
    let session = || gate.git.lock().map_err(|_| "busy");
    let current = || with_profile(&books, &epoch, |_, cfg| Ok(status(&cfg)));
    let (id, revision, draft) = match command {
        Command::Status {} => return current(),
        Command::Discard { request } => {
            let mut state = session()?;
            if state.request == Some(request) {
                *state = Session::default()
            }
            drop(state);
            return current();
        }
        Command::Inspect {} => {
            let root = locked_profile(&books, &epoch)?.1;
            let repo = inspect(root).await?;
            let mut s = current()?;
            s.repo = Some(repo);
            return Ok(s);
        }
        Command::Test {
            request,
            draft,
            revision,
        } => (request, revision, Some(draft)),
        Command::Recheck { request, revision } => (request, Some(revision), None),
        Command::Save {
            ticket,
            confirm_initial,
        } => {
            let _run = gate.running.try_lock().map_err(|_| "busy")?;
            let candidate = session()?
                .candidate
                .take()
                .filter(|p| p.ticket == ticket && p.epoch == epoch)
                .ok_or("stale")?;
            if candidate.initial && !confirm_initial {
                return Err("initial");
            }
            let (profile, root, _lock) = locked_profile(&books, &epoch)?;
            let _pin = root.pin()?;
            if !candidate.target.matches(&inspect(root).await?) {
                return Err("stale");
            }
            gate.workspace.reset();
            *gate.state.lock().map_err(|_| "busy")? = Default::default();
            *gate.s3.lock().map_err(|_| "busy")? = Default::default();
            return commit(&profile, profile.load()?, Some(candidate), &Windows);
        }
        Command::Disconnect { revision } => {
            let _run = gate.running.try_lock().map_err(|_| "busy")?;
            *session()? = Session::default();
            return with_profile(&books, &epoch, |profile, cfg| {
                ensure(&cfg, Some(revision), false)?;
                commit(profile, cfg, None, &Windows)
            });
        }
    };
    let verify = draft.is_none();
    let root = {
        let _run = gate.running.try_lock().map_err(|_| "busy")?;
        let (profile, root, _lock) = locked_profile(&books, &epoch)?;
        ensure(&profile.load()?, revision, verify)?;
        *session()? = Session {
            request: Some(id),
            candidate: None,
            preview: None,
        };
        root
    };
    let repo = inspect(root.clone()).await?;
    let (target, stored) = with_profile(&books, &epoch, |profile, cfg| {
        ensure(&cfg, revision, verify)?;
        if let Some(d) = draft {
            let url = repo.remotes.get(&d.remote).ok_or("address")?.clone();
            let target = Target {
                fingerprint: d.fingerprint,
                remote: d.remote,
                url,
                reference: format!("refs/heads/{}", d.branch),
                format: repo.format.clone(),
                account: d.account,
                author: d.author,
                email: d.email,
            };
            if !target.valid() {
                return Err("invalid");
            }
            if !target.matches(&repo) {
                return Err("stale");
            }
            Ok((target, None))
        } else {
            let b = cfg.git.ok_or("stale")?;
            if !b.effective().matches(&repo) {
                return Err("stale");
            }
            let secret = Windows.read(&profile.key(&b.slot()))?;
            Ok((b.effective(), Some(secret)))
        }
    })?;
    let owner = window.hwnd().map_err(|_| "credentials")?.0 as isize;
    let reference = target.reference.clone();
    let account = target.account.clone();
    let url = target.url.clone();
    if session()?.request != Some(id) {
        return Err("stale");
    }
    let secret = tauri::async_runtime::spawn_blocking(move || {
        check_ref(&reference)?;
        match stored {
            Some(secret) => Ok(secret),
            None => credentials::prompt_for(owner, &account, &url, "Oh-My-Vditor · Git"),
        }
    })
    .await
    .map_err(|_| "credentials")??;
    if !target.matches(&inspect(root.clone()).await?) || session()?.request != Some(id) {
        return Err("stale");
    }
    with_profile(&books, &epoch, |_, cfg| ensure(&cfg, revision, verify))?;
    let head = advertisement::read(&target, &secret).await?;
    if !target.matches(&inspect(root).await?) {
        return Err("stale");
    }
    let _run = gate.running.try_lock().map_err(|_| "busy")?;
    let (profile, root, _lock) = locked_profile(&books, &epoch)?;
    let _pin = root.pin()?;
    let mut cfg = profile.load()?;
    ensure(&cfg, revision, verify)?;
    let mut state = session()?;
    if state.request != Some(id) {
        return Err("stale");
    }
    let mut result = status(&cfg);
    result.initial = repo.unborn || head.is_none();
    if verify {
        let b = cfg.git.as_mut().ok_or("stale")?;
        if b.recovery.is_some() {
            return Err("pending");
        }
        if b.pending.is_some() {
            b.verify(head.as_deref())?;
            profile.write(&cfg)?;
            result.pending = false;
        }
    } else {
        let ticket = Uuid::new_v4();
        result.ticket = Some(ticket);
        state.candidate = Some(Candidate {
            observed: head,
            epoch,
            revision,
            target,
            secret,
            ticket,
            at: Instant::now(),
            initial: result.initial,
        });
        let shared = gate.git.clone();
        tokio::spawn(async move {
            tokio::time::sleep(TTL).await;
            if let Ok(mut s) = shared.lock() {
                if s.candidate.as_ref().is_some_and(|c| c.ticket == ticket) {
                    *s = Session::default()
                }
            }
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
