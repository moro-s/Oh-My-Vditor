//! Resolve against the original preview. A durable list of content-addressed
//! targets prevents renumbering a copy after an interrupted publication.
use super::*;
use crate::library::{
    citations,
    operations::references::positions,
    sync::{merge_text, scope::Names},
};
use oh_my_vditor::compare::Expected;
use serde_json::{json, Value};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Side {
    Local,
    Remote,
}
use Side::*;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    BothLocal,
    BothRemote,
    Local,
    Remote,
    Merge(String),
    Preserve,
}
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Choices {
    decisions: BTreeMap<String, Decision>,
    picks: BTreeMap<String, Side>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Target {
    path: String,
    local: Option<manifest::Entry>,
    version: Option<String>,
    remote: Option<Content>,
    body: Uuid,
    desired: Content,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Batch {
    targets: Vec<Target>,
}

#[derive(Default)]
pub(super) struct Review {
    files: BTreeMap<String, (Side, Vec<u8>)>,
    copies: BTreeMap<String, (Side, String)>,
    pending: Paths,
    edits: BTreeMap<String, String>,
    changes: BTreeMap<String, Value>,
    conflicts: BTreeMap<String, Value>,
}

fn copy_name(f: &Frame, p: &str, side: Side, names: &mut Names) -> Result<String> {
    let seed = json!([
        f.state.binding,
        p,
        side,
        f.local.files[p],
        f.view.versions[p].tag,
        f.view.contents[p]
    ]);
    let short = &hash(seed.to_string())[..8];
    let label = if side == Local { "本机" } else { "远端" };
    let (stem, ext) = p.rsplit_once('.').ok_or("path")?;
    for n in 1..=10000 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!("-{n}")
        };
        let path = format!("{stem} (冲突-{label}-{short}){suffix}.{ext}");
        if !names.occupied(&path)? {
            names.register(&path, false)?;
            return Ok(path);
        }
    }
    Err("copy-name")
}

impl Session {
    pub(super) fn local_bytes(&self, f: &Frame, p: &str) -> Result<Vec<u8>> {
        let (_pins, file) = checked(&self.local, &f.local, p)?;
        let mut bytes = Vec::new();
        file.ok_or("source")?
            .read_to_end(&mut bytes)
            .map_err(|_| "read")?;
        Ok(bytes)
    }
    async fn original(&self, f: &Frame, p: &str, side: Side) -> Result<Vec<u8>> {
        if side == Local {
            return self.local_bytes(f, p);
        }
        self.remote
            .bytes(p, &f.view.versions[p], &f.view.contents[p])
            .await
    }
    pub(in crate::library::dav) async fn review(
        &mut self,
        token: Uuid,
        mut choices: Choices,
    ) -> Result<Value> {
        let mut ticket = self
            .ticket
            .take()
            .filter(|t| t.id == token && t.issued.elapsed() < TTL)
            .ok_or("stale")?;
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let f = &ticket.frame;
        if f.state.batch.is_some() || self.snapshot().await? != *f {
            return Err("stale");
        }
        let mut names = Names::default();
        for p in f.local.dirs.keys().filter(|p| !p.is_empty()) {
            names.register(p, true)?;
        }
        for p in f
            .local
            .files
            .keys()
            .chain(f.view.contents.keys())
            .chain(f.state.base.keys())
        {
            names.register(p, false)?;
        }
        let mut r = Review::default();
        for step in f
            .view
            .plan
            .steps
            .iter()
            .filter(|s| s.action == Action::Conflict)
        {
            let p = &step.path;
            let e = &step.expected;
            let mut info = json!({"versions":e});
            let mut bodies = [None, None];
            for (index, (side, entry, key)) in
                [(Local, &e.local, "local"), (Remote, &e.remote, "remote")]
                    .into_iter()
                    .enumerate()
            {
                if let Some(content) = entry {
                    let data = self.original(f, p, side).await?;
                    if content.kind == Kind::Note {
                        info[key] = json!(std::str::from_utf8(&data).map_err(|_| "utf8")?);
                    }
                    bodies[index] = Some(data);
                }
            }
            let choice = choices.decisions.remove(p);
            if choice.is_none() {
                r.pending.insert(format!("choose:{p}"));
            }
            let (side, body) = match bodies {
                [Some(a), Some(b)] => match choice.unwrap_or(Decision::BothLocal) {
                    Decision::Local => (Local, a),
                    Decision::Remote => (Remote, b),
                    Decision::Merge(text) if !manifest::attachment(p) => {
                        let merged =
                            merge_text(std::str::from_utf8(&a).map_err(|_| "utf8")?, &text)?;
                        info["merged"] = json!(merged);
                        (Local, merged.into_bytes())
                    }
                    decision @ (Decision::BothLocal | Decision::BothRemote) => {
                        let (winner, other, keep, copy) = if matches!(decision, Decision::BothLocal)
                        {
                            (Local, Remote, a, b)
                        } else {
                            (Remote, Local, b, a)
                        };
                        let path = copy_name(f, p, other, &mut names)?;
                        r.files.insert(path.clone(), (other, copy));
                        r.copies.insert(p.clone(), (other, path));
                        (winner, keep)
                    }
                    _ => return Err("decision"),
                },
                [Some(a), None] if matches!(choice, None | Some(Decision::Preserve)) => (Local, a),
                [None, Some(b)] if matches!(choice, None | Some(Decision::Preserve)) => (Remote, b),
                _ => return Err("decision"),
            };
            info["original"] = json!(side);
            r.conflicts.insert(p.clone(), info);
            r.files.insert(p.clone(), (side, body));
        }
        if r.files.is_empty() || !choices.decisions.is_empty() {
            return Err("decision");
        }
        if !r.copies.is_empty() {
            // Even unchanged notes can point to either version. Resolve each
            // UTF-8 source range separately, keeping the original fragment.
            let paths: Paths = f
                .local
                .files
                .keys()
                .chain(f.view.contents.keys())
                .chain(r.files.keys())
                .cloned()
                .collect();
            for p in paths.into_iter().filter(|p| !manifest::attachment(p)) {
                let edited = r.files.remove(&p);
                let planned = edited.is_some();
                let (side, body) = if let Some(pair) = edited {
                    pair
                } else {
                    let side = if !f.local.files.contains_key(&p)
                        || f.view
                            .plan
                            .steps
                            .iter()
                            .any(|s| s.path == p && s.action == Action::Download)
                    {
                        Remote
                    } else {
                        Local
                    };
                    (side, self.original(f, &p, side).await?)
                };
                let mut text = String::from_utf8(body).map_err(|_| "utf8")?;
                let (spans, warnings) = positions(&text);
                if !warnings.is_empty()
                    || citations::parse(&text)
                        .uses
                        .iter()
                        .any(|u| u.wiki || u.shared)
                {
                    r.pending.insert(format!("inspect:{p}"));
                }
                let mut changed = false;
                let mut end = text.len();
                for range in spans.into_iter().rev() {
                    if range.end > end {
                        return Err("overlap");
                    }
                    end = range.start;
                    let Ok(dest) = names::target(&p, &text[range.clone()]) else {
                        continue;
                    };
                    let Some((owner, copy)) = r.copies.get(&dest) else {
                        continue;
                    };
                    let key = format!("{p}@{}", range.start);
                    let Some(pick) = choices.picks.remove(&key) else {
                        r.pending.insert(key);
                        continue;
                    };
                    if &pick == owner {
                        let new = names::relative(&p, copy);
                        if names::target(&p, &new).as_ref() != Ok(copy) {
                            return Err("link");
                        }
                        r.changes.insert(
                            key.clone(),
                            json!({"note":p,"old":&text[range.clone()],"new":new}),
                        );
                        text.replace_range(range, &new);
                        changed = true;
                        r.edits.insert(key, new);
                    }
                }
                if planned || changed {
                    r.files.insert(p, (side, text.into_bytes()));
                }
            }
        }
        if !choices.picks.is_empty() {
            return Err("pick");
        }
        let ready = r.pending.is_empty();
        ticket.id = Uuid::new_v4();
        let answer = json!({"token":ticket.id,"conflicts":r.conflicts,"copies":r.copies,
            "edits":r.edits,"changes":r.changes,"order":r.files.keys().collect::<Vec<_>>(),"pending":r.pending,"writable":ready,"items":f.view.plan.items()});
        ticket.review = if ready { Some(r) } else { None };
        self.ticket = Some(ticket);
        Ok(answer)
    }

    pub(super) async fn publish(
        &self,
        ticket: Ticket,
        guard: &mut impl Guard,
        out: &mut Outcome,
    ) -> Result<()> {
        let mut f = self.snapshot().await?;
        if f != ticket.frame || ticket.issued.elapsed() >= TTL {
            return Err("stale");
        }
        if let Some(review) = ticket.review {
            let mut targets = Vec::new();
            for (p, (_, bytes)) in review.files {
                let body = Uuid::new_v4();
                let kind = if manifest::attachment(&p) {
                    Kind::Attachment
                } else {
                    Kind::Note
                };
                let desired = Content {
                    kind,
                    bytes: bytes.len() as u64,
                    sha256: hash(&bytes),
                };
                self.retain(&mut f.state, body, &p, &desired, &bytes)?;
                targets.push(Target {
                    local: f.local.files.get(&p).cloned(),
                    remote: f.view.contents.get(&p).cloned(),
                    version: f.view.versions.get(&p).and_then(|i| i.tag.clone()),
                    path: p,
                    body,
                    desired,
                });
            }
            targets.sort_by_key(|t| {
                (
                    t.desired.kind == Kind::Note,
                    t.local.is_some() || t.remote.is_some(),
                )
            });
            f.state.batch = Some(Batch { targets });
            self.save(&f.state)?;
        }
        while let Some(mut batch) = f.state.batch.clone() {
            let target = batch.targets.remove(0);
            let p = &target.path;
            let desired = &target.desired;
            let local = f.local.files.get(p);
            let remote = f.view.contents.get(p);
            let version = f.view.versions.get(p).and_then(|i| i.tag.clone());
            let on_disk = local.is_some_and(|e| &e.content == desired);
            let at_peer = remote == Some(desired);
            let confirmed = f.state.base.get(p).and_then(Checkpoint::content) == Some(desired);
            if (!on_disk && local != target.local.as_ref())
                || (!(at_peer && confirmed)
                    && (remote != target.remote.as_ref() || version != target.version))
            {
                f.state.batch = None;
                f.state.disputed.insert(p.clone());
                self.save(&f.state)?;
                return Err("conflict");
            }
            let bytes = self.saved_bytes(&f.state, target.body)?;
            self.dependencies(&f, p, &bytes).await?;
            if !on_disk {
                if let Some(entry) = local {
                    let prior = self.local_bytes(&f, p)?;
                    self.retain(&mut f.state, Uuid::new_v4(), p, &entry.content, &prior)?;
                    self.save(&f.state)?;
                }
                // The editor guard can wait for a save queue. Check the peer
                // again after that wait, before touching the local original.
                guard.check("resolve", p)?;
                if let Err(code) = self.remote.unchanged(p, f.view.versions.get(p)).await {
                    if matches!(code, "changed" | "weak" | "missing" | "omitted") {
                        f.state.batch = None;
                        f.state.disputed.insert(p.clone());
                        self.save(&f.state)?;
                        return Err("conflict");
                    }
                    return Err(code);
                }
                guard.check("commit-local", p)?;
                let id =
                    local_commit(&self.local, &f.local, p, Some(&bytes), Some(desired), guard)?;
                out.refresh = true;
                f.local = self.scan(&f.state)?;
                if !f
                    .local
                    .files
                    .get(p)
                    .is_some_and(|e| Some(&e.id) == id.as_ref() && &e.content == desired)
                {
                    return Err("mismatch");
                }
                out.downloads.insert(p.clone(), desired.sha256.clone());
            }
            let step = Step {
                path: p.clone(),
                action: if at_peer {
                    Action::Align
                } else {
                    Action::Upload
                },
                reason: "resolution",
                expected: Expected {
                    local: Some(desired.clone()),
                    remote: remote.cloned(),
                    base: f.state.base.get(p).cloned(),
                },
            };
            self.apply(&mut f, &step, guard, out).await?;
            f.state.batch = (!batch.targets.is_empty()).then_some(batch);
            self.save(&f.state)?;
            out.verified += 1;
            guard.check("progress", p)?;
            guard.check("between", p)?;
            f = self.snapshot().await?;
        }
        self.finish(out).await
    }
}
