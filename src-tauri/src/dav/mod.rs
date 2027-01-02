//! Explicit account checks and previews. The separate workspace module handles confirmed transfers. Configuration is local to the pinned root.
//! No command accepts a password, credential key, request headers or file path.
pub(super) mod credentials;
#[path = "../git/settings.rs"]
pub mod git_settings;
mod http;
mod listing;
mod probe;
#[cfg(test)]
mod reading_tests;
mod remote;
pub mod s3;
#[cfg(test)]
mod tests;
mod transfer;
#[cfg(test)]
mod transfer_lab;
pub mod workspace;
use super::{vault, Books, Id};
use credentials::{Store, Windows};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;
type Secret = Zeroizing<String>;
type Result<T> = std::result::Result<T, &'static str>;
const TTL: Duration = Duration::from_secs(120);

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    service: String,
    directory: String,
    account: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    draft: Draft,
    id: String,
    credential: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    binding: Option<Binding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    git: Option<git_settings::Binding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    s3: Option<s3::settings::Binding>,
    retired: Vec<String>,
}
#[derive(Serialize)]
pub struct Status {
    git: bool,
    s3: bool,
    read_only: bool,
    draft: Option<Draft>,
    revision: Option<String>,
    cleanup: bool,
    ticket: Option<String>,
}
impl Config {
    fn status(&self) -> Status {
        Status {
            git: self.git.is_some(),
            s3: self.s3.is_some(),
            read_only: false,
            draft: self.binding.as_ref().map(|b| b.draft.clone()),
            revision: self
                .binding
                .as_ref()
                .map(|b| b.credential.clone())
                .or_else(|| self.s3.as_ref().map(|b| b.revision.to_string())),
            cleanup: !self.retired.is_empty(),
            ticket: None,
        }
    }
}
struct Pending {
    epoch: String,
    request: String,
    ticket: String,
    draft: Draft,
    secret: Secret,
    at: Instant,
    revision: Option<String>,
}
#[derive(Default)]
struct Session {
    request: Option<String>,
    pending: Option<Pending>,
}
#[derive(Default)]
pub(super) struct Gate {
    state: Arc<Mutex<Session>>,
    git: Arc<Mutex<git_settings::Session>>,
    s3: Arc<Mutex<s3::settings::Session>>,
    workspace: workspace::Bridge,
    running: tokio::sync::Mutex<()>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Status {},
    Test { draft: Draft, request: String },
    Recheck { revision: String, request: String },
    Discard { request: String },
    Save { ticket: String },
    Disconnect { revision: String, remove: bool },
    Cleanup {},
}
pub(super) fn hash(bytes: impl AsRef<[u8]>) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for b in Sha256::digest(bytes.as_ref()) {
        write!(out, "{b:02x}").unwrap();
    }
    out
}
fn slot(draft: &Draft, credential: &str) -> String {
    hash(serde_json::to_vec(&(draft, credential)).expect("strings serialize"))
}
struct Profile {
    dir: PathBuf,
    scope: String,
}
impl Profile {
    fn new(dir: PathBuf, key: &str, identity: &Id, path: &std::path::Path) -> Result<Self> {
        let scope = hash(serde_json::to_vec(&(key, identity, path)).map_err(|_| "local")?);
        Ok(Self { dir, scope })
    }
    fn file(&self) -> PathBuf {
        self.dir.join(format!("dav-v1-{}.json", self.scope))
    }
    fn key(&self, id: &str) -> String {
        let backend = if id.starts_with("s3-") {
            "S3"
        } else if id.starts_with("git-") {
            "Git"
        } else {
            "WebDAV"
        };
        format!("Oh-My-Vditor/{backend}/{}/{}", self.scope, id)
    }
    fn lock(&self) -> Result<File> {
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.dir.join(format!("dav-v1-{}.lock", self.scope)))
            .map_err(|_| "local")?;
        lock.try_lock().map_err(|_| "busy")?;
        Ok(lock)
    }
    fn load(&self) -> Result<Config> {
        if !self.file().try_exists().map_err(|_| "local")? {
            return Ok(Config::default());
        }
        let cfg: Config = vault::load(&self.file()).map_err(|_| "local")?;
        if cfg
            .retired
            .iter()
            .map(|id| {
                id.strip_prefix("git-")
                    .or_else(|| id.strip_prefix("s3-"))
                    .unwrap_or(id)
            })
            .any(|id| id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err("local");
        }
        if let Some(s3) = &cfg.s3 {
            if cfg.binding.is_some()
                || cfg.git.is_some()
                || !s3.valid()
                || cfg.retired.contains(&s3.slot())
            {
                return Err("local");
            }
        }
        if let Some(git) = &cfg.git {
            if cfg.binding.is_some() || !git.valid(&self.scope) || cfg.retired.contains(&git.slot())
            {
                return Err("local");
            }
        }
        if let Some(b) = &cfg.binding {
            if Uuid::parse_str(&b.credential).is_err()
                || Uuid::parse_str(&b.id).is_err()
                || cfg.retired.contains(&slot(&b.draft, &b.credential))
                || b.draft.normalize()?.0 != b.draft
            {
                return Err("local");
            }
        }
        Ok(cfg)
    }
    fn write(&self, cfg: &Config) -> Result<()> {
        vault::store(&self.file(), cfg).map_err(|_| "local")
    }
    fn cleanup(&self, cfg: &mut Config, store: &impl Store) -> Result<()> {
        cfg.retired
            .retain(|id| store.remove(&self.key(id)).is_err());
        self.write(cfg)
    }
    fn commit(
        &self,
        mut cfg: Config,
        candidate: Option<Pending>,
        remove: bool,
        store: &impl Store,
    ) -> Result<Status> {
        if cfg.git.is_some() || cfg.s3.is_some() {
            return Err("backend");
        }
        if let Some(old) = &cfg.binding {
            if candidate.as_ref().is_none_or(|p| p.draft != old.draft) {
                transfer::can_leave(&self.dir.join(format!("dav-{}-{}", self.scope, old.id)))?;
            }
        }
        let old = cfg.binding.clone();
        let mut next = None;
        if let Some(p) = candidate {
            if p.at.elapsed() >= TTL || p.revision != cfg.status().revision {
                return Err("stale");
            }
            let id = old
                .as_ref()
                .filter(|b| b.draft == p.draft)
                .map(|b| b.id.clone())
                .unwrap_or_else(super::token);
            let credential = super::token();
            let name = slot(&p.draft, &credential);
            let key = self.key(&name);
            // Journal the new key before writing it. On failure the old binding is
            // still active and any orphan key remains visible for explicit cleanup.
            cfg.retired.push(name);
            self.write(&cfg)?;
            let install = store.write(&key, &p.secret).and_then(|_| store.read(&key));
            if !matches!(install,Ok(ref value) if *value==p.secret) {
                if store.remove(&key).is_ok() {
                    cfg.retired.pop();
                    self.write(&cfg)?;
                }
                return Err("credentials");
            }
            cfg.retired.pop();
            next = Some(Binding {
                draft: p.draft,
                id,
                credential,
            });
        }
        if let Some(b) = &old {
            cfg.retired.push(slot(&b.draft, &b.credential));
        }
        cfg.binding = next;
        self.write(&cfg)?;
        // Removing a current key never implicitly purges other retained keys.
        if let Some(b) = old.filter(|_| remove) {
            if store
                .remove(&self.key(&slot(&b.draft, &b.credential)))
                .is_ok()
            {
                cfg.retired.pop();
                self.write(&cfg)?;
            }
        }
        Ok(cfg.status())
    }
}

fn with_profile<T>(
    books: &Books,
    epoch: &str,
    f: impl FnOnce(&Profile, Config) -> Result<T>,
) -> Result<T> {
    let (profile, _root, _lock) = locked_profile(books, epoch)?;
    f(&profile, profile.load()?)
}

fn locked_profile(books: &Books, epoch: &str) -> Result<(Profile, super::sync::scope::Root, File)> {
    let data = books.lock().map_err(|_| "local")?;
    let entry = &data.current(epoch).map_err(|_| "stale")?.entry;
    if data.scanning.is_some() {
        return Err("busy");
    }
    let _pin = entry.pin().map_err(|_| "stale")?;
    let profile = Profile::new(
        data.file.parent().ok_or("local")?.into(),
        &entry.key,
        &entry.identity,
        &entry.path,
    )?;
    let _lock = profile.lock()?;
    Ok((
        profile,
        super::sync::scope::Root {
            path: entry.path.clone(),
            id: entry.identity.clone(),
        },
        _lock,
    ))
}
impl Gate {
    pub(super) fn workspace_change(
        &self,
    ) -> std::result::Result<tokio::sync::MutexGuard<'_, ()>, String> {
        let lock = self
            .running
            .try_lock()
            .map_err(|_| "正在检查连接或同步，请稍后切换工作区".to_string())?;
        self.workspace.reset();
        *self.s3.lock().map_err(|_| "S3 服务不可用")? = Default::default();
        *self.git.lock().map_err(|_| "Git 服务不可用")? = git_settings::Session::default();
        *self.state.lock().map_err(|_| "凭据服务不可用")? = Session::default();
        Ok(lock)
    }
    fn discard(&self, request: &str) -> Result<()> {
        let mut state = self.state.lock().map_err(|_| "busy")?;
        if state.request.as_deref() == Some(request) {
            *state = Session::default()
        }
        Ok(())
    }
    fn finish(&self, books: &Books, p: Pending, save: bool) -> Result<Status> {
        let mut state = self.state.lock().map_err(|_| "busy")?;
        if state.request.as_ref() != Some(&p.request) {
            return Err("stale");
        }
        let mut status = with_profile(books, &p.epoch, |_, cfg| Ok(cfg.status()))?;
        if p.revision != status.revision {
            return Err("stale");
        }
        if save {
            status.ticket = Some(p.ticket.clone());
            let shared = self.state.clone();
            let ticket = p.ticket.clone();
            state.pending = Some(p);
            tokio::spawn(async move {
                tokio::time::sleep(TTL).await;
                if let Ok(mut s) = shared.lock() {
                    if s.pending.as_ref().is_some_and(|p| p.ticket == ticket) {
                        *s = Session::default()
                    }
                }
            });
        }
        Ok(status)
    }
}
#[tauri::command]
pub async fn webdav_settings(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    epoch: String,
    command: Command,
) -> Result<Status> {
    let gate = &books.1;
    match command {
        Command::Status {} => return with_profile(&books, &epoch, |_, cfg| Ok(cfg.status())),
        Command::Discard { request } => {
            gate.discard(&request)?;
            return with_profile(&books, &epoch, |_, cfg| Ok(cfg.status()));
        }
        _ => (),
    }
    let _run = gate.running.try_lock().map_err(|_| "busy")?;
    let (draft, request, old) = match command {
        Command::Test { draft, request } => (draft, request, None),
        Command::Recheck { revision, request } => {
            let (binding, secret) = with_profile(&books, &epoch, |profile, cfg| {
                let b = cfg
                    .binding
                    .filter(|b| b.credential == revision)
                    .ok_or("stale")?;
                let value = Windows.read(&profile.key(&slot(&b.draft, &b.credential)))?;
                Ok((b.draft, value))
            })?;
            (binding, request, Some((revision, secret)))
        }
        Command::Save { ticket } => {
            *gate.s3.lock().map_err(|_| "busy")? = Default::default();
            gate.workspace.reset();
            let p = gate
                .state
                .lock()
                .map_err(|_| "busy")?
                .pending
                .take()
                .filter(|p| p.epoch == epoch && p.ticket == ticket)
                .ok_or("stale")?;
            return with_profile(&books, &epoch, |profile, cfg| {
                *gate.git.lock().map_err(|_| "busy")? = git_settings::Session::default();
                profile.commit(cfg, Some(p), true, &Windows)
            });
        }
        Command::Disconnect { revision, remove } => {
            gate.workspace.reset();
            *gate.state.lock().map_err(|_| "busy")? = Session::default();
            return with_profile(&books, &epoch, |profile, cfg| {
                if cfg.status().revision != Some(revision) {
                    return Err("stale");
                }
                profile.commit(cfg, None, remove, &Windows)
            });
        }
        Command::Cleanup {} => {
            return with_profile(&books, &epoch, |profile, mut cfg| {
                profile.cleanup(&mut cfg, &Windows)?;
                Ok(cfg.status())
            })
        }
        _ => return Err("stale"),
    };
    let (draft, url) = draft.normalize()?;
    let revision = with_profile(&books, &epoch, |_, cfg| {
        if cfg.git.is_some() || cfg.s3.is_some() {
            Err("backend")
        } else {
            Ok(cfg.status().revision)
        }
    })?;
    *gate.state.lock().map_err(|_| "busy")? = Session {
        request: Some(request.clone()),
        pending: None,
    };
    let save = old.is_none();
    let secret = match old {
        Some((id, value)) if Some(&id) == revision.as_ref() => value,
        Some(_) => return Err("stale"),
        None => {
            let owner = window.hwnd().map_err(|_| "credentials")?.0 as isize;
            let address = url.to_string();
            let account = draft.account.clone();
            tauri::async_runtime::spawn_blocking(move || {
                credentials::prompt(owner, &account, &address)
            })
            .await
            .map_err(|_| "credentials")??
        }
    };
    if gate.state.lock().map_err(|_| "busy")?.request.as_ref() != Some(&request)
        || with_profile(&books, &epoch, |_, cfg| Ok(cfg.status().revision))? != revision
    {
        return Err("stale");
    }
    let access = http::check(&http::system()?, url, &draft.account, &secret).await?;
    let mut status = gate.finish(
        &books,
        Pending {
            epoch,
            request,
            ticket: super::token(),
            draft,
            secret,
            at: Instant::now(),
            revision,
        },
        save,
    )?;
    status.read_only = access == http::Access::ReadOnly;
    Ok(status)
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Inspection {
    Preview(remote::Preview),
    Probe(probe::Report),
    Blocked { code: &'static str, path: String },
}

#[tauri::command]
pub async fn webdav_inspect(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    epoch: String,
    revision: String,
    probe: bool,
) -> Result<Inspection> {
    use super::sync::manifest::{Manifest, Paths};
    let _run = books.1.running.try_lock().map_err(|_| "busy")?;
    let (profile, root, _lock) = locked_profile(&books, &epoch)?;
    let binding = profile
        .load()?
        .binding
        .filter(|b| b.credential == revision)
        .ok_or("stale")?;
    let (_, url) = binding.draft.normalize()?;
    let password = Windows.read(&profile.key(&slot(&binding.draft, &revision)))?;
    let peer = remote::Remote {
        s3: None,
        client: http::system()?,
        root: url,
        account: binding.draft.account,
        password,
    };
    let _pin = root.pin()?;
    if probe {
        use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
        let choice=AsyncMessageDialog::new().set_parent(&window)
            .set_title("WebDAV · 检查写入能力")
            .set_description(format!("将在 {} 下新建随机测试目录，创建、替换并删除一个虚构文件。保留空目录，异常时可能留下测试文件。不会上传笔记。继续吗？",peer.root))
            .set_buttons(MessageButtons::YesNo).show().await;
        books.1.workspace.reset();
        let report = peer.probe(choice == MessageDialogResult::Yes).await;
        if report.failure.is_none() {
            books.1.workspace.authorize(&peer, &revision)?;
        }
        return Ok(Inspection::Probe(report));
    }
    // Settings compares the two current inventories without using or advancing a checkpoint.
    let local = tauri::async_runtime::spawn_blocking(move || {
        Manifest::scan(&root, &Paths::new(), &Paths::new())
    })
    .await
    .map_err(|_| "local")??;
    let mut path = String::new();
    Ok(
        match peer.preview(&local, &Default::default(), &mut path).await {
            Ok(data) => Inspection::Preview(data),
            Err(code) => Inspection::Blocked { code, path },
        },
    )
}
