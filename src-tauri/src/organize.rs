//! Per-workspace preferences follow the same durable member keys as history.
use super::*;
use serde_json::{json, Value};

#[derive(Clone, Serialize, Deserialize)]
struct Tag {
    id: String,
    name: String,
    color: String,
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Flags {
    star: bool,
    tags: Vec<String>,
}
#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Preferences {
    tags: Vec<Tag>,
    notes: HashMap<String, Flags>,
    sort: Sort,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sort {
    #[default]
    Default,
    Name,
    Modified,
    Created,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    List,
    Sort {
        order: Sort,
    },
    Tag {
        id: Option<String>,
        name: String,
        color: String,
    },
    Delete {
        id: String,
    },
    Star {
        node: String,
    },
    Assign {
        node: String,
        tags: Vec<String>,
    },
}

fn view(state: &StateData, epoch: &str) -> Result<Value> {
    let scan = state.current(epoch)?;
    let prefs = &scan.entry.preferences;
    let vault = &state.vaults[&scan.entry.key];
    let mut notes = HashMap::new();
    for node in &scan.nodes {
        if let Some(doc) = scan.docs.get(&node.id) {
            if let Some(flags) = vault
                .member_key(
                    &members::physical(&scan.entry.path, &node.path),
                    &doc.parent,
                    &doc.identity,
                )
                .and_then(|key| prefs.notes.get(&key))
            {
                notes.insert(&node.id, flags);
            }
        }
    }
    Ok(json!({"tags":prefs.tags,"notes":notes,"sort":prefs.sort}))
}

fn change(state: &mut StateData, epoch: &str, request: Request) -> Result<Value> {
    use Request::*;
    let scan = state.current(epoch)?;
    let _pin = scan.entry.pin()?;
    if matches!(request, List) {
        return view(state, epoch);
    }
    let key = scan.entry.key.clone();
    let mut data = state.registry.clone();
    let entry = data
        .entries
        .iter_mut()
        .find(|e| e.key == key)
        .ok_or("工作区已移除")?;
    if entry.changes.pending() {
        return Err("请先完成文件操作恢复".into());
    }
    let prefs = &mut entry.preferences;
    match request {
        List => unreachable!(),
        Request::Sort { order } => prefs.sort = order,
        Request::Tag { id, name, color } => {
            let name = label(name).map_err(|_| "请输入 1 至 100 个字符的标签名")?;
            if !color.starts_with('#')
                || color.len() != 7
                || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("标签颜色无效".into());
            }
            if prefs
                .tags
                .iter()
                .any(|t| Some(&t.id) != id.as_ref() && t.name.to_lowercase() == name.to_lowercase())
            {
                return Err("标签已存在".into());
            }
            if let Some(id) = id {
                let item = prefs
                    .tags
                    .iter_mut()
                    .find(|t| t.id == id)
                    .ok_or("标签已失效")?;
                item.name = name;
                item.color = color;
            } else {
                prefs.tags.push(self::Tag {
                    id: token(),
                    name,
                    color,
                });
            }
        }
        Delete { id } => {
            prefs.tags.retain(|t| t.id != id);
            for flags in prefs.notes.values_mut() {
                flags.tags.retain(|t| *t != id);
            }
            prefs.notes.retain(|_, f| f.star || !f.tags.is_empty());
        }
        Star { ref node } | Assign { ref node, .. } => {
            let doc = scan.docs.get(node).ok_or("笔记已失效")?;
            scan.read(node)?;
            let path = &scan.nodes.iter().find(|n| n.id == *node).unwrap().path;
            let id = state.vaults[&key]
                .member_key(
                    &members::physical(&entry.path, path),
                    &doc.parent,
                    &doc.identity,
                )
                .ok_or("请先打开笔记")?;
            let flags = prefs.notes.entry(id.clone()).or_default();
            if let Assign { mut tags, .. } = request {
                tags.sort();
                tags.dedup();
                if !tags
                    .iter()
                    .all(|t| prefs.tags.iter().any(|item| item.id == *t))
                {
                    return Err("标签已失效".into());
                }
                flags.tags = tags;
            } else {
                flags.star = !flags.star;
            }
            if !flags.star && flags.tags.is_empty() {
                prefs.notes.remove(&id);
            }
        }
    }
    let prefs = prefs.clone();
    state.commit(data)?;
    state.active.as_mut().unwrap().entry.preferences = prefs;
    view(state, epoch)
}
#[tauri::command]
pub async fn organize(
    books: tauri::State<'_, Books>,
    epoch: String,
    request: Request,
) -> Result<Value> {
    change(&mut *books.lock()?, &epoch, request)
}
