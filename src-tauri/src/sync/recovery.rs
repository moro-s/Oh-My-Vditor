//! Per-binding private checkpoints. No recovery path is accepted from the pipe.
//! A lost response is evidence to inspect both endpoints, never to replay a write.
use super::{
    compare::{Action, Plan, Step},
    execute,
    manifest::{Content, Entry, Manifest, Paths},
    mock::Fault,
    receipt::Receipt,
    scope::{self, Root},
    Result,
};
use crate::storage::{self, transaction, Id};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Phase {
    Listing,
    Intent,
    Half,
    Staged,
    Aborted,
    Committed,
    Checkpoint,
    Between,
    Final,
}
impl Fault {
    // Block only when the isolated controller explicitly armed this boundary.
    // The controller may terminate the actual process while a TxF handle is live.
    pub fn signal(self, at: Phase, index: usize) -> Result<()> {
        if !matches!(self, Self::Interactive)
            && !matches!(self,Self::Barrier{at:p,index:i} if p==at && i==index)
        {
            return Ok(());
        }
        println!("SYNC {}", json!({"event":at,"index":index}));
        std::io::stdout().flush().map_err(|_| "pipe")?;
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).map_err(|_| "pipe")?;
        match line.trim() {
            "continue" => Ok(()),
            "cancel" => Err("cancelled"),
            "offline" => Err("offline"),
            "lost" => Err("unknown-result"),
            "auth" => Err("authentication"),
            "denied" => Err("denied"),
            "timeout" => Err("timeout"),
            "readonly" => Err("read-only"),
            _ => Err("controller"),
        }
    }
}
pub(super) fn suggestion(code: &str) -> &'static str {
    match code {
        "offline" | "timeout" => "reconnect",
        "authentication" => "reauthorize",
        "denied" | "read-only" | "private-write" => "check-permissions",
        "quarantined" => "inspect-and-rebind",
        _ => "compare-again",
    }
}

// SHA-256 detects torn/corrupt records. It does not grant authority: roots,
// names, versions, contents and the current grant are checked independently.
pub(super) fn seal<T: Serialize>(value: &T) -> Result<String> {
    let mut data = serde_json::to_value(value).map_err(|_| "record")?;
    let hash = super::manifest::digest(Sha256::new().chain_update(data.to_string()));
    data["checksum"] = json!(hash);
    Ok(data.to_string())
}
pub(super) fn decode<T: serde::de::DeserializeOwned>(s: &str) -> Result<T> {
    let mut v: Value = serde_json::from_str(s).map_err(|_| "record")?;
    let hash = v
        .as_object_mut()
        .and_then(|o| o.remove("checksum"))
        .ok_or("record")?;
    if hash != super::manifest::digest(Sha256::new().chain_update(v.to_string())) {
        return Err("record");
    }
    serde_json::from_value(v).map_err(|_| "record")
}

#[derive(PartialEq, Clone)]
pub(super) struct Snapshot {
    id: Id,
    revision: i64,
    bytes: Vec<u8>,
}
impl Snapshot {
    pub fn read(path: &Path) -> Result<Option<Self>> {
        match path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("private-read"),
            Ok(_) => {}
        }
        let (mut file, id) = storage::binary(path).map_err(|_| "private-read")?;
        let revision = transaction::revision(&file)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|_| "private-read")?;
        Ok(Some(Self {
            id,
            revision,
            bytes,
        }))
    }
    pub fn text(&self) -> Result<&str> {
        std::str::from_utf8(&self.bytes).map_err(|_| "record")
    }
}
fn replace(path: &Path, old: Option<&Snapshot>, bytes: &[u8]) -> Result<()> {
    if let Some(old) = old {
        transaction::commit(
            path,
            &[],
            Some((&old.id, old.revision)),
            false,
            |_, out| {
                let out = out.ok_or("private-write")?;
                out.write_all(bytes)
                    .and_then(|_| out.sync_all())
                    .map_err(|_| "private-write")
            },
            || Ok(()),
        )
        .map_err(|_| "private-write")?;
    } else {
        crate::publish_copy(path, bytes).map_err(|_| "private-write")?;
    }
    Ok(())
}
pub(super) fn save(path: &Path, old: &Option<Snapshot>, text: &str) -> Result<Option<Snapshot>> {
    if &Snapshot::read(path)? != old {
        return Err("record-changed");
    }
    if let Some(snapshot) = old {
        let previous = path.with_extension("previous");
        replace(
            &previous,
            Snapshot::read(&previous)?.as_ref(),
            &snapshot.bytes,
        )?;
    }
    replace(path, old.as_ref(), text.as_bytes())?;
    let saved = Snapshot::read(path)?;
    if saved.as_ref().map(|s| s.bytes.as_slice()) != Some(text.as_bytes()) {
        return Err("private-write");
    }
    Ok(saved)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    id: Uuid,
    op: Uuid,
    path: String,
    from: String,
    target_local: bool,
    source_local: bool,
    source: Option<Entry>,
    before: Option<Entry>,
    expected: Option<Content>,
    staged: Option<Id>,
    backup: Option<Id>,
    phase: Phase,
    tries: u32,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    schema: u8,
    local: Id,
    remote: Id,
    batch: Uuid,
    order: Vec<String>,
    done: Paths,
    attempts: Vec<Attempt>,
    last_success: Option<u64>,
    error: Option<String>,
    complete: bool,
}
impl State {
    fn empty(local: &Root, remote: &Root) -> Self {
        Self {
            schema: 1,
            local: local.id.clone(),
            remote: remote.id.clone(),
            batch: Uuid::new_v4(),
            order: vec![],
            done: Paths::new(),
            attempts: vec![],
            last_success: None,
            error: None,
            complete: true,
        }
    }
    fn validate(&self, profile: &Root, local: &Root, remote: &Root) -> Result<()> {
        if self.schema != 1 || self.local != local.id || self.remote != remote.id {
            return Err("binding");
        }
        for p in &self.order {
            scope::validate(p)?;
        }
        for a in &self.attempts {
            scope::validate(&a.path)?;
            scope::validate(&a.from)?;
            if let Some(id) = &a.backup {
                let (mut file, actual) =
                    storage::binary(&profile.path.join(format!("{}.backup", a.op)))
                        .map_err(|_| "backup")?;
                if id != &actual {
                    return Err("backup");
                }
                execute::verify(&mut file, &a.before.as_ref().ok_or("backup")?.content)?;
            }
        }
        Ok(())
    }
}
pub(super) struct Journal {
    pub private: Root,
    path: PathBuf,
    saved: Option<Snapshot>,
    state: State,
    pub quarantine: Option<&'static str>,
    active: bool,
}
pub(super) type Source<'a> = (&'a Id, &'a str, Option<&'a Entry>);
impl Journal {
    pub fn open(
        private: &Root,
        endpoint: &str,
        local: &Root,
        remote: &Root,
    ) -> Result<(Self, Receipt)> {
        let path = private.path.join(format!("progress-{endpoint}.json"));
        let saved = Snapshot::read(&path)?;
        let read = || -> Result<State> {
            let Some(raw) = &saved else {
                return Ok(State::empty(local, remote));
            };
            let state: State = decode(raw.text()?)?;
            state.validate(private, local, remote)?;
            Ok(state)
        };
        let loaded = read();
        let mut quarantine = loaded.as_ref().err().copied();
        let mut receipt = Receipt::open(&private.path, endpoint, local, remote)?;
        if let Err(e) = receipt.load() {
            quarantine = Some(e);
        }
        if quarantine.is_some() {
            receipt.detach();
        }
        let journal = Self {
            private: private.clone(),
            path,
            saved,
            state: loaded.unwrap_or_else(|_| State::empty(local, remote)),
            quarantine,
            active: false,
        };
        Ok((journal, receipt))
    }
    pub fn check_backups(&mut self, receipt: &mut Receipt, local: &Root, remote: &Root) {
        if self.quarantine.is_none() {
            if let Err(code) = self.state.validate(&self.private, local, remote) {
                self.quarantine = Some(code);
                receipt.detach();
            }
        }
    }
    pub fn current(&self) -> Result<()> {
        if Snapshot::read(&self.path)? != self.saved {
            return Err("record-changed");
        }
        Ok(())
    }
    fn persist(&mut self) -> Result<()> {
        self.saved = save(&self.path, &self.saved, &seal(&self.state)?)?;
        Ok(())
    }
    pub fn rebind(&mut self, receipt: &mut Receipt, local: &Root, remote: &Root) -> Result<()> {
        if self.quarantine.is_none() {
            return Err("not-quarantined");
        }
        self.current()?;
        receipt.current()?;
        for raw in [self.saved.as_ref(), receipt.original.as_ref()]
            .into_iter()
            .flatten()
        {
            crate::publish_copy(
                &self
                    .private
                    .path
                    .join(format!("{}.quarantine", Uuid::new_v4())),
                &raw.bytes,
            )
            .map_err(|_| "private-write")?;
        }
        receipt.reset()?;
        self.state = State::empty(local, remote);
        self.persist()?;
        self.quarantine = None;
        Ok(())
    }
    pub fn begin(&mut self, order: Vec<String>) -> Result<()> {
        if self.quarantine.is_some() {
            return Err("quarantined");
        }
        if order.is_empty() && self.state.complete {
            return Ok(());
        }
        if self.state.complete {
            self.state.batch = Uuid::new_v4();
            self.state.attempts.clear();
            self.state.done.clear();
        }
        self.state.done.retain(|path| !order.contains(path));
        self.state.order = order;
        self.state.error = None;
        self.state.complete = false;
        self.persist()?;
        self.active = true;
        Ok(())
    }
    pub fn index(&self, p: &str) -> usize {
        self.state
            .order
            .iter()
            .position(|s| s == p)
            .map_or(1, |i| i + 1)
    }
    pub fn start(
        &mut self,
        step: &Step,
        source: Source<'_>,
        prior: Option<&Entry>,
        expected: Option<&Content>,
    ) -> Result<Uuid> {
        let target_local = matches!(step.action, Action::Download | Action::DeleteLocal);
        let old = self
            .state
            .attempts
            .iter()
            .rev()
            .find(|a| a.path == step.path && a.target_local == target_local);
        let op = Uuid::new_v4();
        let attempt = Attempt {
            id: old.map_or_else(Uuid::new_v4, |a| a.id),
            op,
            path: step.path.clone(),
            from: source.1.into(),
            target_local,
            source_local: source.0 == &self.state.local,
            source: source.2.cloned(),
            before: prior.cloned(),
            expected: expected.cloned(),
            staged: None,
            backup: None,
            phase: Phase::Intent,
            tries: old.map_or(1, |a| a.tries + 1),
        };
        self.state.attempts.push(attempt);
        self.persist()?;
        Ok(op)
    }
    pub fn stage(&mut self, id: Option<Id>, backup: Option<Id>) -> Result<()> {
        let a = self.state.attempts.last_mut().ok_or("record")?;
        a.staged = id;
        a.backup = backup;
        a.phase = Phase::Staged;
        self.persist()
    }
    // finish() persists this outcome together with the failure reason.
    pub fn aborted(&mut self, op: Uuid) {
        if let Some(a) = self.state.attempts.last_mut().filter(|a| a.op == op) {
            a.phase = Phase::Aborted;
        }
    }
    pub fn committed(&mut self) -> Result<()> {
        self.state.attempts.last_mut().ok_or("record")?.phase = Phase::Committed;
        self.persist()
    }
    pub fn checkpoint(&mut self, path: &str) -> Result<()> {
        self.state.done.insert(path.into());
        // Keep failed attempts as evidence. A later retry has its own
        // receipt and may not retroactively commit the aborted attempt.
        for local in [true, false] {
            if let Some(a) = self
                .state
                .attempts
                .iter_mut()
                .rev()
                .find(|a| a.path == path && a.target_local == local)
            {
                if matches!(a.phase, Phase::Committed | Phase::Staged) {
                    a.phase = Phase::Checkpoint;
                }
            }
        }
        self.persist()
    }
    pub fn last_success(&self) -> Option<u64> {
        self.state.last_success
    }
    pub fn finish(&mut self, error: Option<&str>) -> Result<()> {
        if !self.active {
            return Ok(());
        }
        self.active = false;
        self.state.error = error.map(str::to_owned);
        if error.is_none() {
            self.state.complete = true;
            self.state.last_success = Some(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| "clock")?
                    .as_millis() as u64,
            );
        }
        self.persist()
    }
    pub fn proves(&self, path: &str, local: bool, entry: &Entry) -> bool {
        !self.state.complete
            && self
                .state
                .attempts
                .iter()
                .rev()
                .find(|a| a.path == path && a.target_local == local)
                .is_some_and(|a| {
                    a.phase != Phase::Aborted
                        && a.staged.as_ref() == Some(&entry.id)
                        && a.expected.as_ref() == Some(&entry.content)
                })
    }
    pub fn status(&self, l: &Manifest, r: &Manifest, plan: &mut Plan) -> Value {
        let state = &self.state;
        let mut results = BTreeMap::new();
        let mut done = if state.complete {
            Paths::new()
        } else {
            state.done.clone()
        };
        if !state.complete && self.quarantine.is_none() {
            for a in state.attempts.iter().rev() {
                let key = (&a.path, a.target_local);
                if results.contains_key(&key) {
                    continue;
                }
                let src = if a.source_local { l } else { r };
                let dst = if a.target_local { l } else { r };
                let now = dst.files.get(&a.path);
                let unchanged = src.files.get(&a.from) == a.source.as_ref();
                let matches = now.map(|v| &v.content) == a.expected.as_ref()
                    && now.map(|v| &v.id) == a.staged.as_ref();
                let checkpointed = matches
                    && unchanged
                    && a.phase == Phase::Committed
                    && !plan.steps.iter().any(|s| s.path == a.path);
                if checkpointed {
                    done.insert(a.path.clone());
                }
                let result = if a.phase == Phase::Checkpoint || checkpointed {
                    "verified"
                } else if a.phase == Phase::Aborted {
                    "aborted"
                } else if matches && unchanged && a.phase != Phase::Intent {
                    "read-back"
                } else if now == a.before.as_ref() && unchanged {
                    "retry"
                } else {
                    "compare-again"
                };
                results.insert(key,json!({"path":a.path,"op":a.op,"phase":a.phase,"result":result,"tries":a.tries}));
                if result == "compare-again" && a.phase == Phase::Staged && a.from == a.path {
                    if let Some(step) = plan
                        .steps
                        .iter_mut()
                        .find(|s| s.path == a.path && s.action != Action::Align)
                    {
                        let skipped = match step.action {
                            Action::Upload => step.expected.local.as_ref(),
                            Action::Download => step.expected.remote.as_ref(),
                            _ => None,
                        };
                        if let Some(content) = skipped {
                            plan.transfer_bytes -= content.bytes;
                        }
                        step.action = Action::Conflict;
                        step.reason = "uncertain-result";
                    }
                }
            }
        }
        json!({"batch":state.batch,"last_success":state.last_success,"complete":state.complete&&self.quarantine.is_none()&&plan.steps.is_empty(),
            "done":done,"pending":plan.steps.len(),"error":state.error,"quarantine":self.quarantine,
            "next":state.error.as_deref().map(suggestion),"operations":results.into_values().collect::<Vec<_>>()})
    }
}
