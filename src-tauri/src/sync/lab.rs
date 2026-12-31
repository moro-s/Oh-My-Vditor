use super::receipt::Receipt;
use super::{
    manifest::{Manifest, Paths},
    mock::{self, Counts, Fault, Remote},
    scope::{Names, Root},
    Result,
};
use crate::storage;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{BufRead, Read, Write},
    path::Path,
};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    run: Uuid,
    ticket: Uuid,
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
        if binding != format!("{}:{endpoint}:{}", self.run, self.ticket) {
            return Err("grant");
        }
        std::fs::File::create_new(grant.with_extension("used")).map_err(|_| "replay")?;
        let receipt = Receipt::load(&private.path, endpoint, &local, &remote)?;
        Ok(Session {
            home,
            private,
            local,
            remote: Remote::new(remote),
            parents: self.parents,
            receipt,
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
    Fill {
        token: Uuid,
        #[serde(default)]
        fault: Fault,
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
    token: Uuid,
}
struct Session {
    home: Root,
    private: Root,
    local: Root,
    remote: Remote,
    parents: BTreeMap<String, storage::Id>,
    receipt: Receipt,
    pending: Option<Frame>,
    revoked: bool,
}
impl Session {
    fn scan(&mut self, approved: Paths, reverse: bool, fault: Fault) -> Result<Frame> {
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
        mock::compatible(&local, &remote)?;
        self.receipt.check(&local)?;
        self.receipt.check(&remote)?;
        Ok(Frame {
            local,
            remote,
            approved,
            version: self.remote.version,
            token: Uuid::new_v4(),
        })
    }
    fn run(&mut self, request: Request) -> Result<Value> {
        if self.revoked {
            return Err("revoked");
        }
        let _root = self.home.pin()?;
        let _private = self.private.pin()?;
        match request {
            Request::CheckNames { paths } => {
                let mut names = Names::default();
                for path in paths {
                    names.register(&path, false)?;
                }
                Ok(json!("valid"))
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
                let mut items = BTreeMap::new();
                for (path, entry) in &view.local.files {
                    match view.remote.files.get(path) {
                        None => {
                            items.insert(path, "upload");
                        }
                        Some(other) if !entry.same(other) => {
                            items.insert(path, "different");
                        }
                        _ => {}
                    }
                }
                for path in view.remote.files.keys() {
                    if !view.local.files.contains_key(path) {
                        items.insert(path, "download");
                    }
                }
                let out = json!({"token":view.token,"items":items,"local":view.local,"remote":view.remote,"version":view.version});
                self.pending = Some(view);
                Ok(out)
            }
            Request::Fill { token, fault } => {
                let plan = self.pending.take().ok_or("stale")?;
                if plan.token != token {
                    return Err("stale");
                }
                let mut now = self.scan(plan.approved.clone(), false, Fault::None)?;
                if now.local != plan.local
                    || now.remote != plan.remote
                    || plan.version != now.version
                {
                    return Err("stale");
                }
                if now
                    .local
                    .files
                    .iter()
                    .any(|(p, f)| now.remote.files.get(p).is_some_and(|g| !f.same(g)))
                {
                    return Err("different");
                }
                for path in now
                    .local
                    .files
                    .keys()
                    .filter(|p| !plan.remote.files.contains_key(*p))
                {
                    self.remote.counts.attempts += 1;
                    mock::create_missing(
                        &self.local,
                        &now.local,
                        &self.remote.root,
                        &mut now.remote,
                        path,
                        fault,
                    )?;
                    self.remote.counts.creates += 1;
                }
                for path in now
                    .remote
                    .files
                    .keys()
                    .filter(|p| !plan.local.files.contains_key(*p))
                {
                    self.remote.counts.reads += 1;
                    mock::create_missing(
                        &self.remote.root,
                        &now.remote,
                        &self.local,
                        &mut now.local,
                        path,
                        fault,
                    )?;
                }
                let verified = self.scan(plan.approved, false, Fault::None)?;
                if verified.local.files.len() != verified.remote.files.len()
                    || !verified
                        .local
                        .files
                        .iter()
                        .all(|(p, f)| verified.remote.files.get(p).is_some_and(|g| f.same(g)))
                {
                    return Err("verify");
                }
                self.receipt.store(&verified.local)?;
                Ok(json!({"verified":self.receipt.tracked}))
            }
        }
    }
}
fn send(result: Result<Value>, counts: &Counts) {
    let response = match result {
        Ok(value) => json!({"ok":value,"counts":counts}),
        Err(code) => json!({"error":code,"counts":counts}),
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
    let mut lines = std::io::stdin()
        .lock()
        .lines()
        .map_while(std::result::Result::ok);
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
        if let Err(code) = result {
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
