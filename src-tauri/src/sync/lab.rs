use super::{
    compare::{self, Plan},
    manifest::{Manifest, Paths},
    mock::{self, Counts, Fault, Remote},
    receipt::Receipt,
    recovery::{self, Journal, Phase},
    scope::{Names, Root},
    Result,
};
#[path = "resolve.rs"]
mod resolve;
use crate::storage;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    run: Uuid,
    ticket: Uuid,
    #[serde(default)]
    fresh: bool,
    side: Side,
    endpoint: Endpoint,
    home: storage::Id,
    profile: storage::Id,
    local: storage::Id,
    remote: storage::Id,
    parents: BTreeMap<String, storage::Id>,
}
#[derive(Deserialize)]
enum Side {
    A,
    B,
}
#[derive(Deserialize)]
enum Endpoint {
    R,
    R2,
}

fn pin(home: &Path, leaf: &str, id: storage::Id) -> Result<Root> {
    let root = Root {
        path: home.join(leaf),
        id,
    };
    root.pin()?;
    Ok(root)
}
impl Grant {
    fn open(self) -> Result<Session> {
        let home = Root {
            path: std::env::temp_dir().join(format!("omv-sync-{}", self.run)),
            id: self.home,
        };
        let _root = home.pin()?;
        let (local, profile) = match self.side {
            Side::A => ("A", "PA"),
            Side::B => ("B", "PB"),
        };
        let endpoint = match self.endpoint {
            Endpoint::R => "R",
            Endpoint::R2 => "R2",
        };
        let private = pin(&home.path, profile, self.profile)?;
        let _private = private.pin()?;
        let local = pin(&home.path, local, self.local)?;
        let remote = pin(&home.path, endpoint, self.remote)?;
        // The launcher creates this one-use grant in the matching empty profile.
        // No root or endpoint path is accepted from the pipe.
        let grant = private.path.join(format!("{}.grant", self.ticket));
        let (file, _) = storage::binary(&grant).map_err(|_| "grant")?;
        let mut binding = String::new();
        file.take(256)
            .read_to_string(&mut binding)
            .map_err(|_| "grant")?;
        let suffix = if self.fresh { ":fresh" } else { "" };
        if binding != format!("{}:{endpoint}:{}{suffix}", self.run, self.ticket) {
            return Err("grant");
        }
        std::fs::File::create_new(grant.with_extension("used")).map_err(|_| "replay")?;
        // An explicit backend switch always starts in a new generation.
        // Only the launcher can grant this mode. Never reuse another generation's copy logs.
        let private = if self.fresh {
            let path = private.path.join(self.ticket.to_string());
            std::fs::create_dir(&path).map_err(|_| "private-write")?;
            let id = storage::directory(&path).map_err(|_| "private-write")?.id;
            Root { path, id }
        } else {
            private
        };
        let (journal, receipt) = Journal::open(&private, endpoint, &local, &remote)?;
        Ok(Session {
            home,
            private,
            local,
            remote: Remote::new(remote),
            parents: self.parents,
            receipt,
            journal,
            pending: None,
            revoked: false,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Preview {
        #[serde(default)]
        approve: Paths,
        #[serde(default)]
        reverse: bool,
        #[serde(default)]
        fault: Fault,
    },
    Cancel {},
    Rebind {
        token: Uuid,
    },
    Fill {
        token: Uuid,
        #[serde(default)]
        updates: bool,
        selected: Option<Vec<usize>>,
        #[serde(default)]
        confirm_deletes: Paths,
        #[serde(default)]
        fault: Fault,
    },
    Review {
        token: Uuid,
        options: resolve::Choices,
    },
    Resolve {
        token: Uuid,
        edits: Paths,
        confirm_deletes: Paths,
        #[serde(default)]
        fault: Fault,
    },
    Restore {
        token: Uuid,
        backup: Uuid,
    },
    CheckNames {
        paths: Vec<String>,
    },
}
struct Frame {
    local: Manifest,
    remote: Manifest,
    approved: Paths,
    version: u64,
    plan: Plan,
    progress: Value,
    review: Option<resolve::Review>,
    writable: bool,
    issued: Instant,
    token: Uuid,
}
struct Session {
    home: Root,
    private: Root,
    local: Root,
    remote: Remote,
    parents: BTreeMap<String, storage::Id>,
    receipt: Receipt,
    journal: Journal,
    pending: Option<Frame>,
    revoked: bool,
}
impl Session {
    fn scan(&mut self, approved: Paths, reverse: bool, fault: Fault) -> Result<Frame> {
        self.receipt.current()?;
        self.journal.current()?;
        self.journal
            .check_backups(&mut self.receipt, &self.local, &self.remote.root);
        for path in &approved {
            super::scope::validate(path)?;
        }
        let _root_pin = self.local.pin()?;
        let mut pins = Vec::new();
        for (name, id) in &self.parents {
            if super::scope::excluded(name) {
                continue;
            }
            crate::names::segment(name).map_err(|_| "path")?;
            let parent = storage::directory(&self.local.path.join(name)).map_err(|_| "parent")?;
            if parent.id != *id {
                return Err("parent");
            }
            pins.push(parent);
        }
        let local = Manifest::scan(&self.local, &approved, &self.receipt.tracked)?;
        let remote = self
            .remote
            .list(&approved, &self.receipt.tracked, reverse, fault)?;
        mock::compatible(&local, &remote, self.receipt.base())?;
        let mut plan = compare::plan(self.receipt.base(), local.inventory(), remote.inventory())?;
        let progress = self.journal.status(&local, &remote, &mut plan);
        self.remote.accept(&remote);
        Ok(Frame {
            plan,
            progress,
            review: None,
            writable: !matches!(fault, Fault::Unsupported),
            issued: Instant::now(),
            local,
            remote,
            approved,
            version: self.remote.version,
            token: Uuid::new_v4(),
        })
    }
    fn recheck(&mut self, token: Uuid, fault: Fault) -> Result<(std::fs::File, Frame, Frame)> {
        let preview = self.pending.take().ok_or("stale")?;
        // Serialize the two worker processes on this one disposable
        // endpoint. Other labs and unrelated workspaces remain independent.
        let (lease, _) =
            storage::binary(&self.home.path.join("writer.lock")).map_err(|_| "lock")?;
        lease.try_lock().map_err(|_| "busy")?;
        if !preview.writable {
            return Err("unsupported");
        }
        let age = if matches!(fault, Fault::Expired) {
            Duration::from_secs(301)
        } else {
            preview.issued.elapsed()
        };
        if preview.token != token || age >= Duration::from_secs(300) {
            return Err("stale");
        }
        let now = self.scan(preview.approved.clone(), false, Fault::None)?;
        if now.progress != preview.progress
            || now.local != preview.local
            || now.remote != preview.remote
            || preview.version != now.version
            || preview.plan != now.plan
        {
            return Err("stale");
        }
        Ok((lease, preview, now))
    }
    fn run(&mut self, request: Request) -> Result<Value> {
        if self.revoked {
            return Err("revoked");
        }
        let _root = self.home.pin()?;
        let _private = self.private.pin()?;
        if self.journal.quarantine.is_some()
            && !matches!(
                request,
                Request::Cancel {} | Request::Preview { .. } | Request::Rebind { .. }
            )
        {
            return Err("quarantined");
        }
        match request {
            Request::CheckNames { paths } => {
                let mut names = Names::default();
                for path in paths {
                    names.register(&path, false)?;
                }
                Ok(json!("valid"))
            }
            Request::Rebind { token } => {
                let (_lease, _, _) = self.recheck(token, Fault::None)?;
                self.journal
                    .rebind(&mut self.receipt, &self.local, &self.remote.root)?;
                Ok(json!("rebound"))
            }
            Request::Cancel {} => {
                self.pending = None;
                Ok(json!("cancelled"))
            }
            Request::Preview {
                approve,
                reverse,
                fault,
            } => {
                self.pending = None;
                let view = self.scan(approve, reverse, fault)?;
                let out = json!({
                    "token":view.token, "version":view.version, "writable":view.writable && self.journal.quarantine.is_none(),"progress":view.progress,
                    "items":view.plan.items(), "plan":view.plan,
                    "local":view.local, "remote":view.remote, "baseline":self.receipt.base()
                });
                self.pending = Some(view);
                Ok(out)
            }

            Request::Review { token, options } => {
                let (_lease, preview, mut now) = self.recheck(token, Fault::None)?;
                let review = self.review(&now, options)?;
                let out = json!({"token":now.token,"review":review});
                now.issued = preview.issued;
                now.review = Some(review);
                self.pending = Some(now);
                Ok(out)
            }
            Request::Resolve {
                token,
                edits,
                confirm_deletes,
                fault,
            } => {
                let (_lease, preview, mut now) = self.recheck(token, fault)?;
                let review = preview.review.ok_or("review")?;
                self.resolve(&mut now, review, edits, confirm_deletes, fault)?;
                let verified = self.scan(now.approved, false, Fault::None)?;
                if !verified.plan.steps.is_empty() {
                    return Err("verify");
                }
                self.journal.finish(None)?;
                Ok(
                    json!({"verified":self.receipt.base(),"last_success":self.journal.last_success()}),
                )
            }
            Request::Restore { token, backup } => {
                let (_lease, preview, mut now) = self.recheck(token, Fault::None)?;
                if preview.review.is_some() {
                    return Err("stale");
                }
                self.restore(&mut now, backup)
            }
            Request::Fill {
                token,
                fault,
                updates,
                selected,
                confirm_deletes,
            } => {
                let (_lease, preview, mut now) = self.recheck(token, fault)?;
                let mut plan = preview.plan;
                if let Some(indices) = selected {
                    self.select_independent(&now, &mut plan, indices)?;
                } else if preview.review.is_some() {
                    return Err("stale");
                }
                // A simple fill may not bypass review of dangling note
                // references. Keep the existing attachment guard as well.
                use super::compare::Action::*;
                if plan.steps.iter().any(|s| {
                    matches!(s.action, DeleteLocal | DeleteRemote) || s.reason == "both_absent"
                }) && !plan.steps.iter().any(|s| s.action == Conflict)
                    && !self.review(&now, Default::default())?.pending.is_empty()
                {
                    return Err("referenced");
                }
                super::execute::Executor {
                    receipt: &mut self.receipt,
                    local: &self.local,
                    journal: &mut self.journal,
                    endpoint: &mut self.remote,
                    confirmed: &confirm_deletes,
                    updates,
                    fault,
                }
                .execute(&plan, &mut now.local, &mut now.remote)?;
                fault.signal(Phase::Final, plan.steps.len())?;
                let verified = self.scan(preview.approved, false, Fault::None)?;
                if !verified.plan.steps.is_empty() {
                    if (plan.steps.len() < now.plan.steps.len()
                        || matches!(fault, Fault::Interactive))
                        && !verified
                            .plan
                            .steps
                            .iter()
                            .any(|s| plan.steps.iter().any(|p| p.path == s.path))
                    {
                        self.journal.finish(Some("partial"))?;
                        return Ok(json!({"remaining":verified.plan.steps.len()}));
                    }
                    return Err("verify");
                }
                self.journal.finish(None)?;
                Ok(
                    json!({"verified":self.receipt.base(),"last_success":self.journal.last_success()}),
                )
            }
        }
    }
}
fn send(result: Result<Value>, counts: &Counts) {
    let response = match result {
        Ok(value) => json!({"ok":value,"counts":counts}),
        Err(code) => json!({"error":code,"next":recovery::suggestion(code),"counts":counts}),
    };
    println!("SYNC {response}");
    std::io::stdout().flush().unwrap();
}

// This is a test-binary entry point, only active when called by tests/sync.
// A normal cargo test never waits for stdin.
#[test]
fn worker() {
    if std::env::var("OMV_SYNC_LAB").as_deref() != Ok("pipe-v1") {
        assert!(serde_json::from_str::<Grant>(r#"{"root":"R"}"#).is_err());
        return;
    }
    let mut lines = std::iter::from_fn(|| {
        let mut line = String::new();
        (std::io::stdin().read_line(&mut line).ok()? > 0).then_some(line)
    });
    let grant = lines
        .next()
        .and_then(|s| serde_json::from_str::<Grant>(&s).ok())
        .ok_or("unauthorized");
    let mut session = match grant.and_then(Grant::open) {
        Ok(s) => s,
        Err(e) => {
            send(Err(e), &Counts::default());
            return;
        }
    };
    send(Ok(json!("ready")), &session.remote.counts);
    for line in lines {
        let result = serde_json::from_str(&line)
            .map_err(|_| "request")
            .and_then(|r| session.run(r));
        let result = result.or_else(|code| {
            let _profile = session.private.pin()?;
            session.journal.finish(Some(code))?;
            Err(code)
        });
        if let Err(code) = result {
            if code == "private-write" {
                session.journal.quarantine = Some(code);
                session.receipt.detach();
            }
            session.pending = None;
            if matches!(
                code,
                "root" | "directory" | "parent" | "unreadable" | "reparse" | "stale" | "depth"
            ) {
                session.revoked = true;
            }
        }
        send(result, &session.remote.counts);
    }
}
