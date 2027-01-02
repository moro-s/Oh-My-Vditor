//! Offline exchange between an encrypted Joplin snapshot and a new local copy.
//! No caller can supply a filesystem path, password or destination via IPC.
mod disk;
mod items;
mod native;
pub mod ui;
pub use ui::Exchange;
#[cfg(test)]
mod tests;

use crate::storage;
use items::Item;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

type R<T> = Result<T, &'static str>;
type Keys = BTreeMap<String, Zeroizing<String>>;
type Items = BTreeMap<String, Item>;
type Files = BTreeMap<String, Vec<u8>>;
const BAD: &str = "Joplin 对象损坏或格式不匹配";
const IO: &str = "文件不可读或位置不安全，请检查权限和路径";
const LIMIT: &str = "副本超出本轮支持的大小或数量";
const META: &str = ".omv-joplin/";
const RECEIPT: &str = ".omv-joplin/snapshot.sha256";
const CHANGED: &str = "副本已变化，请重新预览";
const ORDINARY: &str = "未识别到加密副本。普通 Markdown 请使用「打开笔记库」";

fn valid(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn id_of(path: &str) -> R<&str> {
    path.strip_suffix(".md")
        .filter(|s| valid(s))
        .ok_or("发现普通 Markdown 或未知文件，请分开处理")
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Deserialize, Serialize)]
struct Master {
    id: String,
    encryption_method: u8,
    content: String,
    created_time: u64,
    updated_time: u64,
}
#[derive(Deserialize)]
struct Info {
    version: u8,
    #[serde(rename = "appMinVersion")]
    minimum: Option<String>,
    e2ee: Value,
    #[serde(rename = "activeMasterKeyId")]
    active: Value,
    #[serde(rename = "masterKeys")]
    masters: Vec<Master>,
    #[serde(rename = "noteLockKey")]
    lock: Option<Value>,
}
impl Info {
    fn read(data: &[u8]) -> R<Self> {
        let info: Self = serde_json::from_slice(data).map_err(|_| BAD)?;
        if info.version != 3
            || info.minimum.as_deref().is_some_and(|min| min != "3.7.0")
            || info.e2ee["value"] != true
            || info.lock.as_ref().is_some_and(|v| !v["value"].is_null())
        {
            return Err("仅支持 Joplin v3 原生加密副本，不支持笔记锁");
        }
        if info.masters.is_empty() || info.masters.len() > 8 {
            return Err("缺少主密钥或主密钥数量超过 8 把");
        }
        let mut ids = BTreeSet::new();
        for m in &info.masters {
            if !valid(&m.id)
                || m.encryption_method != 8
                || m.content.len() > 2048
                || !ids.insert(m.id.as_str())
            {
                return Err("主密钥重复或不支持此加密方法");
            }
        }
        if !ids.contains(info.active["value"].as_str().ok_or(BAD)?) {
            return Err("缺少活动主密钥");
        }
        Ok(info)
    }
    fn output(&self, id: &str) -> R<Vec<u8>> {
        let stamp = now();
        let mut keys = vec![];
        for m in &self.masters {
            let mut key = json!(m);
            key["checksum"] = json!("");
            key["hasBeenUsed"] = json!(true);
            key["source_application"] = json!("Oh-My-Vditor");
            keys.push(key);
        }
        serde_json::to_vec(&json!({"version":3,"e2ee":{"value":true,"updatedTime":stamp},
            "activeMasterKeyId":{"value":id,"updatedTime":stamp},"masterKeys":keys,"appMinVersion":"3.7.0"})).map_err(|_|BAD)
    }
}

struct Plan {
    info: Info,
    keys: Keys,
    items: Items,
    blobs: Files,
    notes: BTreeMap<String, String>,
    warnings: Vec<String>,
    export: bool,
}
fn check_manifest(files: &Files, export: bool) -> R<Info> {
    let prefix = if export { META } else { "" };
    let info = Info::read(files.get(&format!("{prefix}info.json")).ok_or(if export {
        "请选择本应用解密导入的副本根目录"
    } else {
        ORDINARY
    })?)?;
    if export {
        let expected = files
            .get(RECEIPT)
            .ok_or("缺少导入清单，请重新导入原始副本")?;
        if expected.as_slice() != disk::snapshot(files) {
            return Err("原始加密对象已变化，请重新导入原始副本");
        }
    }
    for path in files
        .keys()
        .filter(|p| !export || p.as_str() != RECEIPT)
        .filter_map(|p| p.strip_prefix(prefix))
    {
        if path == "info.json" || matches!(path, ".sync/readme.txt" | ".sync/version.txt") {
            continue;
        }
        if let Some(id) = path.strip_prefix(".resource/") {
            if !valid(id) {
                return Err(BAD);
            }
        } else {
            id_of(path)?;
        }
    }
    Ok(info)
}
impl Plan {
    fn load(files: &Files, export: bool, password: &str) -> R<Self> {
        let info = check_manifest(files, export)?;
        let mut keys = Keys::new();
        for master in &info.masters {
            keys.insert(
                master.id.clone(),
                native::unlock(password, &master.content)?,
            );
        }
        let mut items = Items::new();
        let mut blobs = Files::new();
        let prefix = if export { META } else { "" };
        for (name, data) in files {
            let Some(path) = name.strip_prefix(prefix) else {
                continue;
            };
            if let Some(id) = path.strip_prefix(".resource/") {
                let bytes = native::decrypt(data, true, &keys)?;
                blobs.insert(id.into(), bytes.to_vec());
            } else if path.ends_with(".md") {
                let id = id_of(path)?;
                items.insert(id.into(), Item::parse(id, data, &keys)?);
            }
        }
        if items.is_empty() {
            return Err("没有可交换的加密对象");
        }
        items::map(&mut items)?;
        if blobs.len() != items.values().filter(|i| i.kind == 4).count() {
            return Err("附件缺失或存在无对应记录的附件");
        }
        let mut warnings = vec![];
        let mut notes = BTreeMap::new();
        let mut expected = BTreeSet::new();
        for (id, item) in &items {
            if matches!(item.kind, 1 | 4) {
                expected.insert(&item.path);
                let local = if export {
                    Some(
                        files
                            .get(&item.path)
                            .ok_or("缺少笔记或附件，请检查副本名称和目录")?
                            .as_slice(),
                    )
                } else {
                    None
                };
                if item.kind == 1 {
                    notes.insert(id.clone(), item.markdown(&items, local, &mut warnings)?);
                } else {
                    let data = blobs.get(id).ok_or(BAD)?;
                    item.check_size(data.len())?;
                    if local.is_some_and(|s| s != data) {
                        return Err("附件内容已变更，本版只支持原始附件");
                    }
                }
            }
        }
        if export
            && files
                .keys()
                .any(|k| !k.starts_with(META) && !expected.contains(k))
        {
            return Err("存在未映射的新文件，请选择完整的导入副本");
        }
        Ok(Self {
            info,
            keys,
            items,
            blobs,
            notes,
            warnings,
            export,
        })
    }
    fn render(&self, files: &Files, active: &str) -> R<Files> {
        let mut out = Files::new();
        if !self.export {
            for (name, data) in files {
                if !name.starts_with(".sync/") {
                    out.insert(format!("{META}{name}"), data.clone());
                }
            }
            out.insert(RECEIPT.into(), disk::snapshot(&out).to_vec());
            for (id, item) in &self.items {
                match item.kind {
                    1 => {
                        out.insert(item.path.clone(), self.notes[id].as_bytes().to_vec());
                    }
                    2 => {
                        out.insert(item.path.clone(), vec![]);
                    }
                    4 => {
                        out.insert(item.path.clone(), self.blobs[id].clone());
                    }
                    _ => (),
                }
            }
        } else {
            let key = self.keys.get(active).ok_or("请选择可用主密钥")?;
            out.insert("info.json".into(), self.info.output(active)?);
            out.insert(".sync/version.txt".into(), b"2".to_vec());
            for (id, item) in &self.items {
                let body = self.notes.get(id).map_or("", String::as_str);
                out.insert(format!("{id}.md"), item.wrap(body, active, key)?);
                if let Some(data) = self.blobs.get(id) {
                    out.insert(
                        format!(".resource/{id}"),
                        native::encrypt(data, true, active, key)?,
                    );
                }
            }
        }
        disk::check_output(&out)?;
        Ok(out)
    }
}

pub(super) fn is_exchange(path: &Path) -> bool {
    use std::io::Read;
    if path.join(".incomplete").is_file()
        && path
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with(".omv-joplin-"))
    {
        return true;
    }
    let info = path.join("info.json");
    if !info.is_file() {
        return false;
    }
    if path.join(".resource").is_dir() || path.join(".sync").is_dir() {
        return true;
    }
    let mut buf = Vec::new();
    storage::binary(&info).is_ok_and(|(f, _)| {
        f.take(1024 * 1024).read_to_end(&mut buf).is_ok()
            && buf.windows(12).any(|s| s == br#""masterKeys""#)
    })
}
pub(super) fn marker(path: &str) -> bool {
    path.split('/')
        .any(|v| v.eq_ignore_ascii_case(".resource") || v.eq_ignore_ascii_case(".sync"))
}
