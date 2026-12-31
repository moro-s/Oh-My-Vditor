//! Build a read-only projection from an authenticated frame. Only the frame
//! (never paths or payloads from the confirmation request) can authorize writes.
use super::super::{
    compare::{Action, Expected, Plan, Step},
    execute,
    manifest::{Content, Kind, Manifest, Paths},
    mock::Fault,
    receipt::Checkpoint,
    scope::{self, Names, Root},
    Result,
};
use super::{Frame, Session};
use crate::{names, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Read};
use uuid::Uuid;

#[path = "resolution_write.rs"]
mod commit;
#[path = "resolution_links.rs"]
mod links;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Side {
    Local,
    Remote,
}
use Side::*;
impl Side {
    fn other(self) -> Self {
        if self == Local {
            Remote
        } else {
            Local
        }
    }
    fn root(self, s: &Session) -> &Root {
        if self == Local {
            &s.local
        } else {
            &s.remote.root
        }
    }
    fn data(self, f: &Frame) -> &Manifest {
        if self == Local {
            &f.local
        } else {
            &f.remote
        }
    }
    fn text(self, s: &Session, f: &Frame, path: &str) -> Result<String> {
        let (_pins, file) = execute::checked(self.root(s), self.data(f), path)?;
        let mut text = String::new();
        file.ok_or("source")?
            .read_to_string(&mut text)
            .map_err(|_| "utf8")?;
        Ok(text)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    KeepLocal,
    KeepRemote,
    Merge(String),
    Preserve,
}
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Choices {
    decisions: BTreeMap<String, Decision>,
    moves: BTreeMap<String, String>,
    recorded: BTreeMap<String, String>,
    acknowledge_broken: Paths,
    picks: BTreeMap<String, Side>,
}

#[derive(Serialize)]
struct File {
    from: String,
    side: Side,
    content: Content,
    #[serde(skip)]
    text: Option<String>,
}
impl File {
    fn new(f: &Frame, path: &str, side: Side) -> Self {
        Self {
            from: path.into(),
            side,
            content: side.data(f).files[path].content.clone(),
            text: None,
        }
    }
    fn replace(&mut self, text: String) {
        self.content.bytes = text.len() as u64;
        self.content.sha256 =
            super::super::manifest::digest(Sha256::new().chain_update(text.as_bytes()));
        self.text = Some(text);
    }
}
#[derive(Serialize, Default)]
pub(super) struct Review {
    conflicts: BTreeMap<String, Value>,
    copies: BTreeMap<String, CopyPlan>,
    risks: Paths,
    moves: BTreeMap<String, String>,
    pub(super) pending: Paths,
    broken: Paths,
    edits: BTreeMap<String, Value>,
    deletes: Paths,
    files: BTreeMap<String, File>,
    order: Vec<String>,
    #[serde(skip)]
    dependencies: BTreeMap<String, Paths>,
}
#[derive(Serialize)]
struct CopyPlan {
    op: Uuid,
    path: String,
    side: Side,
    #[serde(skip)]
    prior: Option<(storage::Id, String)>,
}

fn indexed_names(s: &Session, f: &Frame) -> Result<Names> {
    let mut names = Names::default();
    for path in s.receipt.base().keys() {
        names.register(path, false)?;
    }
    for data in [&f.local, &f.remote] {
        for dir in data.dirs.keys().filter(|p| !p.is_empty()) {
            names.register(dir, true)?;
        }
        for path in data.files.keys().chain(
            data.skipped
                .keys()
                .filter(|p| !p.split('/').any(scope::excluded)),
        ) {
            names.register(path, false)?;
        }
    }
    Ok(names)
}
fn copy_plan(
    s: &Session,
    f: &Frame,
    names: &mut Names,
    path: &str,
    side: Side,
) -> Result<CopyPlan> {
    // Both root and original-file identities, revisions, hashes and the
    // chosen direction participate. A user file of identical bytes is not ours.
    let seed = json!([
        s.local.id,
        s.remote.root.id,
        path,
        side,
        f.local.files[path],
        f.remote.files[path]
    ]);
    let digest = Sha256::digest(seed.to_string().as_bytes());
    let op = Uuid::from_bytes(digest[..16].try_into().unwrap());
    let log = s.private.path.join(format!("{op}.copy"));
    let prior = match log.symlink_metadata() {
        Ok(_) => Some(storage::read(&log).map_err(|_| "copy-log")?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        _ => return Err("copy-log"),
    };
    let (stem, ext) = path.rsplit_once('.').ok_or("path")?;
    let label = if side == Remote { "远端" } else { "本机" };
    let short = &op.to_string()[..8];
    let chosen = prior
        .as_ref()
        .map(|(_, text)| serde_json::from_str::<Value>(text).map_err(|_| "copy-log"))
        .transpose()?;
    for number in 1..=10000 {
        let suffix = if number == 1 {
            String::new()
        } else {
            format!("-{number}")
        };
        let name = format!("{stem} (冲突-{label}-{short}){suffix}.{ext}");
        if let Some(ref saved) = chosen {
            if saved["path"] != name {
                continue;
            }
            if saved["op"] != json!(op) || saved["original"] != path {
                return Err("copy-log");
            }
            for (key, data) in [("local", &f.local), ("remote", &f.remote)] {
                if saved[key] != json!(data.files.get(&name))
                    && !(saved[key].is_null()
                        && data
                            .files
                            .get(&name)
                            .is_some_and(|e| s.journal.proves(&name, key == "local", e)))
                {
                    return Err("copy-changed");
                }
            }
        } else if names.occupied(&name)? {
            continue;
        }
        names.register(&name, false)?;
        return Ok(CopyPlan {
            op,
            path: name,
            side,
            prior,
        });
    }
    Err("copy-name")
}

fn encode(original: &str, body: &str) -> Result<String> {
    let body = body
        .strip_prefix('\u{feff}')
        .unwrap_or(body)
        .replace("\r\n", "\n");
    let flat = original.replace("\r\n", "\n");
    let crlf = original.contains("\r\n");
    if body.contains(['\0', '\r'])
        || flat.contains('\r')
        || (crlf && original.replace("\r\n", "").contains('\n'))
    {
        return Err("format");
    }
    let mut text = body;
    if original.starts_with('\u{feff}') {
        text.insert(0, '\u{feff}');
    }
    if original.ends_with('\n') && !text.ends_with('\n') {
        text.push('\n');
    }
    if !original.ends_with('\n') && text.ends_with('\n') {
        text.pop();
    }
    Ok(if crlf {
        text.replace('\n', "\r\n")
    } else {
        text
    })
}

impl Session {
    // A partial confirmation may include ordinary transfers only. Deletes,
    // conflict projections and rewrites require a separate full review.
    pub(super) fn select_independent(
        &self,
        f: &Frame,
        plan: &mut Plan,
        indices: Vec<usize>,
    ) -> Result<()> {
        use crate::library::{citations, operations::references::positions};
        let chosen: Paths = indices
            .iter()
            .map(|i| {
                plan.steps
                    .get(*i)
                    .map(|s| s.path.clone())
                    .ok_or("selection")
            })
            .collect::<Result<_>>()?;
        if indices.is_empty() || indices.len() != chosen.len() || chosen.len() >= plan.steps.len() {
            return Err("selection");
        }
        let skipped: Paths = plan
            .steps
            .iter()
            .filter(|s| !chosen.contains(&s.path))
            .map(|s| s.path.clone())
            .collect();
        plan.steps.retain(|s| chosen.contains(&s.path));
        plan.transfer_bytes = 0;
        for step in &plan.steps {
            let side = match step.action {
                Action::Upload => Local,
                Action::Download => Remote,
                Action::Align => continue,
                _ => return Err("selection"),
            };
            let file = &side.data(f).files[&step.path];
            plan.transfer_bytes += file.content.bytes;
            if file.content.kind != Kind::Note {
                continue;
            }
            let text = side.text(self, f, &step.path)?;
            let (links, warnings) = positions(&text);
            if !warnings.is_empty()
                || citations::parse(&text)
                    .uses
                    .iter()
                    .any(|u| u.wiki || u.shared)
                || links.into_iter().any(|span| {
                    names::target(&step.path, &text[span]).is_ok_and(|p| skipped.contains(&p))
                })
            {
                return Err("dependency");
            }
        }
        Ok(())
    }
    pub(super) fn review(&self, f: &Frame, mut choices: Choices) -> Result<Review> {
        use Action::*;
        let mut r = Review::default();
        let mut names = indexed_names(self, f)?;
        for path in f.local.files.keys().chain(f.remote.files.keys()) {
            let side = if f.local.files.contains_key(path) {
                Local
            } else {
                Remote
            };
            r.files.insert(path.clone(), File::new(f, path, side));
        }
        for step in &f.plan.steps {
            let p = &step.path;
            let e = &step.expected;
            match step.action {
                DeleteLocal | DeleteRemote => {
                    r.risks.insert(p.clone());
                    r.deletes.insert(p.clone());
                    r.files.remove(p);
                }
                Align if e.local.is_none() => {
                    r.risks.insert(p.clone());
                }
                Download => {
                    r.files.insert(p.clone(), File::new(f, p, Remote));
                }
                Conflict if e.local.is_none() || e.remote.is_none() => {
                    r.risks.insert(p.clone());
                    if !matches!(choices.decisions.remove(p), Some(Decision::Preserve)) {
                        r.pending.insert(format!("preserve:{p}"));
                    }
                }
                Conflict => {
                    let note = r.files[p].content.kind == Kind::Note;
                    let mut info = json!({"versions":e});
                    if note {
                        info["local"] = json!(Local.text(self, f, p)?);
                        info["remote"] = json!(Remote.text(self, f, p)?);
                    }
                    let decision = choices.decisions.remove(p);
                    match decision {
                        Some(Decision::Merge(body)) if note => {
                            let text = encode(info["local"].as_str().ok_or("utf8")?, &body)?;
                            info["merged"] = json!(text);
                            r.files.get_mut(p).unwrap().replace(text);
                        }
                        Some(Decision::KeepLocal | Decision::KeepRemote) | None => {
                            if decision.is_none() {
                                r.pending.insert(format!("choose:{p}"));
                            }
                            let winner = if matches!(decision, Some(Decision::KeepRemote)) {
                                Remote
                            } else {
                                Local
                            };
                            let copy = copy_plan(self, f, &mut names, p, winner.other())?;
                            r.files
                                .insert(copy.path.clone(), File::new(f, p, copy.side));
                            r.copies.insert(p.clone(), copy);
                            r.files.insert(p.clone(), File::new(f, p, winner));
                        }
                        _ => return Err("decision"),
                    }
                    r.conflicts.insert(p.clone(), info);
                }
                _ => {}
            }
        }
        if !choices.decisions.is_empty() {
            return Err("decision");
        }
        r.links(self, f, choices)?;
        r.schedule(f)?;
        Ok(r)
    }
}
