//! Only the active scan can publish a generation. Cache records are never
//! used to authorize reads, navigation, or writes.
use super::*;
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::Write, sync::atomic::AtomicUsize};
const VERSION: u32 = 2;
#[derive(Default)]
pub(super) struct Job {
    request: String,
    started: AtomicBool,
    done: AtomicUsize,
    cancel: AtomicBool,
}
impl Job {
    fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            Err("索引已取消".into())
        } else {
            Ok(())
        }
    }
}
impl Drop for Scan {
    fn drop(&mut self) {
        if let Some(job) = &self.job {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Row {
    id: Id,
    digest: String,
    title: String,
    folded: String,
    links: Vec<(bool, String)>,
    references: citations::Parsed,
}
#[derive(Serialize, Deserialize)]
struct Cache {
    version: u32,
    root: Id,
    rows: BTreeMap<String, Row>,
}
fn read(path: &Path, root: &Id) -> Result<Cache> {
    let raw = storage::read(path)?.1;
    let (checksum, body) = raw.split_once('\n').ok_or("索引不完整")?;
    if vault::digest(body) != checksum {
        return Err("索引校验失败".into());
    }
    let cache: Cache = serde_json::from_str(body).map_err(|_| "索引损坏")?;
    if cache.version != VERSION || cache.root != *root {
        return Err("索引版本或库身份已改变".into());
    }
    Ok(cache)
}
struct Work {
    root: Id,
    dir: PathBuf,
    docs: Vec<(String, Id, String, String, citations::Parsed)>,
    job: Arc<Job>,
}
struct Ready {
    _pin: storage::Parent,
    path: PathBuf,
    tmp: Option<tempfile::NamedTempFile>,
    cache: Cache,
    reused: usize,
    reason: String,
}
impl Work {
    fn build(self, force: bool) -> Result<Ready> {
        let dir = self.dir;
        let _parent = storage::directory(dir.parent().unwrap())?;
        if !dir.try_exists().map_err(|e| e.to_string())? {
            fs::create_dir(&dir).map_err(|e| e.to_string())?;
        }
        let pin = storage::directory(&dir)?;
        let path = dir.join("snapshot");
        let mut reason = String::new();
        let mut old = BTreeMap::new();
        if path.try_exists().map_err(|e| e.to_string())? {
            storage::binary(&path)?;
            if !force {
                match read(&path, &self.root) {
                    Ok(cache) => old = cache.rows,
                    Err(err) => reason = err,
                }
            }
        } else {
            reason = "索引缺失".into();
        }
        let mut rows = BTreeMap::new();
        let mut reused = 0;
        for (path, id, source, digest, refs) in self.docs {
            self.job.check()?;
            let row = if let Some(row) = old.remove(&path).filter(|r| {
                r.id == id
                    && r.digest == digest
                    && r.references == refs
                    && r.folded == source.to_ascii_lowercase()
            }) {
                reused += 1;
                row
            } else {
                Row {
                    id,
                    digest,
                    title: source
                        .lines()
                        .find_map(|s| s.strip_prefix("# "))
                        .unwrap_or(&path)
                        .to_owned(),
                    folded: source.to_ascii_lowercase(),
                    links: attachments::links(&source).collect(),
                    references: refs,
                }
            };
            rows.insert(path, row);
            self.job.done.fetch_add(1, Ordering::Relaxed);
        }
        let cache = Cache {
            version: VERSION,
            root: self.root,
            rows,
        };
        let mut tmp = None;
        if force || !reason.is_empty() || reused != cache.rows.len() || !old.is_empty() {
            self.job.check()?;
            let body = serde_json::to_string(&cache).map_err(|e| e.to_string())?;
            let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
            write!(file, "{}\n{}", vault::digest(&body), body)
                .and_then(|_| file.as_file().sync_all())
                .map_err(|e| e.to_string())?;
            tmp = Some(file);
        }
        self.job.check()?;
        Ok(Ready {
            _pin: pin,
            path,
            tmp,
            cache,
            reused,
            reason,
        })
    }
}
#[tauri::command]
pub fn begin_index(books: tauri::State<'_, Books>, epoch: String) -> Result<String> {
    let mut state = books.lock()?;
    state.current(&epoch)?.entry.pin()?;
    let request = token();
    let job = Arc::new(Job {
        request: request.clone(),
        ..Job::default()
    });
    if let Some(old) = state.active.as_mut().unwrap().job.replace(job) {
        old.cancel.store(true, Ordering::Relaxed);
    }
    Ok(request)
}
#[tauri::command]
pub fn index_progress(
    request: String,
    books: tauri::State<'_, Books>,
    epoch: String,
    cancel: bool,
) -> Result<usize> {
    let state = books.lock()?;
    let job = state
        .current(&epoch)?
        .job
        .as_ref()
        .filter(|j| j.request == request)
        .ok_or("索引已更新")?;
    if cancel {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(job.done.load(Ordering::Relaxed))
}
#[tauri::command]
pub async fn sync_index(
    books: tauri::State<'_, Books>,
    epoch: String,
    force: bool,
    request: String,
) -> Result<Value> {
    let job;
    let work = {
        let state = books.lock()?;
        let scan = state.current(&epoch)?;
        let _pin = scan.entry.pin()?;
        segment(&scan.entry.key)?;
        let dir = state
            .file
            .parent()
            .unwrap()
            .join(format!("workspace-{}", scan.entry.key))
            .join("index-v1");
        job = scan
            .job
            .as_ref()
            .filter(|j| j.request == request && !j.started.swap(true, Ordering::Relaxed))
            .ok_or("索引已更新")?
            .clone();
        job.check()?;
        let docs = scan
            .nodes
            .iter()
            .filter_map(|n| {
                scan.docs.get(&n.id).map(|d| {
                    (
                        n.path.clone(),
                        d.identity.clone(),
                        d.source.clone(),
                        d.digest.clone(),
                        d.refs.clone(),
                    )
                })
            })
            .collect();
        Work {
            job: job.clone(),
            root: scan.entry.identity.clone(),
            dir,
            docs,
        }
    };
    let mut ready = tauri::async_runtime::spawn_blocking(move || work.build(force))
        .await
        .map_err(|e| e.to_string())??;
    let mut state = books.lock()?;
    let scan = state.current(&epoch)?;
    let _root = scan.entry.pin()?;
    if !scan
        .job
        .as_ref()
        .is_some_and(|active| Arc::ptr_eq(active, &job))
    {
        return Err("内容已更新，旧索引未发布".into());
    }
    job.check()?;
    if let Some(tmp) = ready.tmp {
        tmp.persist(ready.path)
            .map_err(|e| format!("无法更新索引 · {e}"))?;
    }
    let scan = state.active.as_mut().unwrap();
    for n in &scan.nodes {
        if let (Some(doc), Some(row)) = (scan.docs.get_mut(&n.id), ready.cache.rows.remove(&n.path))
        {
            doc.folded = row.folded;
        }
    }
    let times: HashMap<_, _> = scan
        .nodes
        .iter()
        .map(|n| (&n.id, (n.created, n.modified)))
        .collect();
    Ok(json!({"reused":ready.reused,"reason":ready.reason,"total":scan.docs.len(),"times":times}))
}
