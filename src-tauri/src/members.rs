use super::*;
use serde_json::{json, Value};

pub(super) fn physical(root: &Path, relative: &str) -> PathBuf {
    let mut path = root.to_owned();
    path.extend(relative.split('/').filter(|part| !part.is_empty()));
    path
}
pub(super) fn open(state: &mut StateData, epoch: &str, id: &str) -> Result<vault::Document> {
    let scan = state.current(epoch)?;
    let text = scan.read(id)?;
    let doc = &scan.docs[id];
    let node = scan.nodes.iter().find(|n| n.id == id).unwrap();
    let path = physical(&scan.entry.path, &node.path);
    let key = scan.entry.key.clone();
    let (parent, identity) = (doc.parent.clone(), doc.identity.clone());
    state
        .vaults
        .get_mut(&key)
        .unwrap()
        .member(path, parent, identity, text)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    Recovery,
    History {
        key: String,
    },
    ClearHistory {
        key: String,
    },
    DiscardDraft {
        key: String,
    },
    Checkpoint {
        key: String,
        document: String,
        name: String,
        text: String,
        base: String,
        review: bool,
    },
    ReleaseDocument {
        handle: String,
    },
    SaveDocument {
        handle: String,
        node: String,
        text: String,
    },
    DiskVersion {
        handle: String,
        node: String,
    },
    ReloadDocument {
        handle: String,
        node: String,
        expected: String,
    },
}

pub(super) fn execute(state: &mut StateData, epoch: &str, request: Request) -> Result<Value> {
    let scan = state.current(epoch)?;
    let key = scan.entry.key.clone();
    let blocked = state.entry(&key)?.changes.pending();
    let scan = state.active.as_mut().unwrap();
    let vault = state.vaults.get_mut(&key).ok_or("库已关闭")?;
    use Request::*;
    match request {
        Recovery => {
            let mut catalog = vault.library()?;
            let mut ids = HashMap::new();
            for node in &scan.nodes {
                if let Some(doc) = scan.docs.get(&node.id) {
                    if let Some(key) = vault.member_key(
                        &physical(&scan.entry.path, &node.path),
                        &doc.parent,
                        &doc.identity,
                    ) {
                        ids.insert(key, node.id.clone());
                    }
                }
            }
            catalog.recent.retain(|r| ids.contains_key(&r.key));
            Ok(json!({"catalog":catalog,"ids":ids}))
        }
        History { key } => Ok(json!(vault.history(&key)?)),
        ClearHistory { key } => {
            vault.clear_history(&key)?;
            Ok(Value::Null)
        }
        DiscardDraft { key } => {
            vault.discard(&key)?;
            Ok(Value::Null)
        }
        Checkpoint {
            key,
            document,
            name,
            text,
            base,
            review,
        } => Ok(json!(vault.checkpoint(
            &key,
            Some(document),
            name,
            &text,
            &base,
            review
        )?)),
        ReleaseDocument { handle } => {
            vault.release(&handle);
            Ok(Value::Null)
        }
        SaveDocument {
            ref node,
            ref handle,
            ..
        }
        | DiskVersion {
            ref node,
            ref handle,
        }
        | ReloadDocument {
            ref node,
            ref handle,
            ..
        } => {
            if blocked {
                return Err("文件操作待恢复，请重新扫描".into());
            }
            let _root = scan.entry.pin()?;
            let member = scan
                .nodes
                .iter_mut()
                .find(|n| n.id == *node)
                .ok_or("节点不存在")?;
            let path = &member.path;
            let doc = scan.docs.get_mut(node).ok_or("笔记不存在")?;
            vault.matches(
                handle,
                &physical(&scan.entry.path, path),
                &doc.parent,
                &doc.identity,
            )?;
            let stamp = |node: &mut Node| {
                use std::os::windows::fs::MetadataExt;
                if let Ok(m) = fs::symlink_metadata(physical(&scan.entry.path, &node.path)) {
                    node.created = m.creation_time().saturating_sub(116444736000000000) / 10;
                    node.modified = m.last_write_time().saturating_sub(116444736000000000) / 10;
                }
            };
            match request {
                DiskVersion { .. } => Ok(json!(vault.external(handle)?)),
                ReloadDocument { ref expected, .. } => {
                    let file = vault.reload(handle, expected)?;
                    let changed = doc.update(expected);
                    stamp(member);
                    scan.job = None;
                    scan.refresh_source(node, changed);
                    Ok(json!(file))
                }
                SaveDocument { ref text, .. } => {
                    vault.save(handle, text)?;
                    doc.identity = vault.saved_identity(handle)?;
                    let changed = doc.update(text);
                    stamp(member);
                    scan.job = None;
                    let path = member.path.clone();
                    let identity = doc.identity.clone();
                    scan.refresh_source(node, changed);
                    let mut data = state.registry.clone();
                    let entry = data
                        .entries
                        .iter_mut()
                        .find(|e| e.key == key)
                        .ok_or("库已移除")?;
                    if let Some(tab) = entry.tabs.iter_mut().find(|t| t.path == path) {
                        tab.identity = identity;
                        state.commit(data)?;
                    }
                    Ok(Value::Null)
                }
                _ => unreachable!(),
            }
        }
    }
}

impl Document {
    fn update(&mut self, text: &str) -> bool {
        let old = std::mem::take(&mut self.refs);
        let metadata = self.source.starts_with("---")
            || text.trim_start_matches('\u{feff}').starts_with("---");
        self.digest = vault::digest(text);
        self.refs = citations::parse(text);
        self.raw = text.to_owned();
        self.source = text
            .strip_prefix('\u{feff}')
            .unwrap_or(text)
            .replace("\r\n", "\n");
        self.folded = self.source.to_ascii_lowercase();
        metadata || !self.refs.same_titles(&old)
    }
}

#[tauri::command]
pub async fn library_io(
    books: tauri::State<'_, Books>,
    epoch: String,
    request: Request,
) -> Result<Value> {
    execute(&mut *books.lock()?, &epoch, request)
}
