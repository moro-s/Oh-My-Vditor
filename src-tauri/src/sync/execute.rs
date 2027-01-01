//! Conditional execution against the isolated NTFS backend.
use super::{
    compare::{Action, Plan, Step},
    manifest::{Content, Entry, Manifest, Paths},
    mock::{Fault, Remote},
    receipt::Receipt,
    recovery::{Journal, Phase, Source},
    scope::{self, Root},
    Result,
};
use crate::storage::{self, transaction};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Seek, Write},
    path::Path,
};

fn pin_chain(
    root: &Root,
    parents: &BTreeMap<String, storage::Id>,
    path: &str,
    allow_missing: bool,
) -> Result<Vec<storage::Parent>> {
    let mut pins = vec![root.pin()?];
    let mut prefix = String::new();
    for part in path.split('/').take(path.matches('/').count()) {
        if !prefix.is_empty() {
            prefix.push('/')
        }
        prefix.push_str(part);
        let dir = root.path.join(&prefix);
        if !parents.contains_key(&prefix) {
            if !allow_missing {
                return Err("parent");
            }
            absent(&dir)?;
            break;
        }
        let parent = storage::directory(&dir).map_err(|_| "directory")?;
        if parents.get(&prefix).is_some_and(|id| *id != parent.id) {
            return Err("parent");
        }
        pins.push(parent);
    }
    Ok(pins)
}
pub(in crate::library) fn verify(file: &mut fs::File, expected: &Content) -> Result<()> {
    let mut h = Sha256::new();
    let bytes = super::manifest::stream(file, &mut h, false)?;
    if bytes != expected.bytes || super::manifest::digest(h) != expected.sha256 {
        return Err("digest");
    }
    Ok(())
}

pub(super) struct Executor<'a> {
    pub receipt: &'a mut Receipt,
    pub local: &'a Root,
    pub journal: &'a mut Journal,
    pub endpoint: &'a mut Remote,
    pub confirmed: &'a Paths,
    pub updates: bool,
    pub fault: Fault,
}
impl Executor<'_> {
    pub fn execute(
        &mut self,
        plan: &Plan,
        local: &mut Manifest,
        remote: &mut Manifest,
    ) -> Result<()> {
        use Action::*;
        let mut deletes = Paths::new();
        for step in &plan.steps {
            match step.action {
                Conflict => return Err("conflict"),
                DeleteLocal | DeleteRemote => {
                    if local.links.contains(&step.path) || remote.links.contains(&step.path) {
                        return Err("referenced");
                    }
                    deletes.insert(step.path.clone());
                }
                Upload if remote.files.contains_key(&step.path) && !self.updates => {
                    return Err("confirm-update")
                }
                Download if local.files.contains_key(&step.path) && !self.updates => {
                    return Err("confirm-update")
                }
                _ => {}
            }
        }
        if &deletes != self.confirmed {
            return Err("confirm-deletion");
        }
        // A completely empty remote needs separate review even on readback.
        // Stop before moving any bytes if the batch would trigger that guard.
        if !deletes.is_empty()
            && remote.files.keys().all(|p| deletes.contains(p))
            && !plan.steps.iter().any(|step| step.action == Upload)
        {
            return Err("review-empty");
        }
        if matches!(self.fault, Fault::Unsupported) {
            return Err("unsupported");
        }
        self.journal
            .begin(plan.steps.iter().map(|s| s.path.clone()).collect())?;
        for (index, step) in plan.steps.iter().enumerate() {
            self.receipt.current()?;
            let path = &step.path;
            let fault = if matches!(self.fault, Fault::Second) && index == 1 {
                Fault::BeforeCommit
            } else {
                self.fault
            };
            match step.action {
                Upload | DeleteRemote => {
                    if step.action == Upload {
                        self.endpoint.counts.attempts += 1;
                    }
                    let replacing = remote.files.contains_key(path);
                    transfer(
                        (self.local, local),
                        (&self.endpoint.root, remote),
                        self.journal,
                        step,
                        fault,
                    )?;
                    let counts = &mut self.endpoint.counts;
                    if step.action == DeleteRemote {
                        counts.removals += 1;
                    } else if replacing {
                        counts.replacements += 1;
                    } else {
                        counts.creates += 1;
                    }
                }
                Download | DeleteLocal => {
                    if step.action == Download {
                        self.endpoint.counts.reads += 1;
                    }
                    let replacing = local.files.contains_key(path);
                    transfer(
                        (&self.endpoint.root, remote),
                        (self.local, local),
                        self.journal,
                        step,
                        fault,
                    )?;
                    if step.action == DeleteLocal {
                        self.endpoint.counts.removals += 1;
                    } else if replacing {
                        self.endpoint.counts.replacements += 1;
                    }
                }
                Conflict => return Err("conflict"),
                Align => {}
            }
            // Keep both existing files pinned during the per-path checkpoint.
            let _l = checked(self.local, local, path)?;
            let _r = checked(&self.endpoint.root, remote, path)?;
            self.receipt
                .advance(path, local.files.get(path), remote.files.get(path))?;
            fault.signal(Phase::Checkpoint, index + 1)?;
            self.journal.checkpoint(path)?;
            self.endpoint.counts.verified += 1;
            if matches!(fault, Fault::Interactive) || index + 1 < plan.steps.len() {
                fault.signal(Phase::Between, index + 1)?;
            }
        }
        Ok(())
    }
}

fn absent(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err("stale"),
    }
}

// Pin existing ancestors even for an expected absence. Never traverse a new
// intermediate directory just to prove that a leaf does not exist.
pub(in crate::library) fn checked(
    root: &Root,
    data: &Manifest,
    path: &str,
) -> Result<(Vec<storage::Parent>, Option<fs::File>)> {
    scope::validate(path)?;
    if let Some(entry) = data.files.get(path) {
        let pins = pin_chain(root, &data.dirs, path, false)?;
        let (mut f, id) = storage::binary(&root.path.join(path)).map_err(|_| "source")?;
        if id != entry.id || transaction::revision(&f)? != entry.revision {
            return Err("stale");
        }
        verify(&mut f, &entry.content)?;
        f.rewind().map_err(|_| "rewind")?;
        return Ok((pins, Some(f)));
    }
    let mut pins = vec![root.pin()?];
    for (end, _) in path.match_indices('/') {
        let p = &path[..end];
        let Some(expected) = data.dirs.get(p) else {
            absent(&root.path.join(p))?;
            return Ok((pins, None));
        };
        let dir = storage::directory(&root.path.join(p)).map_err(|_| "directory")?;
        if *expected != dir.id {
            return Err("parent");
        }
        pins.push(dir);
    }
    absent(&root.path.join(path))?;
    Ok((pins, None))
}

fn stage(input: &mut dyn Read, output: &mut fs::File, entry: &Content, fault: Fault) -> Result<()> {
    let n = std::io::copy(input, output).map_err(|_| "copy")?;
    if n != entry.bytes {
        return Err("length");
    }
    match fault {
        Fault::NoSpace => return Err("no-space"),
        Fault::ShortStage => output.set_len(n.abs_diff(1)).map_err(|_| "length")?,
        Fault::Flush => return Err("flush"),
        _ => {}
    }
    output.sync_all().map_err(|_| "flush")?;
    output.rewind().map_err(|_| "rewind")?;
    verify(output, entry)
}

pub(super) fn transfer(
    (source, src): (&Root, &Manifest),
    (target, dst): (&Root, &mut Manifest),
    journal: &mut Journal,
    step: &Step,
    fault: Fault,
) -> Result<()> {
    let path = &step.path;
    let (_pins, mut input) = checked(source, src, path)?;
    let payload = input
        .as_mut()
        .map(|f| (f as &mut dyn Read, &src.files[path].content));
    write(
        (target, dst),
        journal,
        step,
        fault,
        (&source.id, path, src.files.get(path)),
        payload,
        || {
            let _absent = checked(source, src, path)?;
            Ok(())
        },
    )
}

// The input can also be a checked conflict original, a byte-patched Markdown
// buffer or a verified private backup. All use the same conditional commit.
pub(super) fn write(
    (target, dst): (&Root, &mut Manifest),
    journal: &mut Journal,
    step: &Step,
    fault: Fault,
    source: Source<'_>,
    mut input: Option<(&mut dyn Read, &Content)>,
    check_absent: impl Fn() -> Result<()>,
) -> Result<()> {
    let path = &step.path;
    let delete = matches!(step.action, Action::DeleteLocal | Action::DeleteRemote);
    if delete != input.is_none() {
        return Err("source");
    }
    let private = journal.private.clone();
    let _profile = private.pin()?;
    let mut pins = pin_chain(target, &dst.dirs, path, !delete)?;
    let missing = path
        .match_indices('/')
        .skip(pins.len() - 1)
        .map(|(end, _)| target.path.join(&path[..end]))
        .collect::<Vec<_>>();
    let dest = target.path.join(path);
    let prior = dst.files.get(path);
    if prior.is_none() && missing.is_empty() {
        absent(&dest)?;
    }
    match fault {
        Fault::ReadOnly => return Err("read-only"),
        Fault::Occupied => return Err("occupied"),
        _ => {}
    }
    let index = journal.index(path);
    let op = journal.start(step, source, prior, input.as_ref().map(|(_, c)| *c))?;
    fault.signal(Phase::Intent, index)?;
    let mut requested_commit = false;
    let result = transaction::commit(
        &dest,
        &missing,
        prior.map(|e| (&e.id, e.revision)),
        delete,
        |old, new| {
            // One durable private mapping per attempt, including failed stages.
            let mut log = fs::File::create_new(private.path.join(format!("{op}.intent")))
                .map_err(|_| "intent")?;
            let mut intent = serde_json::to_value(step).map_err(|_| "intent")?;
            intent["source_root"] = serde_json::json!(source.0);
            intent["target_root"] = serde_json::json!(target.id);
            log.write_all(super::recovery::seal(&intent)?.as_bytes())
                .map_err(|_| "intent")?;
            log.sync_all().map_err(|_| "intent")?;
            let mut backup = None;
            if let Some(file) = old {
                let entry = prior.ok_or("target")?;
                let archive = private.path.join(format!("{op}.backup"));
                let mut tmp =
                    tempfile::NamedTempFile::new_in(&private.path).map_err(|_| "backup")?;
                // A deletion stages only a backup. A replacement also stages its
                // new payload, so inject transfer faults there instead.
                stage(
                    file,
                    tmp.as_file_mut(),
                    &entry.content,
                    if delete { fault } else { Fault::None },
                )?;
                tmp.persist_noclobber(&archive).map_err(|_| "backup")?;
                let (mut file, id) = storage::binary(&archive).map_err(|_| "backup")?;
                verify(&mut file, &entry.content)?;
                backup = Some(id);
            }
            let mut staged = None;
            if let Some(out) = new {
                let (reader, content) = input.as_mut().ok_or("source")?;
                if matches!(fault,Fault::Barrier{at:Phase::Half,index:i} if i==index) {
                    let half = content.bytes / 2;
                    if std::io::copy(&mut reader.take(half), out).map_err(|_| "copy")? != half {
                        return Err("length");
                    }
                    fault.signal(Phase::Half, index)?;
                    std::io::copy(*reader, out).map_err(|_| "copy")?;
                    out.sync_all().map_err(|_| "flush")?;
                    out.rewind().map_err(|_| "rewind")?;
                    verify(out, content)?;
                } else {
                    stage(*reader, out, content, fault)?;
                }
                staged = Some(transaction::staged_id(out)?);
            }
            journal.stage(staged, backup)
        },
        || {
            fault.signal(Phase::Staged, index)?;
            if matches!(fault, Fault::BeforeCommit) {
                return Err("before-commit");
            }
            if delete {
                check_absent()?;
            }
            requested_commit = true;
            Ok(())
        },
    );
    if !requested_commit && result.is_err() {
        // The transaction was dropped before CommitTransaction was called.
        // An actual crash or ambiguous commit must keep its staged proof.
        journal.aborted(op);
    }
    let id = result?;
    fault.signal(Phase::Committed, index)?;
    if let Some(id) = id {
        for dir in missing {
            pins.push(storage::directory(&dir).map_err(|_| "parent")?);
        }
        let (mut file, actual) = storage::binary(&dest).map_err(|_| "verify")?;
        if actual != id {
            return Err("verify");
        }
        let expected = input.ok_or("source")?.1;
        verify(&mut file, expected)?;
        for (i, (end, _)) in path.match_indices('/').enumerate() {
            dst.dirs
                .insert(path[..end].to_owned(), pins[i + 1].id.clone());
        }
        dst.files.insert(
            path.clone(),
            Entry {
                id,
                parent: pins.last().ok_or("parent")?.id.clone(),
                revision: transaction::revision(&file)?,
                content: expected.clone(),
            },
        );
    } else {
        absent(&dest)?;
        dst.files.remove(path);
    }
    journal.committed()
}
