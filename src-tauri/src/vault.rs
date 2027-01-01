//! Private recovery data. IPC accepts opaque identifiers only. Document paths
//! enter the catalog through the native picker or a validated workspace node.
use crate::{
    images,
    storage::{self, Id},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn token() -> String {
    Uuid::new_v4().to_string()
}
pub(crate) fn digest(text: &str) -> String {
    use base64::prelude::*;
    BASE64_STANDARD.encode(Sha256::digest(text.as_bytes()))
}
pub(crate) fn store(path: &Path, data: &impl Serialize) -> Result<()> {
    write_atomic(path, |out| {
        serde_json::to_writer(out, data).map_err(|e| e.to_string())
    })
}
pub(crate) fn write_atomic(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> Result<()>,
) -> Result<()> {
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|e| e.to_string())?;
    write(tmp.as_file_mut())?;
    tmp.flush()
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
pub(crate) fn load<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let data = fs::read(path).map_err(|e| e.to_string())?;
    serde_json::from_slice(&data).map_err(|e| e.to_string())
}

#[derive(Clone, Serialize, Deserialize)]
struct Location {
    key: String,
    path: PathBuf,
    parent: Id,
    identity: Id,
}
impl Location {
    fn name(&self) -> String {
        self.path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    }
    fn check(&self) -> Result<storage::Parent> {
        let parent = storage::guard(&self.path)?;
        if self.parent != parent.id {
            return Err("父目录已改变，请重新打开".into());
        }
        Ok(parent)
    }
}
struct Binding {
    loc: Location,
    base: String,
}
#[derive(Serialize, Deserialize)]
struct Pending {
    old: Id,
    next: Id,
    checksum: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Tab {
    key: String,
    mode: String,
    scroll: f64,
    #[serde(default)]
    source_scroll: f64,
    pinned: bool,
    active: bool,
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Catalog {
    recent: Vec<Location>,
    tabs: Vec<Tab>,
}
#[derive(Serialize)]
pub struct Document {
    pub key: String,
    pub handle: String,
    pub name: String,
    pub text: String,
    images: HashMap<String, String>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Snapshot {
    pub key: String,
    // Sessions get separate checkpoint IDs so deferring recovery cannot let
    // subsequent edits to the same file overwrite a pending draft.
    document: Option<String>,
    name: String,
    time: u64,
    pub text: String,
    base: String,
    review: bool,
    checksum: String,
}
impl Snapshot {
    fn new(key: &str, name: String, text: &str, base: &str, review: bool) -> Self {
        Self {
            key: key.into(),
            document: None,
            name,
            time: now(),
            text: text.into(),
            base: digest(base),
            review,
            checksum: digest(text),
        }
    }
}
#[derive(Serialize)]
pub(crate) struct Recent {
    pub(crate) key: String,
    name: String,
    folder: String,
}
#[derive(Serialize)]
pub struct Library {
    pub(crate) recent: Vec<Recent>,
    tabs: Vec<Tab>,
    drafts: Vec<Snapshot>,
    warnings: Vec<String>,
    bytes: u64,
    folder: String,
}
pub struct Vault {
    dir: PathBuf,
    catalog: Catalog,
    open: HashMap<String, Binding>,
    scoped: Option<storage::Parent>,
    _lock: fs::File,
}
impl Vault {
    pub fn new(dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let lock = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("session.lock"))
            .map_err(|e| e.to_string())?;
        lock.try_lock()
            .map_err(|_| "本地恢复目录正在使用，请先关闭其他窗口")?;
        let index = dir.join("catalog.json");
        let catalog = if index.exists() {
            load(&index).map_err(|_| "最近记录损坏，请备份恢复目录后移走 catalog.json 再启动")?
        } else {
            Catalog::default()
        };
        Ok(Self {
            dir,
            catalog,
            open: HashMap::new(),
            scoped: None,
            _lock: lock,
        })
    }
    fn catalog(&mut self, next: Catalog) -> Result<()> {
        store(&self.dir.join("catalog.json"), &next)?;
        self.catalog = next;
        Ok(())
    }
    fn remember(&mut self, loc: &Location) -> Result<()> {
        let mut next = self.catalog.clone();
        next.recent
            .retain(|r| r.key != loc.key && r.path != loc.path && r.identity != loc.identity);
        next.recent.insert(0, loc.clone());
        self.catalog(next)
    }
    pub fn open_path(&mut self, path: &Path) -> Result<Document> {
        let parent = storage::guard(path)?;
        let (identity, text) = storage::read(path)?;
        let path = path.canonicalize().map_err(|e| e.to_string())?;
        let found = self.open.iter().find(|(_, b)| {
            b.loc.identity == identity && b.loc.path == path && b.loc.parent == parent.id
        });
        if let Some((handle, b)) = found {
            return Ok(Document {
                key: b.loc.key.clone(),
                handle: handle.clone(),
                name: b.loc.name(),
                text: b.base.clone(),
                images: images::previews(&path, &b.base),
            });
        }
        let key = self
            .catalog
            .recent
            .iter()
            .find(|r| r.identity == identity && r.parent == parent.id && r.path == path)
            .map(|r| r.key.clone())
            .unwrap_or_else(token);
        let loc = Location {
            key,
            path,
            parent: parent.id.clone(),
            identity,
        };
        self.bind(loc, text)
    }
    fn bind(&mut self, loc: Location, text: String) -> Result<Document> {
        self.remember(&loc)?;
        let handle = token();
        let file = Document {
            key: loc.key.clone(),
            handle: handle.clone(),
            name: loc.name(),
            text: text.clone(),
            images: if self.scoped.is_some() {
                HashMap::new()
            } else {
                images::previews(&loc.path, &text)
            },
        };
        self.open.insert(handle, Binding { loc, base: text });
        Ok(file)
    }
    pub fn reopen(&mut self, key: &str) -> Result<Document> {
        let mut loc = self
            .catalog
            .recent
            .iter()
            .find(|r| r.key == key)
            .ok_or("请重新选取文件")?
            .clone();
        let _guard = loc.check()?;
        let (id, text) = storage::read(&loc.path)?;
        if id != loc.identity {
            // A crash after the NTFS commit but before catalog persistence
            // can leave the old identity in the catalog. Accept only the
            // exact replacement previously staged by this application.
            let record = self.path("pending", key)?;
            let receipt = load::<Pending>(&record).ok();
            if !receipt.is_some_and(|p| {
                p.old == loc.identity && p.next == id && p.checksum == digest(&text)
            }) {
                return Err("文件身份已变化，请通过打开文件重新选择".into());
            }
            loc.identity = id;
            self.remember(&loc)?;
            let _ = fs::remove_file(record);
        }
        if self.open.values().any(|b| b.loc.key == key) {
            return self.open_path(&loc.path);
        }
        self.bind(loc, text)
    }
    fn binding(&self, handle: &str) -> Result<&Binding> {
        self.open
            .get(handle)
            .ok_or("文档授权已失效，请重新打开".into())
    }
    pub fn release(&mut self, handle: &str) {
        self.open.remove(handle);
    }
    pub fn external(&self, handle: &str) -> Result<String> {
        let b = self.binding(handle)?;
        let _guard = b.loc.check()?;
        if self.scoped.is_some() {
            return Ok(storage::read_checked(&b.loc.path, Some(&b.loc.identity))?.1);
        }
        let (id, text) = storage::read(&b.loc.path)?;
        if id != b.loc.identity {
            return Err("文件已被替换，请另存后重新打开".into());
        }
        Ok(text)
    }
    pub fn reload(&mut self, handle: &str, expected: &str) -> Result<Document> {
        let text = self.external(handle)?;
        if text != expected {
            return Err("磁盘内容再次改变，请重新比较".into());
        }
        let b = self.open.get_mut(handle).unwrap();
        b.base = text.clone();
        Ok(Document {
            key: b.loc.key.clone(),
            handle: handle.into(),
            name: b.loc.name(),
            images: if self.scoped.is_some() {
                HashMap::new()
            } else {
                images::previews(&b.loc.path, &text)
            },
            text,
        })
    }
    pub fn save(&mut self, handle: &str, text: &str) -> Result<()> {
        let b = self.binding(handle)?;
        if b.base == text {
            return Ok(());
        }
        let mut loc = b.loc.clone();
        let _guard = loc.check()?;
        let (id, current) = if self.scoped.is_some() {
            // Read only the bound identity or the replacement identified by
            // our own pending NTFS commit. Recheck the receipt below.
            storage::read_checked(&loc.path, Some(&loc.identity)).or_else(|error| {
                let pending = load::<Pending>(&self.path("pending", &loc.key)?).ok();
                match pending {
                    Some(p) if p.old == loc.identity => {
                        storage::read_checked(&loc.path, Some(&p.next))
                    }
                    _ => Err(error),
                }
            })?
        } else {
            storage::read(&loc.path)?
        };
        if id != loc.identity {
            // A post-commit metadata failure can leave a live handle on the old
            // identity. A retry may acknowledge only our exact staged version.
            let receipt = load::<Pending>(&self.path("pending", &loc.key)?).ok();
            if current != text
                || !receipt.is_some_and(|p| {
                    p.old == loc.identity && p.next == id && p.checksum == digest(&current)
                })
            {
                return Err("文件已被替换，请另存后重新打开".into());
            }
            loc.identity = id;
        }
        if current != text {
            if current != b.base {
                return Err("文件已在外部修改，请比较后再保存".into());
            }
            let snapshot = Snapshot::new(&loc.key, loc.name(), &b.base, &b.base, false);
            let mut history = self.history(&loc.key)?;
            if history.first().is_none_or(|s| s.text != snapshot.text) {
                history.insert(0, snapshot);
                self.put("history", &loc.key, &history)
                    .map_err(|e| format!("历史备份失败，已暂停写入（{e}）"))?;
            }
            loc.identity =
                storage::replace(&loc.path, &loc.identity, &current, text, |step, next| {
                    if step == storage::Step::Commit {
                        self.put(
                            "pending",
                            &loc.key,
                            &Pending {
                                old: loc.identity.clone(),
                                next: next.clone(),
                                checksum: digest(text),
                            },
                        )?;
                    }
                    Ok(())
                })?;
        }
        if self
            .path("pending", &loc.key)?
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            let mut history = self.history(&loc.key)?;
            if history.len() > 10 {
                history.truncate(10);
                self.put("history", &loc.key, &history)?;
            }
        }
        self.remember(&loc)?;
        self.open.insert(
            handle.into(),
            Binding {
                loc: loc.clone(),
                base: text.into(),
            },
        );
        let _ = fs::remove_file(self.path("pending", &loc.key)?);
        Ok(())
    }
    fn path(&self, kind: &str, key: &str) -> Result<PathBuf> {
        let id = Uuid::parse_str(key).map_err(|_| "无效文档标识")?;
        if key != id.to_string() {
            return Err("无效文档标识".into());
        }
        Ok(self.dir.join(format!("{kind}-{id}.json")))
    }
    fn put(&self, kind: &str, key: &str, data: &impl Serialize) -> Result<()> {
        store(&self.path(kind, key)?, data)
    }
    fn snapshots(&self, kind: &str, key: &str) -> Result<Vec<Snapshot>> {
        let path = self.path(kind, key)?;
        if !path.try_exists().map_err(|e| e.to_string())? {
            return Ok(vec![]);
        }
        let list: Vec<Snapshot> = load(&path)?;
        if list
            .iter()
            .any(|s| s.key != key || digest(&s.text) != s.checksum)
        {
            return Err("快照校验失败".into());
        }
        Ok(list)
    }
    pub fn history(&self, key: &str) -> Result<Vec<Snapshot>> {
        self.snapshots("history", key)
    }
    pub fn checkpoint(
        &self,
        key: &str,
        document: Option<String>,
        name: String,
        text: &str,
        base: &str,
        review: bool,
    ) -> Result<u64> {
        let mut new = Snapshot::new(key, name, text, base, review);
        new.document = document;
        let time = new.time;
        let prev = match self.snapshots("draft", key) {
            Ok(items) => items,
            Err(_) => {
                // Preserve damaged bytes before replacing the draft. Never
                // overwrite the last verified backup with an unreadable copy.
                let path = self.path("draft", key)?;
                fs::copy(&path, self.path("damaged", &token())?)
                    .map_err(|e| format!("隔离损坏草稿失败（{e}）"))?;
                vec![]
            }
        };
        if !prev.is_empty() {
            self.put("backup", key, &prev)?;
        }
        self.put("draft", key, &[new])?;
        Ok(time)
    }
    pub fn discard(&self, key: &str) -> Result<()> {
        for kind in ["backup", "draft"] {
            let path = self.path(kind, key)?;
            if let Err(e) = fs::remove_file(path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(e.to_string());
                }
            }
        }
        Ok(())
    }
    pub fn library(&self) -> Result<Library> {
        let mut warnings = vec![];
        let mut drafts = vec![];
        let mut bytes = 0;
        for file in fs::read_dir(&self.dir).map_err(|e| e.to_string())? {
            let file = file.map_err(|e| e.to_string())?;
            bytes += file.metadata().map_err(|e| e.to_string())?.len();
            let name = file.file_name();
            let Some(key) = name
                .to_str()
                .and_then(|s| s.strip_prefix("draft-"))
                .and_then(|s| s.strip_suffix(".json"))
            else {
                continue;
            };
            match self.snapshots("draft", key) {
                Ok(items) => drafts.extend(items),
                Err(_) => {
                    let prev = self.snapshots("backup", key).unwrap_or_default();
                    if prev.is_empty() {
                        warnings.push("草稿损坏，请备份恢复目录后检查".into());
                    } else {
                        warnings.push("最新草稿损坏，显示上一份完整快照".into());
                        drafts.extend(prev);
                    }
                }
            }
        }
        drafts.sort_by_key(|s| std::cmp::Reverse(s.time));
        let recent = self
            .catalog
            .recent
            .iter()
            .map(|r| Recent {
                key: r.key.clone(),
                name: r.name(),
                folder: r
                    .path
                    .parent()
                    .unwrap_or(Path::new(""))
                    .display()
                    .to_string(),
            })
            .collect();
        Ok(Library {
            recent,
            tabs: self.catalog.tabs.clone(),
            drafts,
            warnings,
            bytes,
            folder: self.dir.display().to_string(),
        })
    }
    pub fn tabs(&mut self, tabs: Vec<Tab>) -> Result<()> {
        let mut next = self.catalog.clone();
        next.tabs = tabs
            .into_iter()
            .filter(|t| {
                next.recent.iter().any(|r| r.key == t.key)
                    && matches!(t.mode.as_str(), "ir" | "sv" | "wysiwyg")
                    && t.scroll >= 0.0
                    && t.source_scroll >= 0.0
            })
            .collect();
        self.catalog(next)
    }
    pub fn forget(&mut self, key: &str) -> Result<()> {
        let mut next = self.catalog.clone();
        next.recent.retain(|r| r.key != key);
        next.tabs.retain(|t| t.key != key);
        self.catalog(next)
    }
    pub fn clear_history(&self, key: &str) -> Result<()> {
        self.put("history", key, &Vec::<Snapshot>::new())
    }
}
impl Document {
    pub fn exported(name: String) -> Self {
        Self {
            key: String::new(),
            handle: String::new(),
            name,
            text: String::new(),
            images: HashMap::new(),
        }
    }
}
// A separate catalog per workspace keeps recovery material out of M1
// recents. The renderer never supplies a path to this catalog.
impl Vault {
    pub(crate) fn scoped(dir: PathBuf) -> Result<Self> {
        let _parent = storage::directory(dir.parent().ok_or("无效恢复路径")?)?;
        if !dir.try_exists().map_err(|e| e.to_string())? {
            fs::create_dir(&dir).map_err(|e| e.to_string())?;
        }
        let pinned = storage::directory(&dir)?;
        let mut vault = Self::new(dir)?;
        vault.scoped = Some(pinned);
        Ok(vault)
    }
    pub(crate) fn unbind_all(&mut self) {
        self.open.clear();
    }
    pub(crate) fn member_key(&self, path: &Path, parent: &Id, id: &Id) -> Option<String> {
        self.catalog
            .recent
            .iter()
            .find(|r| r.path == path && r.parent == *parent && r.identity == *id)
            .map(|r| r.key.clone())
    }
    pub(crate) fn member(
        &mut self,
        path: PathBuf,
        parent: Id,
        identity: Id,
        text: String,
    ) -> Result<Document> {
        let key = self
            .member_key(&path, &parent, &identity)
            .unwrap_or_else(token);
        if let Some((handle, b)) = self.open.iter().find(|(_, b)| b.loc.key == key) {
            return Ok(Document {
                key,
                handle: handle.clone(),
                name: b.loc.name(),
                text,
                images: HashMap::new(),
            });
        }
        self.bind(
            Location {
                key,
                path,
                parent,
                identity,
            },
            text,
        )
    }
    pub(crate) fn matches(
        &self,
        handle: &str,
        path: &Path,
        parent: &Id,
        identity: &Id,
    ) -> Result<()> {
        let loc = &self.binding(handle)?.loc;
        if loc.path != path || loc.parent != *parent || loc.identity != *identity {
            return Err("文档与库节点不匹配".into());
        }
        Ok(())
    }
    pub(crate) fn saved_identity(&self, handle: &str) -> Result<Id> {
        Ok(self.binding(handle)?.loc.identity.clone())
    }
    pub(crate) fn repaired(&mut self, old: &Id, new: &Id, path: &Path, before: &str) -> Result<()> {
        let mut catalog = self.catalog.clone();
        if let Some(loc) = catalog.recent.iter_mut().find(|l| l.identity == *old) {
            let mut versions = self.history(&loc.key)?;
            if versions.first().is_none_or(|v| v.text != before) {
                versions.insert(
                    0,
                    Snapshot::new(&loc.key, loc.name(), before, before, false),
                );
                versions.truncate(10);
                self.put("history", &loc.key, &versions)?;
            }
            loc.path = path.to_owned();
            loc.parent = storage::guard(path)?.id;
            loc.identity = new.clone();
            self.catalog(catalog)?;
        }
        Ok(())
    }
    pub(crate) fn relocate(&mut self, old: &Path, new: &Path, ids: &[Id]) -> Result<()> {
        let mut next = self.catalog.clone();
        for loc in &mut next.recent {
            if let Ok(tail) = loc.path.strip_prefix(old) {
                if !ids.contains(&loc.identity) {
                    continue;
                }
                let path = if tail.as_os_str().is_empty() {
                    new.to_owned()
                } else {
                    new.join(tail)
                };
                let parent = storage::guard(&path)?;
                storage::read_checked(&path, Some(&loc.identity))?;
                loc.path = path;
                loc.parent = parent.id;
            }
        }
        self.catalog(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Vault, PathBuf, Document) {
        let dir = tempfile::tempdir().unwrap();
        let mut vault = Vault::new(dir.path().join("data")).unwrap();
        let path = dir.path().join("记录 a.md");
        fs::write(&path, "原稿").unwrap();
        let doc = vault.open_path(&path).unwrap();
        (dir, vault, path, doc)
    }
    #[test]
    fn identity_conflict_reload_and_missing() {
        let (_dir, mut v, path, d) = setup();
        assert_eq!(v.open_path(&path).unwrap().handle, d.handle);
        assert!(v.save("../unknown", "错误").is_err());
        let mtime = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, "外部稿").unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        assert!(v.save(&d.handle, "本地稿").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "外部稿");
        assert!(v.reload(&d.handle, "原稿").is_err());
        v.reload(&d.handle, "外部稿").unwrap();
        fs::write(&path, "相同").unwrap();
        let id = storage::read(&path).unwrap().0;
        v.save(&d.handle, "相同").unwrap();
        assert_eq!(storage::read(&path).unwrap().0, id);
        fs::rename(&path, path.with_extension("bak")).unwrap();
        assert!(v.save(&d.handle, "本地稿").is_err());
        assert!(!path.exists());
        fs::write(&path, "相同").unwrap();
        assert!(v.save(&d.handle, "本地稿").is_err());
        v.release(&d.handle);
        assert!(v.reopen(&d.key).is_err());
        assert!(v.save(&d.handle, "错误").is_err());
    }
    #[test]
    fn replacement_requires_fresh_authorization() {
        let (_dir, mut v, path, d) = setup();
        assert!(v.save(path.to_str().unwrap(), "伪造").is_err());
        fs::remove_file(&path).unwrap();
        assert!(v.save(&d.handle, "不能重建").is_err());
        assert!(!path.exists());
        fs::write(&path, "同名新文件").unwrap();
        let next = v.open_path(&path).unwrap();
        assert_ne!(next.handle, d.handle);
        assert_ne!(next.key, d.key);
        assert_eq!(next.text, "同名新文件");
        assert!(v.save(&d.handle, "旧修改").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "同名新文件");
    }
    #[test]
    fn retry_after_catalog_failure_does_not_rewrite() {
        let (_dir, mut v, path, d) = setup();
        let catalog = v.dir.join("catalog.json");
        fs::rename(&catalog, v.dir.join("previous")).unwrap();
        fs::create_dir(&catalog).unwrap();
        assert!(v.save(&d.handle, "新内容").is_err());
        let saved = storage::read(&path).unwrap();
        assert_eq!(saved.1, "新内容");
        fs::remove_dir(catalog).unwrap();
        v.save(&d.handle, "新内容").unwrap();
        assert_eq!(storage::read(&path).unwrap(), saved);
        assert_eq!(v.history(&d.key).unwrap().len(), 1);
    }
    #[test]
    fn history_rotation_and_restart() {
        let (dir, mut v, path, d) = setup();
        for i in 1..=12 {
            v.save(&d.handle, &i.to_string()).unwrap();
        }
        let history = v.history(&d.key).unwrap();
        assert_eq!(history.len(), 10);
        assert_eq!(history[0].text, "11");
        assert_eq!(history[9].text, "2");
        v.checkpoint(&d.key, None, d.name, "草稿", "12", false)
            .unwrap();
        drop(v);
        let mut v = Vault::new(dir.path().join("data")).unwrap();
        assert_eq!(v.reopen(&d.key).unwrap().text, "12");
        v.clear_history(&d.key).unwrap();
        v.forget(&d.key).unwrap();
        assert_eq!(v.library().unwrap().drafts[0].text, "草稿");
        assert_eq!(fs::read_to_string(path).unwrap(), "12");
    }
    #[test]
    fn interrupted_private_write_keeps_last_confirmed_draft() {
        struct Interrupted;
        impl Serialize for Interrupted {
            fn serialize<S: serde::Serializer>(
                &self,
                serializer: S,
            ) -> std::result::Result<S::Ok, S::Error> {
                use serde::ser::SerializeSeq;
                let mut seq = serializer.serialize_seq(None)?;
                seq.serialize_element("未完成")?;
                Err(serde::ser::Error::custom("写入中断"))
            }
        }
        let (dir, mut v, path, d) = setup();
        let key = token();
        v.save(&d.handle, "第一版").unwrap();
        v.checkpoint(&key, Some(d.key.clone()), d.name, "第二版", "第一版", false)
            .unwrap();
        assert!(v.put("draft", &key, &Interrupted).is_err());
        v.clear_history(&d.key).unwrap();
        v.forget(&d.key).unwrap();
        drop(v);
        let v = Vault::new(dir.path().join("data")).unwrap();
        let lib = v.library().unwrap();
        assert_eq!(lib.drafts.len(), 1);
        assert_eq!(lib.drafts[0].text, "第二版");
        assert_eq!(fs::read_to_string(path).unwrap(), "第一版");
    }
    #[test]
    fn damaged_draft_and_failed_backup() {
        let (_dir, mut v, path, d) = setup();
        for s in ["第一版", "第二版"] {
            v.checkpoint(&d.key, None, d.name.clone(), s, "原稿", false)
                .unwrap();
        }
        fs::write(v.path("draft", &d.key).unwrap(), "{").unwrap();
        let lib = v.library().unwrap();
        assert!(!lib.warnings.is_empty());
        assert_eq!(lib.drafts[0].text, "第一版");
        v.checkpoint(&d.key, None, d.name.clone(), "第三版", "原稿", false)
            .unwrap();
        assert_eq!(v.library().unwrap().drafts[0].text, "第三版");
        assert_eq!(v.snapshots("backup", &d.key).unwrap()[0].text, "第一版");
        assert!(fs::read_dir(&v.dir)
            .unwrap()
            .flatten()
            .any(|f| f.file_name().to_string_lossy().starts_with("damaged-")));
        v.discard(&d.key).unwrap();
        assert!(v.library().unwrap().drafts.is_empty());
        fs::create_dir(v.path("history", &d.key).unwrap()).unwrap();
        assert!(v.save(&d.handle, "本地稿").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "原稿");
        assert!(v.discard("../").is_err());
    }
    #[test]
    fn recover_after_commit_without_acknowledgement() {
        let (dir, mut v, path, d) = setup();
        let old = v.binding(&d.handle).unwrap().loc.identity.clone();
        let next = storage::replace(&path, &old, "原稿", "本地稿", |_, _| Ok(())).unwrap();
        v.put(
            "pending",
            &d.key,
            &Pending {
                old,
                next,
                checksum: digest("本地稿"),
            },
        )
        .unwrap();
        v.release(&d.handle);
        drop(v);
        let mut v = Vault::new(dir.path().join("data")).unwrap();
        let file = v.reopen(&d.key).unwrap();
        assert_eq!(file.text, "本地稿");
        assert!(!v.path("pending", &d.key).unwrap().exists());
        v.save(&file.handle, "再次保存").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "再次保存");
    }
}
