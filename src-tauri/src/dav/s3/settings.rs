use super::*;
use crate::library::dav::{
    credentials::{self, Store, Windows},
    locked_profile, transfer, with_profile, Books, Config, Profile, TTL,
};
use std::time::Instant;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::library::dav) struct Binding {
    target: Target,
    identity: String,
    pub(in crate::library::dav) revision: Uuid,
    pub(in crate::library::dav) id: Uuid,
}
impl Binding {
    pub(in crate::library::dav) fn slot(&self) -> String {
        format!("s3-{}", hash(serde_json::to_vec(self).expect("binding")))
    }
    pub(in crate::library::dav) fn valid(&self) -> bool {
        self.target.url().is_ok()
            && self.identity.len() == 64
            && self.identity.bytes().all(|b| b.is_ascii_hexdigit())
    }
    fn admitted(&self) -> bool {
        option_env!("OMV_VERIFIED_S3_TARGET_SHA256") == Some(self.target.fingerprint().as_str())
    }
    pub(in crate::library::dav) fn peer(
        &self,
        profile: &Profile,
        offline: bool,
    ) -> Result<remote::Remote> {
        let login = if offline {
            Secret::default()
        } else {
            let value = Windows.read(&profile.key(&self.slot()))?;
            if hash(value.split_once('\n').ok_or("credentials")?.0) != self.identity {
                return Err("credentials");
            }
            value
        };
        Ok(remote::Remote {
            client: http::system()?,
            root: self.target.root()?,
            account: format!("{}:{}", self.target.fingerprint(), self.identity),
            password: Secret::default(),
            s3: Some(Bucket {
                target: self.target.clone(),
                login,
                mode: Mode::ReadOnly,
            }),
        })
    }
}
struct Candidate {
    epoch: String,
    revision: Option<Uuid>,
    ticket: Uuid,
    at: Instant,
    target: Target,
    login: Secret,
}
#[derive(Default)]
pub(in crate::library::dav) struct Session {
    request: Option<Uuid>,
    pending: Option<Candidate>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Status {},
    Test {
        target: Target,
        request: Uuid,
        access_key_id: credentials::Input,
        secret: credentials::Input,
    },
    Discard {
        request: Uuid,
    },
    Save {
        ticket: Uuid,
    },
    Disconnect {
        revision: Uuid,
    },
    EnableCompatible {
        revision: Uuid,
    },
    ReadOnly {
        revision: Uuid,
    },
    Probe {
        revision: Uuid,
    },
}
#[derive(Serialize)]
pub struct Status {
    target: Option<Target>,
    identity: Option<String>,
    revision: Option<Uuid>,
    ticket: Option<Uuid>,
    admitted: bool,
    cleanup: bool,
}
fn status(cfg: &Config) -> Status {
    let b = cfg.s3.as_ref();
    Status {
        target: b.map(|b| b.target.clone()),
        identity: b.map(|b| b.identity[..10].to_owned()),
        revision: b.map(|b| b.revision),
        ticket: None,
        admitted: b.is_some_and(Binding::admitted),
        cleanup: !cfg.retired.is_empty(),
    }
}
fn check(cfg: &Config, revision: Option<Uuid>) -> Result<()> {
    if cfg.binding.is_some() || cfg.git.is_some() {
        return Err("backend");
    }
    if cfg.s3.as_ref().map(|b| b.revision) != revision {
        return Err("stale");
    }
    Ok(())
}

fn commit(
    profile: &Profile,
    mut cfg: Config,
    revision: Option<Uuid>,
    candidate: Option<Candidate>,
    store: &impl Store,
) -> Result<Status> {
    check(&cfg, revision)?;
    let old = cfg.s3.clone();
    let mut next = None;
    if let Some(c) = candidate {
        if c.at.elapsed() >= TTL || c.revision != revision {
            return Err("stale");
        }
        let identity = hash(c.login.split_once('\n').ok_or("credentials")?.0);
        let prior = old
            .as_ref()
            .filter(|b| b.target == c.target && b.identity == identity);
        if old.is_some() && prior.is_none() {
            return Err("disconnect");
        }
        let b = Binding {
            target: c.target,
            identity,
            revision: Uuid::new_v4(),
            id: prior.map_or_else(Uuid::new_v4, |b| b.id),
        };
        let slot = b.slot();
        let key = profile.key(&slot);
        cfg.retired.push(slot);
        profile.write(&cfg)?;
        store.write(&key, &c.login)?;
        if store.read(&key)? != c.login {
            return Err("credentials");
        }
        cfg.retired.pop();
        next = Some(b);
    } else if let Some(b) = &old {
        transfer::can_leave(&profile.dir.join(format!("s3-{}-{}", profile.scope, b.id)))?;
    }
    cfg.s3 = next;
    if let Some(b) = &old {
        cfg.retired.push(b.slot())
    }
    profile.write(&cfg)?;
    if let Some(b) = old {
        if store.remove(&profile.key(&b.slot())).is_ok() {
            cfg.retired.pop();
            profile.write(&cfg)?;
        }
    }
    Ok(status(&cfg))
}
fn login(id: credentials::Input, key: credentials::Input) -> Result<Secret> {
    let id = id.take().map_err(|_| "account")?;
    if id.starts_with("ASIA") {
        return Err("temporary");
    }
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err("account");
    }
    let key = key.take()?;
    if !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("secret");
    }
    let mut pair = Secret::new(String::with_capacity(id.len() + 1 + key.len()));
    pair.push_str(&id);
    pair.push('\n');
    pair.push_str(&key);
    Ok(pair)
}
#[tauri::command]
pub async fn s3_settings(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    epoch: String,
    command: Command,
) -> Result<Status> {
    if window.label() != "main" {
        return Err("denied");
    }
    #[cfg(test)]
    if crate::oss_fixture() {
        match &command {
            Command::Status {} => {
                window
                    .set_title(if crate::oss_write_fixture() {
                        "Oh-My-Vditor · OSS 读写验收"
                    } else {
                        "Oh-My-Vditor · OSS 只读验证"
                    })
                    .map_err(|_| "oss")?;
            }
            Command::Discard { .. } => (),
            Command::Test { target, .. }
                if target.virtual_host && target.oss_region().is_some() => {}
            _ => return Err("oss"),
        }
    }
    let gate = &books.1;
    let session = || gate.s3.lock().map_err(|_| "busy");
    let current = || with_profile(&books, &epoch, |_, cfg| Ok(status(&cfg)));
    match command {
        Command::Status {} => return current(),
        Command::Discard { request } => {
            let mut state = session()?;
            if state.request == Some(request) {
                *state = Session::default()
            }
            drop(state);
            return current();
        }
        _ => (),
    }
    let _run = gate.running.try_lock().map_err(|_| "busy")?;
    gate.workspace.reset();
    let (profile, _root, _lock) = locked_profile(&books, &epoch)?;
    let cfg = profile.load()?;
    let mut state = status(&cfg);
    match command {
        Command::Save { ticket } => {
            let c = session()?
                .pending
                .take()
                .filter(|c| c.epoch == epoch && c.ticket == ticket)
                .ok_or("stale")?;
            *gate.state.lock().map_err(|_| "busy")? = Default::default();
            *gate.git.lock().map_err(|_| "busy")? = Default::default();
            commit(&profile, cfg, c.revision, Some(c), &Windows)
        }
        Command::Disconnect { revision } => {
            *session()? = Default::default();
            commit(&profile, cfg, Some(revision), None, &Windows)
        }
        Command::Test {
            target,
            request,
            access_key_id,
            secret,
        } => {
            check(&cfg, state.revision)?;
            target.url()?;
            if state.target.as_ref().is_some_and(|t| t != &target) {
                return Err("disconnect");
            }
            *session()? = Session {
                request: Some(request),
                pending: None,
            };
            let login = login(access_key_id, secret)?;
            if cfg.s3.as_ref().is_some_and(|b| {
                Some(b.identity.clone()) != login.split_once('\n').map(|p| hash(p.0))
            }) {
                return Err("disconnect");
            }
            let bucket = Bucket {
                target,
                login,
                mode: Mode::ReadOnly,
            };
            #[cfg(test)]
            if crate::oss_write_fixture() {
                oss_fixture::confirm(Some(&window), bucket, &http::system()?).await?;
                return Ok(state);
            }
            let inventory = bucket.inventory(&http::system()?).await;
            #[cfg(test)]
            if crate::oss_fixture() {
                // Never issue a binding ticket, even if the UI asks for one.
                println!(
                    "OSS result {}",
                    inventory.as_ref().err().copied().unwrap_or("success")
                );
                inventory?;
                return Ok(state);
            }
            inventory?;
            let mut active = session()?;
            if active.request != Some(request) {
                return Err("cancelled");
            }
            let ticket = Uuid::new_v4();
            active.pending = Some(Candidate {
                epoch,
                revision: state.revision,
                ticket,
                at: Instant::now(),
                target: bucket.target,
                login: bucket.login,
            });
            state.ticket = Some(ticket);
            let shared = gate.s3.clone();
            tokio::spawn(async move {
                tokio::time::sleep(TTL).await;
                if let Ok(mut s) = shared.lock() {
                    if s.pending.as_ref().is_some_and(|c| c.ticket == ticket) {
                        *s = Default::default()
                    }
                }
            });
            Ok(state)
        }
        Command::ReadOnly { revision } => {
            // The gate reset above invalidates grants and any preview for this workspace.
            check(&cfg, Some(revision))?;
            Ok(state)
        }
        Command::EnableCompatible { revision } => {
            use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
            let b = cfg.s3.filter(|b| b.revision == revision).ok_or("stale")?;
            if b.admitted() {
                return Err("unsupported");
            }
            let peer = b.peer(&profile, false)?;
            let choice = AsyncMessageDialog::new().set_parent(&window)
                .set_title("S3 · 启用兼容同步")
                .set_description(format!("仅对本次会话中的以下目标启用读写：
{}

应用会在写入前复核并备份原内容，但服务端不保证条件写入。最后一次复核后，其他设备的新修改仍可能被覆盖或删除。请错开同步，并保留独立备份。

启用后仍需逐次预览和确认。是否继续？", peer.root))
                .set_buttons(MessageButtons::YesNo).show().await;
            if choice != MessageDialogResult::Yes {
                return Err("cancelled");
            }
            gate.workspace
                .authorize_s3(&peer, revision, Mode::Compatible)?;
            Ok(state)
        }
        Command::Probe { revision } => {
            use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
            let b = cfg.s3.filter(|b| b.revision == revision).ok_or("stale")?;
            if !b.admitted() {
                return Err("unsupported");
            }
            let peer = b.peer(&profile, false)?;
            let choice=AsyncMessageDialog::new().set_parent(&window).set_title("S3 · 检查写入能力")
                .set_description(format!("在 {} 下创建、替换并删除一个随机 .omv-probe- 对象。失败时可能留存测试对象。继续吗？",peer.root))
                .set_buttons(MessageButtons::YesNo).show().await;
            if choice != MessageDialogResult::Yes {
                return Err("cancelled");
            }
            peer.s3.as_ref().ok_or("stale")?.probe(&peer.client).await?;
            gate.workspace
                .authorize_s3(&peer, revision, Mode::Conditional)?;
            Ok(state)
        }
        _ => Err("stale"),
    }
}
