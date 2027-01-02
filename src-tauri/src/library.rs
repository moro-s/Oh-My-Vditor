//! Local workspace. Only the native picker accepts a root path. Nodes and
//! tab references from the WebView are scoped to a single scan generation.
use crate::{
    names::segment,
    storage::{self, Id},
    vault,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use uuid::Uuid;

#[path = "attachments.rs"]
pub mod attachments;
#[path = "citations.rs"]
pub mod citations;
#[path = "dav/mod.rs"]
pub mod dav;
#[path = "exchange/mod.rs"]
pub mod exchange;
#[path = "git/mod.rs"]
pub mod git;
#[path = "index.rs"]
pub mod index;
#[path = "joplin.rs"]
pub mod joplin;
#[path = "members.rs"]
pub mod members;
#[path = "operations.rs"]
pub mod operations;
#[path = "organize.rs"]
pub mod organize;
#[path = "sync/mod.rs"]
mod sync;

type Result<T> = std::result::Result<T, String>;
fn token() -> String {
    Uuid::new_v4().to_string()
}
fn label(name: String) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err("请输入 1 至 100 个字符的工作区名称".into());
    }
    Ok(name.into())
}

#[derive(Clone, Serialize, Deserialize)]
struct View {
    mode: String,
    pinned: bool,
    active: bool,
    scroll: f64,
    source_scroll: f64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Saved {
    path: String,
    identity: Id,
    parent: Id,
    view: View,
}
#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    key: String,
    name: String,
    path: PathBuf,
    identity: Id,
    tabs: Vec<Saved>,
    #[serde(default)]
    changes: operations::Log,
    #[serde(default)]
    preferences: organize::Preferences,
}
impl Entry {
    fn pin(&self) -> Result<storage::Parent> {
        let pin = storage::directory(&self.path)
            .map_err(|e| format!("工作区不可用，请重新选择或返回本次会话 · {e}"))?;
        if pin.id != self.identity {
            return Err("根目录已替换，请重新选择".into());
        }
        Ok(pin)
    }
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Registry {
    entries: Vec<Entry>,
    #[serde(default)]
    removed: Vec<Entry>,
    last: Option<String>,
}
#[derive(Serialize)]
pub struct Summary {
    key: String,
    name: String,
    path: PathBuf,
}
#[derive(Serialize)]
pub struct List {
    entries: Vec<Summary>,
    last: Option<String>,
}
struct StateData {
    file: PathBuf,
    registry: Registry,
    active: Option<Scan>,
    vaults: HashMap<String, vault::Vault>,
    planned: Option<operations::Plan>,
    error: Option<String>,
    scanning: Option<(String, Arc<AtomicBool>)>,
}
impl StateData {
    fn new(dir: PathBuf) -> Self {
        let file = dir.join("workspaces.json");
        let mut state = Self {
            file,
            registry: Registry::default(),
            active: None,
            vaults: HashMap::new(),
            planned: None,
            error: None,
            scanning: None,
        };
        if state.file.exists() {
            match vault::load(&state.file) {
                Ok(data) => state.registry = data,
                Err(e) => state.error = Some(format!("工作区记录损坏，已保留原件 · {e}")),
            }
        }
        state
    }
    fn list(&self) -> List {
        List {
            entries: self
                .registry
                .entries
                .iter()
                .map(|r| Summary {
                    key: r.key.clone(),
                    name: r.name.clone(),
                    path: PathBuf::from(r.path.to_string_lossy().trim_start_matches(r"\\?\")),
                })
                .collect(),
            last: self.registry.last.clone(),
        }
    }
    fn commit(&mut self, data: Registry) -> Result<()> {
        if let Some(err) = &self.error {
            return Err(err.clone());
        }
        vault::store(&self.file, &data)?;
        self.registry = data;
        Ok(())
    }
    fn entry(&self, key: &str) -> Result<Entry> {
        self.registry
            .entries
            .iter()
            .find(|r| r.key == key)
            .cloned()
            .ok_or_else(|| "工作区已移除".into())
    }
    fn current(&self, epoch: &str) -> Result<&Scan> {
        self.active
            .as_ref()
            .filter(|s| s.epoch == epoch)
            .ok_or_else(|| "工作区已切换，请刷新".into())
    }
    fn register(&mut self, path: &Path, name: Option<String>) -> Result<String> {
        let pin = storage::directory(path)?;
        if exchange::is_exchange(path) {
            return Err("请通过「文件 → Joplin 加密交换」打开加密副本".into());
        }
        let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
        let private = fs::canonicalize(self.file.parent().unwrap()).map_err(|e| e.to_string())?;
        if path.starts_with(&private) || private.starts_with(&path) {
            return Err("工作区不能与应用恢复目录重叠，请选择独立目录".into());
        }
        if let Some(found) = self
            .registry
            .entries
            .iter()
            .find(|r| r.identity == pin.id && r.path == path)
        {
            return Ok(found.key.clone());
        }
        let mut data = self.registry.clone();
        if let Some(index) = data
            .removed
            .iter()
            .position(|e| e.path == path && e.identity == pin.id)
        {
            let mut entry = data.removed.remove(index);
            if let Some(value) = name {
                entry.name = label(value)?;
            }
            let key = entry.key.clone();
            data.entries.insert(0, entry);
            self.commit(data)?;
            return Ok(key);
        }
        let key = token();
        let name = label(name.unwrap_or_else(|| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        }))?;
        data.entries.insert(
            0,
            Entry {
                key: key.clone(),
                name,
                path,
                identity: pin.id,
                tabs: vec![],
                changes: Default::default(),
                preferences: Default::default(),
            },
        );
        self.commit(data)?;
        Ok(key)
    }
}

pub struct Books(Mutex<StateData>, dav::Gate);
impl Books {
    pub fn new(dir: PathBuf) -> Self {
        Self(Mutex::new(StateData::new(dir)), dav::Gate::default())
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, StateData>> {
        self.0.lock().map_err(|_| "工作区服务不可用".into())
    }
}

#[derive(Clone, Serialize)]
struct Node {
    id: String,
    path: String,
    directory: bool,
    readonly: bool,
    created: u64,
    modified: u64,
}
struct Document {
    raw: String,
    refs: citations::Parsed,
    identity: Id,
    parent: Id,
    digest: String,
    folded: String,
    source: String,
}
#[derive(Serialize, Deserialize)]
pub struct Page {
    id: String,
    #[serde(flatten)]
    view: View,
}
#[derive(Serialize)]
pub struct Tree {
    epoch: String,
    nodes: Vec<Node>,
    warnings: Vec<String>,
    tabs: Vec<Page>,
}
#[derive(Serialize)]
pub struct Hit {
    id: String,
    snippet: String,
    offset: usize,
    body: bool,
}

struct Scan {
    relations: std::sync::OnceLock<citations::Graph>,
    job: Option<Arc<index::Job>>,
    uploads: HashMap<String, attachments::Upload>,
    entry: Entry,
    epoch: String,
    nodes: Vec<Node>,
    docs: HashMap<String, Document>,
    folders: HashMap<String, Id>,
    warnings: Vec<String>,
}
impl Scan {
    fn build(entry: Entry, cancel: &AtomicBool) -> Result<Self> {
        let _root = entry.pin()?;
        let mut scan = Self {
            job: None,
            relations: Default::default(),
            uploads: HashMap::new(),
            entry,
            epoch: token(),
            nodes: vec![],
            docs: HashMap::new(),
            folders: HashMap::new(),
            warnings: vec![],
        };
        scan.visit("", cancel)?;
        Ok(scan)
    }
    fn visit(&mut self, relative: &str, cancel: &AtomicBool) -> Result<()> {
        let mut dir = self.entry.path.clone();
        dir.extend(relative.split('/').filter(|s| !s.is_empty()));
        let parent = storage::directory(&dir)?;
        if exchange::is_exchange(&dir) {
            return Err("请通过「文件 → Joplin 加密交换」打开加密副本".into());
        }
        self.folders.insert(relative.to_owned(), parent.id.clone());
        let listing = fs::read_dir(&dir).map_err(|e| format!("无法枚举目录 · {e}"))?;
        let mut items = Vec::new();
        for item in listing {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消扫描".into());
            }
            match item {
                Ok(i) => items.push(i),
                Err(e) => self.warnings.push(format!("{relative} · {e}")),
            }
        }
        items.sort_by_cached_key(|e| {
            (
                !e.file_type().is_ok_and(|t| t.is_dir()),
                e.file_name().to_string_lossy().to_lowercase(),
            )
        });
        for item in items {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消扫描".into());
            }
            let Ok(name) = item.file_name().into_string() else {
                self.warnings.push(format!("{relative} · 名称编码无效"));
                continue;
            };
            let path = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            let physical = dir.join(&name);
            let result = (|| {
                if relative.is_empty()
                    && name.eq_ignore_ascii_case(".omv")
                    && self.entry.changes.owned(&physical)
                {
                    return Ok(());
                }
                if name.eq_ignore_ascii_case(".omv-joplin") {
                    return Ok(());
                }
                segment(&name)?;
                let lower = name.to_ascii_lowercase();
                if matches!(lower.as_str(), "_attachments" | "_resources")
                    || (lower.starts_with(".omv-") && lower.ends_with(".tmp"))
                {
                    return Err("资源或内部文件，未索引".to_string());
                }
                use std::os::windows::fs::MetadataExt;
                let meta = item.metadata().map_err(|e| e.to_string())?;
                if meta.file_attributes()
                    & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
                    != 0
                {
                    return Err("跳过重解析点".into());
                }
                let node = Node {
                    id: token(),
                    path: path.clone(),
                    directory: meta.is_dir(),
                    readonly: meta.permissions().readonly(),
                    created: meta.creation_time().saturating_sub(116444736000000000) / 10,
                    modified: meta.last_write_time().saturating_sub(116444736000000000) / 10,
                };
                if node.directory {
                    if path.matches('/').count() >= 64 {
                        return Err("超过安全遍历深度".into());
                    }
                    self.nodes.push(node);
                    #[cfg(test)]
                    tests::before_descent(&physical);
                    self.visit(&path, cancel)?;
                } else if crate::check_path(&physical).is_ok() {
                    let (identity, raw) = storage::read(&physical)?;
                    let source = raw
                        .strip_prefix('\u{feff}')
                        .unwrap_or(&raw)
                        .replace("\r\n", "\n");
                    self.docs.insert(
                        node.id.clone(),
                        Document {
                            identity,
                            parent: parent.id.clone(),
                            digest: vault::digest(&raw),
                            refs: citations::parse(&raw),
                            raw,
                            folded: source.to_ascii_lowercase(),
                            source,
                        },
                    );
                    self.nodes.push(node);
                }
                Ok(())
            })();
            if let Err(e) = result {
                self.warnings.push(format!("{path} · {e}"))
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消扫描".into());
        }
        Ok(())
    }
    fn read(&self, id: &str) -> Result<String> {
        let doc = self.docs.get(id).ok_or("无效笔记节点")?;
        let node = self.nodes.iter().find(|n| n.id == id).ok_or("未知节点")?;
        let _root = self.entry.pin()?;
        let mut path = self.entry.path.clone();
        path.extend(node.path.split('/'));
        let parent = storage::guard(&path)?;
        if parent.id != doc.parent {
            return Err("父目录已变化，请刷新".into());
        }
        Ok(storage::read_checked(&path, Some(&doc.identity))?.1)
    }
    fn search(&self, term: &str) -> Result<Vec<Hit>> {
        let _root = self.entry.pin()?;
        let q = term.to_ascii_lowercase();
        let mut results = vec![];
        if q.is_empty() {
            return Ok(results);
        }
        for node in &self.nodes {
            let Some(doc) = self.docs.get(&node.id) else {
                continue;
            };
            let (source, pos, body) = if let Some(i) = doc.folded.find(&q) {
                (&doc.source, i, true)
            } else if let Some(i) = node.path.to_ascii_lowercase().find(&q) {
                (&node.path, i, false)
            } else {
                continue;
            };
            let prefix = &source[..pos];
            let begin = prefix
                .char_indices()
                .rev()
                .nth(15)
                .map(|(i, _)| i)
                .unwrap_or_default();
            let snippet = source[begin..].chars().take(75).collect();
            results.push(Hit {
                id: node.id.clone(),
                body,
                snippet,
                offset: prefix.encode_utf16().count(),
            });
        }
        Ok(results)
    }
    fn tree(&self) -> Tree {
        let mut warnings = self.warnings.clone();
        let mut tabs = vec![];
        for saved in &self.entry.tabs {
            if let Some(node) = self.nodes.iter().find(|n| {
                n.path == saved.path
                    && self
                        .docs
                        .get(&n.id)
                        .is_some_and(|d| d.identity == saved.identity && d.parent == saved.parent)
            }) {
                tabs.push(Page {
                    id: node.id.clone(),
                    view: saved.view.clone(),
                });
            } else {
                warnings.push(format!("{} · 文件已变更或不可用，未恢复标签页", saved.path))
            }
        }
        Tree {
            epoch: self.epoch.clone(),
            nodes: self.nodes.clone(),
            warnings,
            tabs,
        }
    }
}
// A WebView reload discards its tokens but may leave the native process alive.
// Revoke that generation without forgetting the last user-selected root.
#[tauri::command]
pub fn begin_workspace_session(books: tauri::State<'_, Books>) -> Result<()> {
    let mut state = books.lock()?;
    if let Some((_, pending)) = state.scanning.take() {
        pending.store(true, Ordering::Relaxed)
    }
    state.active = None;
    state.vaults.clear();
    state.planned = None;
    Ok(())
}

#[tauri::command]
pub fn workspaces(books: tauri::State<'_, Books>) -> Result<List> {
    let state = books.lock()?;
    if let Some(err) = &state.error {
        return Err(err.clone());
    }
    Ok(state.list())
}

#[tauri::command]
pub async fn choose_library(
    books: tauri::State<'_, Books>,
    name: Option<String>,
) -> Result<Option<String>> {
    let mut picker = rfd::AsyncFileDialog::new().set_title("选择本地笔记库");
    // Keep the isolated desktop test out of Windows' last-used folder.
    // This only sets the initial view. The OS selection is still required.
    if std::env::var("OMV_TEST_PROFILE")
        .ok()
        .and_then(|s| Uuid::parse_str(&s).ok())
        .is_some()
    {
        picker = picker.set_directory(std::env::current_dir().map_err(|e| e.to_string())?);
    }
    let Some(folder) = picker.pick_folder().await else {
        return Ok(None);
    };
    books.lock()?.register(folder.path(), name).map(Some)
}
#[tauri::command]
pub fn manage_library(
    books: tauri::State<'_, Books>,
    key: String,
    name: Option<String>,
) -> Result<List> {
    let _guard = books.1.workspace_change()?;
    let mut state = books.lock()?;
    let mut data = state.registry.clone();
    let index = data
        .entries
        .iter()
        .position(|r| r.key == key)
        .ok_or("工作区已移除")?;
    let remove = name.is_none();
    if let Some(name) = name {
        data.entries[index].name = label(name)?
    } else {
        let removed = data.entries.remove(index);
        data.removed.push(removed);
        if data.last.as_ref() == Some(&key) {
            data.last = None
        }
    }
    state.commit(data)?;
    if remove {
        state.vaults.remove(&key);
    }
    if remove && state.active.as_ref().is_some_and(|s| s.entry.key == key) {
        state.planned = None;
        state.active = None
    }
    Ok(state.list())
}

#[tauri::command]
pub async fn scan_library(
    books: tauri::State<'_, Books>,
    key: String,
    request: String,
    previous: Option<String>,
) -> Result<Tree> {
    let cancel = Arc::new(AtomicBool::new(false));
    let entry = {
        let _guard = books.1.workspace_change()?;
        let mut state = books.lock()?;
        if state.active.as_ref().map(|s| &s.epoch) != previous.as_ref() {
            return Err("旧工作区请求已失效".into());
        }
        let entry = state.entry(&key)?;
        let _pin = entry.pin()?;
        segment(&key)?;
        if !state.vaults.contains_key(&key) {
            let dir = state
                .file
                .parent()
                .unwrap()
                .join(format!("workspace-{key}"));
            let vault = vault::Vault::scoped(dir)?;
            state.vaults.insert(key.clone(), vault);
        }
        operations::recover(&mut state, &key)?;
        let entry = state.entry(&key)?;
        if let Some((_, old)) = state.scanning.replace((request, cancel.clone())) {
            old.store(true, Ordering::Relaxed)
        }
        entry
    };
    let worker = cancel.clone();
    let result = tauri::async_runtime::spawn_blocking(move || Scan::build(entry, &worker)).await;
    let mut state = books.lock()?;
    if cancel.load(Ordering::Relaxed)
        || state.active.as_ref().map(|s| &s.epoch) != previous.as_ref()
    {
        return Err("扫描已取消或工作区已切换".into());
    }
    state.scanning = None;
    let mut scan = result.map_err(|e| e.to_string())??;
    let _root = scan.entry.pin()?;
    let mut data = state.registry.clone();
    let index = data
        .entries
        .iter()
        .position(|r| r.key == key)
        .ok_or("工作区已移除")?;
    let entry = data.entries.remove(index);
    scan.entry = entry.clone();
    data.entries.insert(0, entry);
    if index != 0 || data.last.as_ref() != Some(&key) {
        data.last = Some(key);
        state.commit(data)?;
    }
    let tree = scan.tree();
    state.vaults.retain(|name, _| name == &scan.entry.key);
    state
        .vaults
        .get_mut(&scan.entry.key)
        .ok_or("工作区已关闭")?
        .unbind_all();
    state.planned = None;
    state.active = Some(scan);
    Ok(tree)
}
#[tauri::command]
pub fn cancel_scan(books: tauri::State<'_, Books>, request: String) -> Result<()> {
    if let Some((id, cancel)) = &books.lock()?.scanning {
        if id == &request {
            cancel.store(true, Ordering::Relaxed)
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn open_node(
    books: tauri::State<'_, Books>,
    epoch: String,
    id: String,
) -> Result<vault::Document> {
    members::open(&mut *books.lock()?, &epoch, &id)
}
#[tauri::command]
pub async fn search_library(
    books: tauri::State<'_, Books>,
    epoch: String,
    query: String,
) -> Result<Vec<Hit>> {
    books.lock()?.current(&epoch)?.search(&query)
}
#[tauri::command]
pub fn remember_library(
    books: tauri::State<'_, Books>,
    epoch: String,
    tabs: Vec<Page>,
) -> Result<()> {
    let mut state = books.lock()?;
    let scan = state.current(&epoch)?;
    let mut saved = vec![];
    for tab in tabs {
        if !matches!(tab.view.mode.as_str(), "wysiwyg" | "ir" | "sv") {
            return Err("未知模式".into());
        }
        let doc = scan.docs.get(&tab.id).ok_or("标签页已过期")?;
        let node = scan
            .nodes
            .iter()
            .find(|n| n.id == tab.id)
            .ok_or("未知节点")?;
        saved.push(Saved {
            path: node.path.clone(),
            identity: doc.identity.clone(),
            parent: doc.parent.clone(),
            view: tab.view,
        });
    }
    let mut data = state.registry.clone();
    data.entries
        .iter_mut()
        .find(|r| r.key == scan.entry.key)
        .ok_or("工作区已移除")?
        .tabs = saved;
    state.commit(data)
}
#[tauri::command]
pub fn close_library(books: tauri::State<'_, Books>, epoch: String) -> Result<()> {
    let _guard = books.1.workspace_change()?;
    let mut state = books.lock()?;
    state.current(&epoch)?;
    let mut data = state.registry.clone();
    data.last = None;
    state.commit(data)?;
    state.active = None;
    state.planned = None;
    state.vaults.clear();
    Ok(())
}
#[cfg(test)]
#[path = "library_tests.rs"]
mod tests;
