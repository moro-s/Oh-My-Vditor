use super::*;
use rfd::{AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialogResult};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

const STALE: &str = "预览已失效，请重新选择副本";
const BUSY: &str = "正在处理另一份副本";
const TTL: Duration = Duration::from_secs(120);

struct Ticket {
    token: Uuid,
    created: Instant,
    source: PathBuf,
    identity: storage::Id,
    digest: [u8; 32],
    plan: Plan,
}
#[derive(Default)]
pub struct Exchange {
    pending: Arc<Mutex<Option<Ticket>>>,
    running: tokio::sync::Mutex<()>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Preview { export: bool },
    Cancel {},
    Commit { token: Uuid, active: String },
}
impl Ticket {
    fn summary(&self) -> Value {
        let plan = &self.plan;
        let notes = plan
            .items
            .values()
            .filter(|v| v.kind == 1)
            .take(100)
            .map(|v| json!({"path":v.path,"tags":v.tags}))
            .collect::<Vec<_>>();
        let count = |kind| plan.items.values().filter(|i| i.kind == kind).count();
        json!({"token":self.token,"notes":notes,"count":count(1),"folders":count(2),"tags":count(5),
           "resources":count(4),"warnings":plan.warnings,"active":plan.info.active["value"],"keys":plan.keys.keys().collect::<Vec<_>>()})
    }
    fn write(self, dest: &Path, active: &str) -> R<PathBuf> {
        if self.created.elapsed() >= TTL {
            return Err(STALE);
        }
        let pin = storage::directory(&self.source).map_err(|_| IO)?;
        if pin.id != self.identity {
            return Err(CHANGED);
        }
        let files = disk::read(&self.source)?;
        if self.digest != disk::digest(&files) {
            return Err(CHANGED);
        }
        let out = self.plan.render(&files, active)?;
        disk::publish(&self.source, dest, self.plan.export, &out, |_| Ok(()))
    }
}
impl Exchange {
    fn take(&self) -> R<Option<Ticket>> {
        Ok(self.pending.lock().map_err(|_| BUSY)?.take())
    }
}

#[tauri::command]
pub async fn exchange(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Exchange>,
    request: Request,
) -> R<Value> {
    if window.label() != "main" {
        return Err(IO);
    }
    let _guard = state.running.try_lock().map_err(|_| BUSY)?;
    let previous = state.take()?;
    match request {
        Request::Cancel {} => Ok(Value::Null),
        Request::Preview { export } => {
            drop(previous);
            let title = if export {
                "选择本应用导入的「Joplin 笔记」副本"
            } else {
                "选择离线加密副本（包含 info.json）"
            };
            let Some(folder) = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title(title)
                .pick_folder()
                .await
            else {
                return Ok(Value::Null);
            };
            let source = folder.path().to_owned();
            let owner = window.hwnd().map_err(|_| IO)?.0 as isize;
            let t = tauri::async_runtime::spawn_blocking(move || {
                let pin = storage::directory(&source).map_err(|_| IO)?;
                disk::check_source(&source, export)?;
                let files = disk::read(&source)?;
                check_manifest(&files, export)?;
                let password = crate::library::dav::credentials::prompt_for(
                    owner,
                    "Joplin",
                    "",
                    "Oh-My-Vditor · Joplin",
                )?;
                let plan = Plan::load(&files, export, &password)?;
                Ok::<_, &'static str>(Ticket {
                    source,
                    identity: pin.id.clone(),
                    digest: disk::digest(&files),
                    token: Uuid::new_v4(),
                    created: Instant::now(),
                    plan,
                })
            })
            .await
            .map_err(|_| BAD)?;
            let t = match t {
                Err("cancelled") => return Ok(Value::Null),
                other => other?,
            };
            let summary = t.summary();
            let token = t.token;
            let pending = state.pending.clone();
            *pending.lock().map_err(|_| BUSY)? = Some(t);
            tokio::spawn(async move {
                tokio::time::sleep(TTL).await;
                if let Ok(mut slot) = pending.lock() {
                    if slot.as_ref().is_some_and(|v| v.token == token) {
                        *slot = None;
                    }
                }
            });
            Ok(summary)
        }
        Request::Commit { token, active } => {
            let t = previous
                .filter(|t| t.token == token && t.created.elapsed() < TTL)
                .ok_or(STALE)?;
            let Some(folder) = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("请选择独立空目录")
                .pick_folder()
                .await
            else {
                return Ok(Value::Null);
            };
            let dest = folder.path().to_owned();
            let msg = if t.plan.export {
                "创建「Joplin 加密副本」，用所选主密钥重新加密全部对象，仅用于全新配置。"
            } else {
                "创建「Joplin 笔记」。Markdown、附件及后续的索引、历史和备份均可能保留明文。"
            };
            let confirm = AsyncMessageDialog::new()
                .set_parent(&window)
                .set_title("确认 Joplin 交换位置")
                .set_description(format!("{}\n\n{}", dest.display(), msg))
                .set_buttons(MessageButtons::OkCancel)
                .show()
                .await;
            if confirm != MessageDialogResult::Ok {
                return Ok(Value::Null);
            }
            let path = tauri::async_runtime::spawn_blocking(move || t.write(&dest, &active))
                .await
                .map_err(|_| BAD)??;
            Ok(json!({"path":path}))
        }
    }
}

#[test]
#[ignore]
fn je_official_faults() {
    use std::io::Read;
    let root = std::env::current_dir().unwrap();
    assert!(root
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("je-"));
    let mut password = Zeroizing::new(String::new());
    std::io::stdin().read_to_string(&mut password).unwrap();
    assert_eq!(password.len(), 64);
    let source = root.join("A-exchange");
    let mut files = disk::read(&source).unwrap();
    let digest = disk::digest(&files);
    let identity = storage::directory(&source).unwrap().id.clone();
    let load = |files: &Files| Plan::load(files, false, &password);
    assert!(Plan::load(&files, false, "wrong").is_err());
    let file = files
        .keys()
        .find(|k| k.starts_with(".resource/"))
        .unwrap()
        .clone();
    let data = files.remove(&file).unwrap();
    assert!(load(&files).is_err());
    files.insert(file.clone(), data[..data.len() - 1].to_vec());
    assert!(load(&files).is_err());
    files.insert(file, data);
    let note = files.keys().find(|k| k.ends_with(".md")).unwrap().clone();
    let data = files.remove(&note).unwrap();
    let mut broken = String::from_utf8(data.clone()).unwrap();
    let at = broken.find("JED010000220a").unwrap() + 13;
    broken.replace_range(at..at + 32, &"0".repeat(32));
    files.insert(note.clone(), broken.into_bytes());
    assert_eq!(load(&files).err(), Some("缺少对象所需的主密钥"));
    files.insert(note, data);
    let token = Uuid::new_v4();
    let make = || Ticket {
        token,
        created: Instant::now(),
        identity: identity.clone(),
        source: source.clone(),
        digest,
        plan: load(&files).unwrap(),
    };
    let first = make();
    let view = first.summary().to_string();
    assert!(
        !view.contains(password.as_str())
            && !view.contains("虚构正文")
            && !view.contains("encryption_cipher_text")
    );
    assert!(first
        .plan
        .keys
        .values()
        .all(|key| !view.contains(key.as_str())));
    let state = Exchange::default();
    *state.pending.lock().unwrap() = Some(first);
    drop(state.take().unwrap());
    assert!(state.take().unwrap().is_none());
    assert!(Exchange::default().take().unwrap().is_none());
    let dest = root.join("faults");
    fs::create_dir(&dest).unwrap();
    let mut expired = make();
    expired.created -= TTL;
    assert_eq!(expired.write(&dest, "").unwrap_err(), STALE);
    let stale = make();
    fs::write(source.join("extra.md"), b"extra").unwrap();
    assert_eq!(stale.write(&dest, "").unwrap_err(), CHANGED);
    fs::remove_file(source.join("extra.md")).unwrap();
    assert_eq!(fs::read_dir(&dest).unwrap().count(), 0);
    let copied = make().write(&dest, "").unwrap();
    let mut snapshot = disk::read(&copied).unwrap();
    let export = |v: &Files| Plan::load(v, true, &password);
    let plan = export(&snapshot).unwrap();
    let encrypted = plan
        .render(&snapshot, plan.info.active["value"].as_str().unwrap())
        .unwrap();
    for (path, data) in &encrypted {
        let string = String::from_utf8_lossy(data);
        assert!(
            !string.contains(password.as_str())
                && !string.contains("虚构正文")
                && !string.contains("中文同名")
        );
        assert!(plan.keys.values().all(|key| !string.contains(key.as_str())));
        if path.starts_with(".resource/") {
            assert!(data.starts_with(b"JED0100002209"));
        }
    }
    let resource = snapshot
        .keys()
        .find(|k| k.starts_with("_resources/"))
        .unwrap()
        .clone();
    snapshot.get_mut(&resource).unwrap()[0] ^= 1;
    assert!(export(&snapshot).is_err());
    snapshot.get_mut(&resource).unwrap()[0] ^= 1;
    snapshot.remove(&format!("{META}info.json"));
    assert!(export(&snapshot).is_err());
    assert_eq!(disk::digest(&disk::read(&source).unwrap()), digest);
    println!("JE failures: password, missing key, resource, expiry, cancellation, stale source, snapshot and private data OK");
}
