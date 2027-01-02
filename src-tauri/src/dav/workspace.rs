//! Workspace-scoped desktop transport. Only a short-lived plan survives a call.
//! Never keep a credential, client or file handle in a preview slot.
use super::{
    credentials::{Store, Windows},
    hash, http, locked_profile,
    remote::Remote,
    s3::Mode,
    slot, transfer, Books, Result, TTL,
};
use crate::{library::sync::scope::Root, storage};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;
use uuid::Uuid;

struct Plan {
    epoch: String,
    revision: String,
    id: Uuid,
    ticket: transfer::Ticket,
}
struct Running {
    id: Uuid,
    stop: oneshot::Sender<()>,
    check: Option<(Uuid, mpsc::Sender<bool>)>,
}
#[derive(Default)]
pub(super) struct Bridge {
    grant: Mutex<Option<(String, String, Mode)>>,
    plan: Arc<Mutex<Option<Plan>>>,
    running: Arc<Mutex<Option<Running>>>,
}
impl Bridge {
    pub(super) fn authorize_s3(&self, peer: &Remote, revision: Uuid, mode: Mode) -> Result<()> {
        *self.grant.lock().map_err(|_| "busy")? =
            Some((revision.to_string(), hash(peer.root.as_str()), mode));
        Ok(())
    }
    pub(super) fn discard(&self) {
        if let Ok(mut plan) = self.plan.lock() {
            *plan = None;
        }
    }
    pub(super) fn reset(&self) {
        self.discard();
        if let Ok(mut grant) = self.grant.lock() {
            *grant = None;
        }
    }
    pub(super) fn authorize(&self, peer: &Remote, revision: &str) -> Result<()> {
        // Deployment evidence is pinned at build time, never supplied by IPC,
        // a DAV response, a note or the application's runtime environment.
        let admitted =
            option_env!("OMV_VERIFIED_DAV_ROOT_SHA256") == Some(hash(peer.root.as_str()).as_str());
        #[cfg(test)]
        let admitted = admitted
            || (super::tests::DESKTOP.get().is_some()
                && peer.root.host_str() == Some("127.0.0.1")
                && std::env::var("OMV_TEST_DAV_ROOT").as_deref() == Ok(peer.root.as_str()));
        if admitted {
            *self.grant.lock().map_err(|_| "busy")? = Some((
                revision.to_owned(),
                hash(peer.root.as_str()),
                Mode::Conditional,
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    Status,
    Preview {
        #[serde(default)]
        images: bool,
    },
    Review {
        token: Uuid,
        choices: transfer::Choices,
    },
    Confirm {
        token: Uuid,
        approval: transfer::Approval,
    },
    Cancel,
    Recover,
    Rebuild,
    Export {
        note: String,
    },
}

#[tauri::command]
pub fn webdav_signal(
    books: tauri::State<'_, Books>,
    request: Uuid,
    check: Option<Uuid>,
    ok: bool,
) -> Result<()> {
    let mut current = books.1.workspace.running.lock().map_err(|_| "busy")?;
    let task = current
        .as_mut()
        .filter(|r| r.id == request)
        .ok_or("stale")?;
    if let Some(check) = check {
        if task.check.as_ref().is_none_or(|c| c.0 != check) {
            return Err("stale");
        }
        if let Some((_, tx)) = task.check.take() {
            let _ = tx.send(ok);
        }
    } else if !ok {
        if let Some(r) = current.take() {
            let _ = r.stop.send(());
        }
    }
    Ok(())
}

struct Observer {
    channel: tauri::ipc::Channel<Value>,
    running: Arc<Mutex<Option<Running>>>,
    count: usize,
}
impl transfer::Guard for Observer {
    fn check(&mut self, stage: &str, _: &str) -> Result<()> {
        if stage == "progress" {
            self.count += 1;
            return self
                .channel
                .send(json!({"count":self.count}))
                .map_err(|_| "cancelled");
        }
        if !matches!(stage, "commit-local" | "submit" | "parent" | "part") {
            return Ok(());
        }
        let id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel();
        self.running
            .lock()
            .map_err(|_| "busy")?
            .as_mut()
            .ok_or("cancelled")?
            .check = Some((id, tx));
        self.channel
            .send(json!({"check":id}))
            .map_err(|_| "cancelled")?;
        // Runs on a blocking worker. Neither the UI thread nor the async
        // runtime is held while the editor drains its save queue.
        match rx.recv_timeout(Duration::from_secs(12)) {
            Ok(true) => Ok(()),
            Ok(false) => Err("stale"),
            Err(_) => Err("cancelled"),
        }
    }
}

#[tauri::command]
pub async fn webdav_sync(
    books: tauri::State<'_, Books>,
    epoch: String,
    revision: String,
    request: Uuid,
    operation: Operation,
    channel: tauri::ipc::Channel<Value>,
) -> Result<Value> {
    let _run = books.1.running.try_lock().map_err(|_| "busy")?;
    let bridge = &books.1.workspace;
    let (profile, local, _lock) = locked_profile(&books, &epoch)?;
    let cfg = profile.load()?;
    if cfg.status().revision.as_deref() != Some(&revision) {
        return Err("stale");
    }
    if matches!(operation, Operation::Cancel) {
        bridge.discard();
        return Ok(Value::Null);
    }
    let offline = matches!(
        operation,
        Operation::Status | Operation::Rebuild | Operation::Export { .. }
    );
    let (id, backend, mut peer) = if let Some(b) = cfg.s3 {
        (b.id, "s3", b.peer(&profile, offline)?)
    } else {
        let b = cfg.binding.ok_or("stale")?;
        let password = if offline {
            Default::default()
        } else {
            Windows.read(&profile.key(&slot(&b.draft, &revision)))?
        };
        (
            Uuid::parse_str(&b.id).map_err(|_| "binding")?,
            "dav",
            Remote {
                root: b.draft.normalize()?.1,
                account: b.draft.account,
                password,
                client: http::system()?,
                s3: None,
            },
        )
    };
    let path = profile
        .dir
        .join(format!("{backend}-{}-{id}", profile.scope));
    if !path.try_exists().map_err(|_| "state")? {
        std::fs::create_dir(&path).map_err(|_| "state")?;
    }
    let dir = storage::directory(&path).map_err(|_| "state")?;
    let private = Root {
        path,
        id: dir.id.clone(),
    };
    let mode = bridge
        .grant
        .lock()
        .map_err(|_| "busy")?
        .as_ref()
        .filter(|(rev, root, _)| rev == &revision && root == &hash(peer.root.as_str()))
        .map_or(Mode::ReadOnly, |(_, _, mode)| *mode);
    let allowed = mode != Mode::ReadOnly;
    if let Some(bucket) = &mut peer.s3 {
        bucket.mode = mode;
    }
    let mut session = transfer::Session::qualified(local, private, peer, id)?;
    session.folders = books
        .lock()
        .map_err(|_| "local")?
        .current(&epoch)
        .map_err(|_| "stale")?
        .folders
        .clone();
    if matches!(operation, Operation::Status) {
        let (last, pending) = session.status()?;
        return Ok(json!({"last":last,"pending":pending,"writable":allowed}));
    }
    if !allowed
        && !matches!(
            operation,
            Operation::Preview { .. }
                | Operation::Export { .. }
                | Operation::Rebuild
                | Operation::Recover
        )
    {
        return Err("unsupported");
    }
    let prev = bridge.plan.lock().map_err(|_| "busy")?.take();
    if matches!(
        operation,
        Operation::Review { .. } | Operation::Confirm { .. }
    ) {
        session.ticket = Some(
            prev.filter(|p| p.epoch == epoch && p.revision == revision)
                .ok_or("stale")?
                .ticket,
        );
    }
    if let Some(t) = &session.ticket {
        session.siblings = t.siblings;
    }
    let (stop, rx) = oneshot::channel();
    *bridge.running.lock().map_err(|_| "busy")? = Some(Running {
        id: request,
        stop,
        check: None,
    });
    let mut observer = Observer {
        channel,
        count: 0,
        running: bridge.running.clone(),
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(async move {
            let mut outcome = transfer::Outcome::default();
            let commit = matches!(operation, Operation::Confirm { .. });
            let result = transfer::cancellable(
                async {
                    match operation {
                        Operation::Preview { .. } if !allowed => session.readonly().await,
                        Operation::Preview { images } => {
                            session.siblings = images;
                            let mut v = session.preview().await?;
                            // The WebView only needs pending paths, never backup IDs,
                            // file identities or the server's HTTP validators.
                            if let Some(targets) =
                                v["resume"].get_mut("targets").and_then(Value::as_array_mut)
                            {
                                for item in targets {
                                    *item = json!({"path":item["path"]});
                                }
                            }
                            v["writable"] = json!(true);
                            v["compatible"] = json!(mode == Mode::Compatible);
                            Ok(v)
                        }
                        Operation::Review { token, choices } => {
                            session.review(token, choices).await
                        }
                        Operation::Confirm { token, approval } => {
                            session
                                .run(token, approval, &mut observer, &mut outcome)
                                .await?;
                            Ok(Value::Null)
                        }
                        Operation::Recover => session.recover().await,
                        Operation::Rebuild => session.rebuild(),
                        Operation::Export { note } => session.export_local(&note),
                        _ => Err("stale"),
                    }
                },
                rx,
            )
            .await;
            let value = if commit {
                let (last, pending) = session.status()?;
                outcome.error = match result.err() {
                    Some("remaining") => None,
                    _ if pending => Some("unknown-result"),
                    other => other,
                };
                let mut value = json!(outcome);
                value["last_success"] = json!(last);
                if let Some(code) = outcome.error {
                    value["advice"] = json!(transfer::advice(code));
                }
                value
            } else {
                result?
            };
            Ok((value, session.ticket))
        })
    })
    .await;
    bridge.running.lock().map_err(|_| "busy")?.take();
    let (value, ticket) = match result.map_err(|_| "local")? {
        Err(e @ ("unsafe" | "weak" | "auth" | "denied")) => {
            bridge.reset();
            return Err(e);
        }
        other => other?,
    };
    if matches!(
        value["error"].as_str(),
        Some("unsafe" | "weak" | "auth" | "denied")
    ) {
        bridge.reset();
    }
    if let Some(ticket) = ticket {
        let slot = bridge.plan.clone();
        *slot.lock().map_err(|_| "busy")? = Some(Plan {
            epoch,
            revision,
            id: request,
            ticket,
        });
        tokio::spawn(async move {
            tokio::time::sleep(TTL).await;
            if let Ok(mut pending) = slot.lock() {
                if pending.as_ref().is_some_and(|p| p.id == request) {
                    *pending = None;
                }
            }
        });
    }
    Ok(value)
}
