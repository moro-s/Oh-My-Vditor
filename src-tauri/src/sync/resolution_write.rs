//! Apply only the selected projection, checkpoint after full readback.
use super::*;
use std::io::{Cursor, Seek};

impl CopyPlan {
    fn log(&mut self, s: &Session, f: &Frame, original: &str) -> Result<()> {
        let path = s.private.path.join(format!("{}.copy", self.op));
        let text = json!({"op":self.op,"path":self.path,"original":original,
            "local":f.local.files.get(&self.path),"remote":f.remote.files.get(&self.path)})
        .to_string();
        if let Some((id, old)) = &self.prior {
            storage::replace(&path, id, old, &text, |_, _| Ok(())).map_err(|_| "copy-log")?;
        } else {
            crate::publish_copy(&path, text.as_bytes()).map_err(|_| "copy-log")?;
        }
        let saved = storage::read(&path).map_err(|_| "copy-log")?;
        if saved.1 != text {
            return Err("copy-log");
        }
        self.prior = Some(saved);
        Ok(())
    }
}
impl Session {
    fn step(&self, f: &Frame, p: &str, action: Action) -> Step {
        Step {
            path: p.into(),
            reason: "confirmed",
            action,
            expected: Expected {
                base: self.receipt.base().get(p).cloned(),
                local: f.local.files.get(p).map(|e| e.content.clone()),
                remote: f.remote.files.get(p).map(|e| e.content.clone()),
            },
        }
    }
    fn publish(
        &mut self,
        f: &mut Frame,
        path: &str,
        file: &File,
        target: Side,
        fault: Fault,
    ) -> Result<()> {
        let prior = target.data(f).files.get(path);
        if prior.is_some_and(|v| v.content == file.content) {
            return Ok(());
        }
        let replacing = prior.is_some();
        let step = self.step(
            f,
            path,
            if target == Local {
                Action::Download
            } else {
                Action::Upload
            },
        );
        if target == Remote {
            self.remote.counts.attempts += 1;
        }
        if file.side == Remote {
            self.remote.counts.reads += 1;
        }
        let fault = match (fault, file.content.kind) {
            (Fault::NoteCommit, Kind::Note) | (Fault::AttachmentCommit, Kind::Attachment) => {
                Fault::BeforeCommit
            }
            _ => fault,
        };
        let source = file.side.root(self).clone();
        let destination = target.root(self).clone();
        let origin = file.side.data(f).files.get(&file.from).cloned();
        let mut buffer;
        let mut pinned;
        let input: &mut dyn Read = if let Some(text) = &file.text {
            buffer = Cursor::new(text.as_bytes());
            &mut buffer
        } else {
            pinned = execute::checked(&source, file.side.data(f), &file.from)?;
            pinned.1.as_mut().ok_or("source")?
        };
        let dst = if target == Local {
            &mut f.local
        } else {
            &mut f.remote
        };
        execute::write(
            (&destination, dst),
            &mut self.journal,
            &step,
            fault,
            (&source.id, &file.from, origin.as_ref()),
            Some((input, &file.content)),
            || Err("source"),
        )?;
        if replacing {
            self.remote.counts.replacements += 1;
        } else if target == Remote {
            self.remote.counts.creates += 1;
        }
        Ok(())
    }

    pub(in super::super) fn resolve(
        &mut self,
        f: &mut Frame,
        mut review: Review,
        edits: Paths,
        deletes: Paths,
        fault: Fault,
    ) -> Result<()> {
        if !review.pending.is_empty() {
            return Err("pending");
        }
        if !edits.iter().eq(review.edits.keys()) {
            return Err("confirm-links");
        }
        if deletes != review.deletes {
            return Err("confirm-deletion");
        }
        if matches!(fault, Fault::Unsupported) {
            return Err("unsupported");
        }
        self.journal.begin(review.order.clone())?;
        for (original, copy) in &mut review.copies {
            copy.log(self, f, original)?;
        }
        for path in &review.order {
            self.receipt.current()?;
            if let Some(file) = review.files.get(path) {
                // Make the cross-endpoint copy first. If its response is
                // lost, the original still exists and the staged ID proves ownership.
                let destinations = if path != &file.from {
                    [file.side.other(), file.side]
                } else {
                    [Local, Remote]
                };
                for target in destinations {
                    let mut pins = Vec::new();
                    for dep in review.dependencies.get(path).into_iter().flatten() {
                        if target.data(f).files.get(dep).map(|e| &e.content)
                            != Some(&review.files[dep].content)
                        {
                            return Err("dependency");
                        }
                        pins.push(execute::checked(target.root(self), target.data(f), dep)?);
                    }
                    self.publish(f, path, file, target, fault)?;
                    if let Some(copy) = review
                        .copies
                        .get_mut(&file.from)
                        .filter(|c| c.path == *path)
                    {
                        copy.log(self, f, &file.from)?;
                    }
                }
                if matches!(fault, Fault::AfterCopy) && path != &file.from {
                    return Err("after-copy");
                }
            } else {
                // Do not delete on the strength of an outdated reference scan.
                self.readback(f)?;
                let step = f
                    .plan
                    .steps
                    .iter()
                    .find(|step| step.path == *path)
                    .ok_or("delete")?;
                match step.action {
                    Action::DeleteLocal => execute::transfer(
                        (&self.remote.root, &f.remote),
                        (&self.local, &mut f.local),
                        &mut self.journal,
                        step,
                        fault,
                    )?,
                    Action::DeleteRemote => execute::transfer(
                        (&self.local, &f.local),
                        (&self.remote.root, &mut f.remote),
                        &mut self.journal,
                        step,
                        fault,
                    )?,
                    _ => return Err("delete"),
                }
                self.remote.counts.removals += 1;
            }
        }
        self.readback(f)?;
        if !f.local.files.keys().eq(review.files.keys())
            || !f.remote.files.keys().eq(review.files.keys())
        {
            return Err("verify");
        }
        let mut changed: Paths = f.plan.steps.iter().map(|step| step.path.clone()).collect();
        changed.extend(review.order);
        for (index, p) in changed.into_iter().enumerate() {
            let _l = execute::checked(&self.local, &f.local, &p)?;
            let _r = execute::checked(&self.remote.root, &f.remote, &p)?;
            let l = f.local.files.get(&p);
            if l.map(|v| &v.content) != review.files.get(&p).map(|v| &v.content) {
                return Err("verify");
            }
            self.receipt.advance(&p, l, f.remote.files.get(&p))?;
            self.journal.checkpoint(&p)?;
            self.remote.counts.verified += 1;
            if matches!(fault, Fault::Interactive) {
                fault.signal(super::super::super::recovery::Phase::Between, index + 1)?;
            }
        }
        Ok(())
    }
    fn readback(&self, f: &Frame) -> Result<()> {
        for side in [Local, Remote] {
            let data = side.data(f);
            let mut tracked = self.receipt.tracked.clone();
            tracked.extend(data.files.keys().cloned());
            let now = Manifest::scan(side.root(self), &f.approved, &tracked)?;
            if now.files != data.files || now.dirs != data.dirs || now.skipped != data.skipped {
                return Err("stale");
            }
        }
        Ok(())
    }
    pub(in super::super) fn restore(&mut self, f: &mut Frame, op: Uuid) -> Result<Value> {
        let log = storage::read(&self.private.path.join(format!("{op}.intent")))
            .map_err(|_| "backup")?
            .1;
        let v: Value = super::super::super::recovery::decode(&log).map_err(|_| "backup")?;
        let p = v["path"].as_str().ok_or("backup")?;
        scope::validate(p)?;
        let (source, target, key) = match v["action"].as_str() {
            Some("delete_local") => (Remote, Local, "local"),
            Some("delete_remote") => (Local, Remote, "remote"),
            _ => return Err("backup"),
        };
        let expected: Content =
            serde_json::from_value(v["expected"][key].clone()).map_err(|_| "backup")?;
        if v["source_root"] != json!(source.root(self).id)
            || v["target_root"] != json!(target.root(self).id)
            || p.split('/').any(scope::excluded)
            || self.receipt.base().get(p) != Some(&Checkpoint::Absent)
            || f.local.files.contains_key(p)
            || f.remote.files.contains_key(p)
        {
            return Err("restore-target");
        }
        let mut input = storage::binary(&self.private.path.join(format!("{op}.backup")))
            .map_err(|_| "backup")?
            .0;
        execute::verify(&mut input, &expected)?;
        input.rewind().map_err(|_| "backup")?;
        let step = self.step(f, p, Action::Download);
        let _remote = execute::checked(&self.remote.root, &f.remote, p)?;
        self.journal.begin(vec![p.into()])?;
        execute::write(
            (&self.local, &mut f.local),
            &mut self.journal,
            &step,
            Fault::None,
            (&self.private.id, p, None),
            Some((&mut input, &expected)),
            || Err("source"),
        )?;
        self.journal.finish(Some("restored-local"))?;
        Ok(json!({"restored":p,"content":expected}))
    }
}
