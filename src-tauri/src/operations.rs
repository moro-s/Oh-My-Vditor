//! Only a fresh, opaque preview can authorize a structural change.
//! The private registry is authoritative. Never deserialize paths from trash.
use super::members::physical;
use super::*;
#[path = "references.rs"]
pub(super) mod references;
use std::io::Write;
use std::os::windows::fs::MetadataExt;
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Log {
    owned: Option<[Id; 2]>,
    trash: Vec<Record>,
    pending: Option<Journal>,
}
impl Log {
    pub(super) fn pending(&self) -> bool {
        self.pending.is_some()
    }
    pub(super) fn owned(&self, path: &Path) -> bool {
        self.owned.as_ref().is_some_and(|ids| {
            storage::directory(path).is_ok_and(|p| p.id == ids[0])
                && storage::directory(&path.join("trash")).is_ok_and(|p| p.id == ids[1])
        })
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Mark {
    relative: String,
    id: Id,
    hash: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Record {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    imported_digest: Option<String>,
    id: String,
    original: String,
    bin: Id,
    items: Vec<Mark>,
}
impl Record {
    fn folder(&self) -> String {
        format!(".omv/trash/{}", self.id)
    }
    fn payload(&self) -> String {
        format!(
            "{}/{}",
            self.folder(),
            if self.items[0].hash.is_some() {
                "item.md"
            } else {
                "item"
            }
        )
    }
    fn manifest(&self, entry: &Entry, create: bool) -> Result<()> {
        let _base = base(entry)?;
        let folder = physical(&entry.path, &self.folder());
        let bin = storage::directory(&folder)?;
        if bin.id != self.bin {
            return Err("回收目录身份改变".into());
        }
        let path = folder.join("manifest.json");
        let expected = serde_json::to_string(self).map_err(|e| e.to_string())?;
        if create && !exists(&path)? {
            let mut file = fs::File::create_new(&path).map_err(io)?;
            file.write_all(expected.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(io)?;
        }
        let actual = storage::read(&path).map_err(|_| "回收清单不可读")?.1;
        if self
            .imported_digest
            .as_ref()
            .map_or(actual != expected, |hash| vault::digest(&actual) != *hash)
        {
            return Err("回收清单已损坏或遭修改，已停止恢复".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Journal {
    kind: Kind,
    from: String,
    to: String,
    old_parent: Id,
    new_parent: Id,
    temp: Option<String>,
    items: Vec<Mark>,
    record: Option<Record>,
    #[serde(default)]
    patches: Vec<references::Patch>,
}
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Note,
    Folder,
    Rename,
    Move,
    Delete,
    Restore,
    Repair,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    selection: Option<citations::Selection>,
    kind: Kind,
    source: String,
    parent: String,
    name: String,
}
#[derive(Serialize, PartialEq)]
pub struct Preview {
    #[serde(flatten)]
    impact: references::Impact,
    token: String,
    from: String,
    to: String,
    files: usize,
    folders: usize,
    #[serde(skip)]
    items: Vec<Mark>,
    #[serde(skip)]
    old_parent: Option<Id>,
    #[serde(skip)]
    new_parent: Option<Id>,
}
pub(super) struct Plan {
    epoch: String,
    change: Change,
    preview: Preview,
}

fn io(e: std::io::Error) -> String {
    format!("文件操作失败，请检查名称、占用和权限 · {e}")
}
fn exists(p: &Path) -> Result<bool> {
    match fs::symlink_metadata(p) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io(e)),
    }
}
fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    }
}
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |s| s.0)
}
fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap()
}
fn under(path: &str, base: &str) -> bool {
    path == base
        || path
            .strip_prefix(base)
            .is_some_and(|tail| tail.starts_with('/'))
}
fn valid(name: &str) -> Result<()> {
    segment(name)?;
    // A name is one literal component. Reject escaped traversal and streams
    // even though filesystem calls never decode the supplied component.
    if name.contains('%') {
        let decoded = percent_encoding::percent_decode_str(name).decode_utf8_lossy();
        segment(&decoded)?;
        if decoded != name
            && decoded
                .as_bytes()
                .windows(3)
                .any(|s| s[0] == b'%' && s[1..].iter().all(u8::is_ascii_hexdigit))
        {
            return Err("不允许重复编码的路径".into());
        }
    }
    if name.trim().is_empty()
        || name.encode_utf16().count() > 255
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "_attachments" | "_resources"
        )
        || name.to_ascii_lowercase().starts_with(".omv-")
    {
        return Err("名称为空、过长或已保留".into());
    }
    Ok(())
}
fn inspect(path: &Path, relative: &str, items: &mut Vec<Mark>) -> Result<()> {
    if relative.matches('/').count() >= 64 {
        return Err("目录层级过深".into());
    }
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("包含链接或联接，无法安全操作".into());
    }
    if meta.is_dir() {
        let pin = storage::directory(path)?;
        items.push(Mark {
            relative: relative.into(),
            id: pin.id.clone(),
            hash: None,
        });
        let mut names = fs::read_dir(path)
            .map_err(io)?
            .map(|r| r.map(|i| i.file_name()))
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(io)?;
        names.sort();
        for name in names {
            let name = name.to_str().ok_or("名称编码错误")?;
            valid(name)?;
            inspect(&path.join(name), &join(relative, name), items)?;
        }
    } else {
        let (id, hash) = storage::fingerprint(path)?;
        items.push(Mark {
            relative: relative.into(),
            id,
            hash: Some(hash),
        });
    }
    Ok(())
}
fn inventory(path: &Path) -> Result<Vec<Mark>> {
    let mut items = vec![];
    inspect(path, "", &mut items)?;
    Ok(items)
}
fn ensure_free(dir: &Path, name: &str, except: Option<&str>) -> Result<()> {
    for row in fs::read_dir(dir).map_err(io)? {
        let file = row.map_err(io)?.file_name();
        let s = file.to_string_lossy();
        if Some(s.as_ref()) != except && s.to_lowercase() == name.to_lowercase() {
            return Err("目标已存在，请换名或选择其他位置".into());
        }
    }
    if except.is_none() && exists(&dir.join(name))? {
        return Err("目标名称已占用".into());
    }
    Ok(())
}
fn checked_folder(scan: &Scan, path: &str) -> Result<storage::Parent> {
    let pin = storage::directory(&physical(&scan.entry.path, path))?;
    if scan.folders.get(path) != Some(&pin.id) {
        return Err("父目录已变化，请重新扫描".into());
    }
    Ok(pin)
}
fn base(entry: &Entry) -> Result<storage::Parent> {
    let path = entry.path.join(".omv");
    let Some(ids) = entry.changes.owned.as_ref() else {
        return Err("未授权的管理目录".into());
    };
    let management = storage::directory(&path)?;
    if management.id != ids[0] {
        return Err("管理目录未经授权或已改变，拒绝接管".into());
    }
    let pin = storage::directory(&path.join("trash"))?;
    if pin.id != ids[1] {
        return Err("回收区已替换".into());
    }
    Ok(pin)
}

fn preview(scan: &Scan, c: &Change, token: String) -> Result<Preview> {
    let entry = &scan.entry;
    let _pin = entry.pin()?;
    let mut p = Preview {
        impact: Default::default(),
        token,
        from: String::new(),
        to: String::new(),
        files: 0,
        folders: 0,
        items: vec![],
        old_parent: None,
        new_parent: None,
    };
    if c.kind == Kind::Repair {
        return references::repair(scan, c, p);
    }
    let create = matches!(c.kind, Kind::Note | Kind::Folder);
    let mut is_file = c.kind == Kind::Note;
    if c.kind == Kind::Restore {
        let r = entry
            .changes
            .trash
            .iter()
            .find(|r| r.id == c.source)
            .ok_or("无效回收记录")?;
        r.manifest(entry, false)?;
        p.from = r.original.clone();
        p.old_parent = Some(r.bin.clone());
        let _bin = pin_identity(&physical(&entry.path, &r.folder()), &r.bin)?;
        p.items = inventory(&physical(&entry.path, &r.payload()))?;
        if p.items != r.items {
            return Err("回收内容已改变，请人工核对".into());
        }
        is_file = p.items[0].hash.is_some();
    } else if !create {
        let node = scan
            .nodes
            .iter()
            .find(|n| n.id == c.source)
            .ok_or("源节点已失效")?;
        p.from = node.path.clone();
        let old = checked_folder(scan, parent(&p.from))?;
        p.old_parent = Some(old.id.clone());
        p.items = inventory(&physical(&entry.path, &p.from))?;
        is_file = !node.directory;
        let expected = if is_file {
            &scan.docs[&node.id].identity
        } else {
            scan.folders.get(&node.path).ok_or("目录无法访问")?
        };
        if *expected != p.items[0].id {
            return Err("源项目已替换，请重新扫描".into());
        }
    } else if !c.source.is_empty() {
        return Err("新建不接受源路径".into());
    }
    p.files = p.items.iter().filter(|m| m.hash.is_some()).count();
    p.folders = p.items.len() - p.files;
    if c.kind == Kind::Delete {
        if entry.changes.owned.is_some() {
            base(entry)?;
        } else if exists(&entry.path.join(".omv"))? {
            return Err("已有 .omv，拒绝接管".into());
        }
    } else {
        let folder = if c.parent.is_empty() {
            ""
        } else {
            &scan
                .nodes
                .iter()
                .find(|n| n.directory && n.id == c.parent)
                .ok_or("无效目标目录")?
                .path
        };
        let pin = checked_folder(scan, folder)?;
        p.new_parent = Some(pin.id.clone());
        let mut name = c.name.clone();
        valid(&name)?;
        if is_file && crate::check_path(Path::new(&name)).is_err() {
            let ext = if p.from.to_ascii_lowercase().ends_with(".markdown") {
                ".markdown"
            } else {
                ".md"
            };
            name.push_str(ext);
            valid(&name)?;
        }
        p.to = join(folder, &name);
        if physical(&entry.path, &p.to).as_os_str().len() > 32000
            || p.to.matches('/').count() >= 64
            || p.items
                .iter()
                .any(|m| join(&p.to, &m.relative).matches('/').count() >= 64)
        {
            return Err("路径过长或层级过深".into());
        }
        if !create && c.kind != Kind::Restore {
            if p.to == p.from {
                return Err("位置和名称未改变".into());
            }
            if under(folder, &p.from) {
                return Err("不能将目录移入自身或子目录".into());
            }
            if c.kind == Kind::Rename && folder != parent(&p.from) {
                return Err("更名不能改变父目录".into());
            }
        }
        let same_case =
            !create && c.kind != Kind::Restore && p.from.to_lowercase() == p.to.to_lowercase();
        ensure_free(
            &physical(&entry.path, folder),
            &name,
            same_case.then(|| leaf(&p.from)),
        )?;
    }
    if !create {
        p.impact = references::analyze(scan, &p, c.kind)?;
    }
    Ok(p)
}

fn update(state: &mut StateData, entry: Entry) -> Result<()> {
    let mut data = state.registry.clone();
    let place = data
        .entries
        .iter_mut()
        .find(|e| e.key == entry.key)
        .ok_or("工作区已移除")?;
    *place = entry;
    state.commit(data)
}

fn put_bin(state: &mut StateData, entry: &mut Entry, p: &Preview) -> Result<Record> {
    let management = entry.path.join(".omv");
    if entry.changes.owned.is_none() {
        fs::create_dir(&management).map_err(io)?;
        let first = storage::directory(&management)?;
        let path = management.join("trash");
        fs::create_dir(&path).map_err(io)?;
        let second = storage::directory(&path)?;
        entry.changes.owned = Some([first.id, second.id]);
        update(state, entry.clone())?;
    }
    let _pin = base(entry)?;
    let id = token();
    let dir = management.join("trash").join(&id);
    fs::create_dir(&dir).map_err(io)?;
    let bin = storage::directory(&dir)?.id;
    Ok(Record {
        imported_digest: None,
        id,
        original: p.from.clone(),
        bin,
        items: p.items.clone(),
    })
}
fn exact(path: &Path, id: &Id) -> Result<bool> {
    let name = path.file_name().ok_or("无效项")?;
    if !fs::read_dir(path.parent().unwrap())
        .map_err(io)?
        .any(|i| i.is_ok_and(|i| i.file_name() == name))
    {
        return Ok(false);
    }
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if meta.is_dir() {
        Ok(storage::directory(path)?.id == *id)
    } else {
        Ok(storage::fingerprint(path)?.0 == *id)
    }
}
fn pin_parent(path: &Path, id: &Id) -> Result<storage::Parent> {
    pin_identity(path.parent().ok_or("目标无父目录")?, id)
}
fn pin_identity(path: &Path, id: &Id) -> Result<storage::Parent> {
    let guard = storage::directory(path)?;
    if guard.id != *id {
        return Err("操作目录已替换".into());
    }
    Ok(guard)
}

// A single same-volume rename preserves the source as the recovery copy.
// Before/after are inferred by identity, never by timestamps or names alone.
pub(super) fn recover(state: &mut StateData, key: &str) -> Result<()> {
    finish(state, key, &mut |_| {})
}
fn finish(state: &mut StateData, key: &str, hook: &mut impl FnMut(Step)) -> Result<()> {
    let mut entry = state.entry(key)?;
    let Some(mut j) = entry.changes.pending.clone() else {
        return Ok(());
    };
    let _pin = entry.pin()?;
    let from = physical(&entry.path, &j.from);
    let to = physical(&entry.path, &j.to);
    let _old = pin_parent(&from, &j.old_parent)?;
    let _new = pin_parent(&to, &j.new_parent)?;
    let id = &j
        .items
        .first()
        .ok_or("操作清单为空，请保留日志并人工核对")?
        .id;
    if references::moved(&j, &to)? {
        references::verify(&entry, &j, &to)?;
        references::complete(state, &mut entry, &mut j, hook)?;
        if let Some(r) = &j.record {
            r.manifest(&entry, j.kind == Kind::Delete)?;
            if j.kind == Kind::Delete {
                entry.changes.trash.insert(0, r.clone());
            } else {
                entry.changes.trash.retain(|item| item.id != r.id);
            }
        }
        if j.kind == Kind::Repair {
            entry.changes.pending = None;
            return update(state, entry);
        }
        let ids = j.items.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
        state
            .vaults
            .get_mut(key)
            .unwrap()
            .relocate(&from, &to, &ids)?;
        for tab in &mut entry.tabs {
            if under(&tab.path, &j.from) && ids.contains(&tab.identity) {
                tab.path = format!("{}{}", j.to, &tab.path[j.from.len()..]);
                tab.parent = storage::guard(&physical(&entry.path, &tab.path))?.id;
            }
        }
        if j.kind == Kind::Delete {
            entry.tabs.retain(|t| !under(&t.path, &j.to))
        }
    } else if !exact(&from, id)? {
        if let Some(tmp) = &j.temp {
            let tmp = physical(&entry.path, tmp);
            if !exists(&from)? && exact(&tmp, id)? && inventory(&tmp)? == j.items {
                storage::move_exact(&tmp, &from, id)?;
            } else {
                return Err("更名中断，已保留中间文件和日志，请人工核对".into());
            }
        } else {
            return Err("操作两端身份无法确认，请保留目录和恢复记录".into());
        }
    }
    entry.changes.pending = None;
    update(state, entry)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Step {
    Logged,
    Intermediate,
    Moved,
    Patched,
    Committed,
}
fn apply(state: &mut StateData, plan: Plan, mut hook: impl FnMut(Step)) -> Result<String> {
    execute(state, plan, false, &mut hook)
}
fn execute(
    state: &mut StateData,
    plan: Plan,
    only: bool,
    mut hook: impl FnMut(Step),
) -> Result<String> {
    let scan = state.current(&plan.epoch)?;
    let key = scan.entry.key.clone();
    let mut entry = state.entry(&key)?;
    let _root = entry.pin()?;
    if entry.changes.pending() {
        return Err("请先重新扫描以恢复上次操作".into());
    }
    let c = &plan.change;
    let p = preview(scan, c, plan.preview.token.clone())?;
    if p != plan.preview {
        return Err("预览已过期，内容或目录已变化".into());
    }
    if only && c.kind == Kind::Repair {
        return Err("修复需要完整确认".into());
    }
    let mut to = physical(&entry.path, &p.to);
    if matches!(c.kind, Kind::Folder | Kind::Note) {
        let _guard = pin_parent(&to, p.new_parent.as_ref().unwrap())?;
        if c.kind == Kind::Folder {
            fs::create_dir(&to).map_err(io)?
        } else {
            fs::File::create_new(&to)
                .map_err(io)?
                .sync_all()
                .map_err(io)?;
        }
        return Ok(p.to);
    }
    if !p.impact.issues.is_empty() && !only {
        return Err("存在未修复引用，需要明确确认".into());
    }
    if !only {
        references::preflight(&entry, &p)?;
    }
    let mut j = Journal {
        patches: if only { vec![] } else { p.impact.patches },
        kind: c.kind,
        from: p.from.clone(),
        to: p.to.clone(),
        items: p.items.clone(),
        old_parent: p.old_parent.unwrap(),
        new_parent: p.new_parent.unwrap_or_else(|| entry.identity.clone()),
        temp: None,
        record: None,
    };
    if c.kind == Kind::Delete {
        let r = put_bin(state, &mut entry, &plan.preview)?;
        j.to = r.payload();
        to = physical(&entry.path, &j.to);
        j.new_parent = r.bin.clone();
        j.record = Some(r);
    } else if c.kind == Kind::Restore {
        let r = entry
            .changes
            .trash
            .iter()
            .find(|r| r.id == c.source)
            .ok_or("记录已过期")?;
        j.from = r.payload();
        j.record = Some(r.clone());
    } else if c.kind != Kind::Repair && j.from.to_lowercase() == j.to.to_lowercase() {
        j.temp = Some(join(parent(&j.from), &format!(".omv-{}.tmp", token())))
    }
    let mut from = physical(&entry.path, &j.from);
    let _old = pin_parent(&from, &j.old_parent)?;
    let _new = pin_parent(&to, &j.new_parent)?;
    entry.changes.pending = Some(j.clone());
    update(state, entry.clone())?;
    hook(Step::Logged);
    let result = (|| {
        if inventory(&from)? != j.items {
            return Err("源内容已变化，请重新预览".into());
        }
        if let Some(tmp) = &j.temp {
            let tmp = physical(&entry.path, tmp);
            storage::move_exact(&from, &tmp, &j.items[0].id)?;
            hook(Step::Intermediate);
            from = tmp;
        }
        if c.kind != Kind::Repair {
            storage::move_exact(&from, &to, &j.items[0].id)?;
        }
        hook(Step::Moved);
        Ok(p.to)
    })();
    finish(state, &key, &mut hook)
        .map_err(|e| format!("操作需恢复，暂停写入，请重新扫描 · {e}"))?;
    hook(Step::Committed);
    result
}

#[tauri::command]
pub async fn plan_change(
    books: tauri::State<'_, Books>,
    epoch: String,
    change: Change,
) -> Result<serde_json::Value> {
    let mut state = books.lock()?;
    let scan = state.current(&epoch)?;
    let preview = preview(scan, &change, token())?;
    let value = serde_json::json!(preview);
    state.planned = Some(Plan {
        epoch,
        change,
        preview,
    });
    Ok(value)
}
#[tauri::command]
pub async fn apply_change(
    books: tauri::State<'_, Books>,
    epoch: String,
    token: String,
    only: Option<bool>,
) -> Result<String> {
    let mut state = books.lock()?;
    state.current(&epoch)?;
    let plan = state
        .planned
        .take()
        .filter(|p| p.epoch == epoch && p.preview.token == token)
        .ok_or("预览已失效")?;
    let target = if only.unwrap_or(false) {
        execute(&mut state, plan, true, |_| {})?
    } else {
        apply(&mut state, plan, |_| {})?
    };
    state.active = None;
    Ok(target)
}
// A copied manifest cannot grant authority. Only match an exact manifest
// already known to this profile, then rebind every ID from the new root.
fn adopt(state: &mut StateData, epoch: &str) -> Result<usize> {
    let scan = state.current(epoch)?;
    let mut entry = state.entry(&scan.entry.key)?;
    let _pin = entry.pin()?;
    if entry.changes.owned.is_some() || entry.changes.pending() {
        return Err("当前库已有管理记录".into());
    }
    let management = entry.path.join(".omv");
    let owner = storage::directory(&management)?;
    let dir = management.join("trash");
    let trash = storage::directory(&dir)?;
    if fs::read_dir(&management).map_err(io)?.count() != 1 {
        return Err("存在未知管理文件，拒绝接管".into());
    }
    let registry = &state.registry;
    let known = registry
        .entries
        .iter()
        .chain(&registry.removed)
        .flat_map(|e| &e.changes.trash)
        .collect::<Vec<_>>();
    for item in fs::read_dir(&dir).map_err(io)? {
        let name = item
            .map_err(io)?
            .file_name()
            .into_string()
            .map_err(|_| "无效回收目录")?;
        segment(&name)?;
        let folder = dir.join(&name);
        let bin = storage::directory(&folder)?;
        let path = folder.join("manifest.json");
        let count = fs::read_dir(&folder).map_err(io)?.count();
        // A successfully restored item leaves only its inactive manifest.
        if count == 1 && storage::binary(&path).is_ok() {
            continue;
        }
        if count != 2 {
            return Err("回收目录结构不完整".into());
        }
        let digest = vault::digest(&storage::read(&path)?.1);
        let record = known
            .iter()
            .find(|r| {
                r.id == name
                    && r.imported_digest
                        .clone()
                        .unwrap_or_else(|| vault::digest(&serde_json::to_string(r).unwrap()))
                        == digest
            })
            .ok_or("回收清单不在本机可信记录中，已保留副本")?;
        let items = inventory(&physical(&entry.path, &record.payload()))?;
        if items.len() != record.items.len()
            || items
                .iter()
                .zip(&record.items)
                .any(|(a, b)| a.relative != b.relative || a.hash != b.hash)
        {
            return Err("回收内容与原始记录不符".into());
        }
        entry.changes.trash.push(Record {
            id: name,
            original: record.original.clone(),
            bin: bin.id,
            items,
            imported_digest: Some(digest),
        });
    }
    let total = entry.changes.trash.len();
    if total == 0 {
        return Err("没有可核验的迁入记录".into());
    }
    entry.changes.owned = Some([owner.id, trash.id]);
    update(state, entry.clone())?;
    state.active.as_mut().unwrap().entry = entry;
    Ok(total)
}
#[tauri::command]
pub async fn import_trash(books: tauri::State<'_, Books>, epoch: String) -> Result<usize> {
    adopt(&mut *books.lock()?, &epoch)
}
#[tauri::command]
pub fn list_trash(books: tauri::State<'_, Books>, epoch: String) -> Result<serde_json::Value> {
    let state = books.lock()?;
    let scan = state.current(&epoch)?;
    Ok(serde_json::Value::Array(scan.entry.changes.trash.iter().map(|r|serde_json::json!({
        "id":r.id,"path":r.original,"directory":r.items[0].hash.is_none(),"count":r.items.len()
    })).collect()))
}

#[cfg(test)]
#[path = "operation_tests.rs"]
mod tests;
