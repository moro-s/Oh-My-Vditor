//! The WebView sends bytes from File objects, never external paths.
use super::members::physical;
use super::*;
use base64::prelude::*;
use pulldown_cmark::{Event, Options, Parser, Tag};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::PathBuf;

const MIB: usize = 1024 * 1024;
pub(super) struct Upload {
    node: String,
    name: String,
    dir: PathBuf,
    _pin: storage::Parent,
    file: tempfile::NamedTempFile,
    remaining: usize,
    digest: Sha256,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    Start {
        name: String,
        size: usize,
    },
    Append {
        token: String,
        chunk: String,
    },
    Finish {
        token: String,
    },
    Cancel {
        token: String,
    },
    ExportSource,
    Resources {
        text: String,
    },
    Open {
        href: String,
        expected: Option<String>,
    },
    ResolveId {
        href: String,
    },
    Navigate {
        href: String,
    },
}
fn ext(name: &str) -> String {
    name.rsplit_once('.')
        .map_or(String::new(), |(_, s)| s.to_ascii_lowercase())
}
pub(super) fn raster(name: &str) -> Option<&'static str> {
    match ext(name).as_str() {
        "png" => Some("image/png"),
        "jpeg" | "jpg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}
pub(super) fn links(text: &str) -> impl Iterator<Item = (bool, String)> + '_ {
    Parser::new_ext(
        text.trim_start_matches('\u{feff}'),
        Options::ENABLE_FOOTNOTES | Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS,
    )
    .filter_map(|event| match event {
        Event::Start(Tag::Image { dest_url, .. }) => Some((true, dest_url.to_string())),
        Event::Start(Tag::Link { dest_url, .. }) => Some((false, dest_url.to_string())),
        _ => None,
    })
}
fn resources(scan: &Scan, path: &str, text: &str) -> Value {
    let root = &scan.entry.path;
    let mut images = HashMap::new();
    let mut warnings = vec![];
    let mut targets = vec![];
    let mut budget = 32 * MIB;
    let mut count = 0;
    for (image, href) in links(text) {
        if !image {
            if !targets.contains(&href) {
                targets.push(href);
            }
            continue;
        }
        count += 1;
        if count > 512 {
            if count == 513 {
                warnings.push("只检查前 512 处图片".to_string());
            }
            continue;
        }
        if images.contains_key(&href) {
            continue;
        }
        let mut preview = || -> Result<String> {
            let rel = joplin::resolve(scan, path, href.split('#').next().unwrap())?;
            let mime = raster(&rel).ok_or("不支持的图片类型")?;
            let file = physical(root, &rel);
            let _pin = storage::directory(file.parent().ok_or("路径无效")?)?;
            let mut bytes = Vec::new();
            let input = storage::binary(&file)?.0;
            let limit = budget.min(8 * MIB);
            if input.metadata().map_err(io)?.len() > limit as u64 {
                return Err("图片超出单图或总量限制".into());
            }
            input
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(io)?;
            if bytes.len() > limit || crate::images::mime(&bytes) != Some(mime) {
                return Err("图片格式或大小无效".into());
            }
            budget -= bytes.len();
            Ok(format!(
                "data:{mime};base64,{}",
                BASE64_STANDARD.encode(bytes)
            ))
        };
        match preview() {
            Ok(data) => {
                images.insert(href, data);
            }
            Err(e) => warnings.push(format!("图片 {} · {e}", count)),
        }
    }
    json!({"images":images,"warnings":warnings,"targets":targets})
}
fn io(e: std::io::Error) -> String {
    format!("附件操作失败，请核对权限和剩余空间 · {e}")
}
fn start(entry: &Entry, node: String, name: String, size: usize) -> Result<Upload> {
    segment(&name)?;
    if name.encode_utf16().count() > 220
        || name.starts_with('.')
        || name.contains(['[', ']', '|'])
        || name.trim().is_empty()
    {
        return Err("请更换附件名称".into());
    }
    if size > 128 * MIB {
        return Err("附件超过 128 MiB".into());
    }
    if !matches!(ext(&name).as_str(), "txt" | "pdf") && raster(&name).is_none() {
        return Err("只接收 PNG、JPEG、GIF、WebP、PDF 或 TXT".into());
    }
    let dir = entry.path.join("_attachments");
    match fs::create_dir(&dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io(e)),
    }
    let pin = storage::directory(&dir)?;
    let file = tempfile::Builder::new()
        .prefix(".omv-")
        .suffix(".tmp")
        .tempfile_in(&dir)
        .map_err(io)?;
    Ok(Upload {
        node,
        name,
        dir,
        _pin: pin,
        file,
        remaining: size,
        digest: Sha256::new(),
    })
}
impl Upload {
    fn append(&mut self, bytes: &[u8]) -> Result<()> {
        if bytes.len() > self.remaining || bytes.len() > 512 * 1024 {
            return Err("附件分块长度不符".into());
        }
        self.file.write_all(bytes).map_err(io)?;
        self.digest.update(bytes);
        self.remaining -= bytes.len();
        Ok(())
    }
    fn finish(self, path: &str, mut check: impl FnMut(&str) -> Result<()>) -> Result<Value> {
        if self.remaining != 0 {
            return Err("附件尚未接收完整".into());
        }
        check("sync")?;
        self.file.as_file().sync_all().map_err(io)?;
        let expected = BASE64_STANDARD.encode(self.digest.finalize());
        let mut temp = self.file.into_temp_path();
        let (id, hash) = storage::fingerprint(&temp)?;
        if hash != expected {
            return Err("附件写入校验失败".into());
        }
        let (stem, extension) = self.name.rsplit_once('.').ok_or("缺少扩展名")?;
        let image = raster(&self.name).is_some();
        for i in 1..=10000 {
            let name = if i == 1 {
                self.name.clone()
            } else {
                format!("{stem} ({i}).{extension}")
            };
            let dest = self.dir.join(&name);
            let rel = format!("_attachments/{name}");
            let href = crate::names::relative(path, &rel);
            if crate::names::target(path, &href)? != rel {
                return Err("无法安全生成链接".into());
            }
            check("link")?;
            if let Err(e) = storage::move_exact(&temp, &dest, &id) {
                if fs::symlink_metadata(&dest).is_ok() {
                    continue;
                }
                return Err(e);
            }
            // The old temporary name is no longer ours.
            temp.disable_cleanup(true);
            if !storage::fingerprint(&dest)
                .is_ok_and(|(actual, hash)| actual == id && hash == expected)
            {
                return Err(format!("{name} 发布后发生变化，已保留文件，请核对"));
            }
            let prefix = if image { "!" } else { "" };
            return Ok(
                json!({"name":name,"href":href,"markdown":format!("{prefix}[{name}]({href})")}),
            );
        }
        Err("同名文件过多，请更名后重试".into())
    }
}

// ShellExecuteW can report success for the Windows "Open with" chooser.
// Ask for a registered handler without the Unknown fallback first.
fn check_association(path: &Path) -> Result<()> {
    use windows_sys::Win32::UI::Shell::{
        AssocQueryStringW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_PROGID,
    };
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .ok_or("缺少扩展名")?;
    let name = format!(".{ext}\0").encode_utf16().collect::<Vec<_>>();
    let mut out = [0u16; 512];
    let mut len = out.len() as u32;
    // SAFETY: name is NUL-terminated, len is the size of out in UTF-16 units.
    let status = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN,
            ASSOCSTR_PROGID,
            name.as_ptr(),
            std::ptr::null(),
            out.as_mut_ptr(),
            &mut len,
        )
    };
    if status != 0 || out[0] == 0 {
        return Err("未找到可用的默认应用，请设置文件关联后重试".into());
    }
    Ok(())
}

fn launch(path: &Path) -> Result<()> {
    check_association(path)?;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: usize,
            verb: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    // Shell associations expect ordinary drive paths. Library roots are
    // canonical NTFS paths and every component has already been checked.
    let path = path.to_str().ok_or("无法表示附件路径")?;
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let path = Path::new(path)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let verb = "open\0".encode_utf16().collect::<Vec<_>>();
    // SAFETY: both buffers are NUL-terminated and live throughout the call.
    let code = unsafe {
        ShellExecuteW(
            0,
            verb.as_ptr(),
            path.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if code <= 32 {
        return Err(format!("无法打开附件（{code}），请检查默认应用后重试"));
    }
    Ok(())
}
fn open(
    scan: &Scan,
    path: &str,
    text: &str,
    href: &str,
    expected: Option<&str>,
    run: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    if !links(text).any(|(image, d)| !image && d == href) {
        return Err("请先保存并核对附件链接".into());
    }
    let rel = joplin::resolve(scan, path, href.split('#').next().unwrap())?;
    if href.starts_with(":/") && expected != Some(&rel) {
        return Err("附件映射已改变，请重试".into());
    }
    let file = physical(&scan.entry.path, &rel);
    let _pin = storage::directory(file.parent().ok_or("路径无效")?)?;
    let (mut input, _) = storage::binary(&file)?;
    let mut header = [0; 1024];
    let n = input.read(&mut header).map_err(io)?;
    validate(&rel, &header[..n])?;
    run(&file)
}
pub(super) fn validate(rel: &str, header: &[u8]) -> Result<()> {
    match ext(rel).as_str() {
        "pdf" if header.starts_with(b"%PDF-") => Ok(()),
        "txt" if !header.contains(&0) && !header.starts_with(b"MZ") => Ok(()),
        _ => Err("仅可打开已核验的 PDF 或 TXT".into()),
    }
}
fn execute(scan: &mut Scan, node: String, request: Request) -> Result<Value> {
    use Request::*;
    let _root = scan.entry.pin()?;
    let path = scan
        .nodes
        .iter()
        .find(|n| n.id == node && !n.directory)
        .ok_or("笔记已失效")?
        .path
        .clone();
    if let Cancel { token } = request {
        scan.uploads.remove(&token);
        return Ok(Value::Null);
    }
    if let Append { token, chunk } = request {
        let item = scan
            .uploads
            .get_mut(&token)
            .filter(|i| i.node == node)
            .ok_or("导入已取消")?;
        if chunk.len() > 700000 {
            return Err("分块过大".into());
        }
        item.append(&BASE64_STANDARD.decode(chunk).map_err(|_| "附件格式错误")?)?;
        return Ok(Value::Null);
    }
    let disk = scan.read(&node)?;
    match request {
        Start { name, size } => {
            if scan.uploads.len() >= 8 {
                return Err("同时导入过多，请稍后重试".into());
            }
            let key = token();
            scan.uploads
                .insert(key.clone(), start(&scan.entry, node, name, size)?);
            Ok(json!(key))
        }
        Finish { token } => scan
            .uploads
            .remove(&token)
            .filter(|i| i.node == node)
            .ok_or("导入已失效")?
            .finish(&path, |_| Ok(())),
        ExportSource => Ok(json!(disk)),
        Resources { text } => Ok(resources(scan, &path, &text)),
        Navigate { href } => navigate(scan, &path, &disk, &href),
        ResolveId { href } => {
            if !href.starts_with(":/") || !links(&disk).any(|(img, d)| !img && d == href) {
                return Err("链接已变化".into());
            }
            Ok(json!(joplin::resolve(
                scan,
                &path,
                href.split('#').next().unwrap()
            )?))
        }
        Open { href, expected } => {
            open(scan, &path, &disk, &href, expected.as_deref(), launch)?;
            Ok(Value::Null)
        }
        _ => unreachable!(),
    }
}
#[tauri::command]
pub async fn attachment(
    books: tauri::State<'_, Books>,
    epoch: String,
    node: String,
    request: Request,
) -> Result<Value> {
    let mut state = books.lock()?;
    let scan = state.current(&epoch)?;
    if state.entry(&scan.entry.key)?.changes.pending() {
        return Err("有待恢复的文件操作".into());
    }
    execute(state.active.as_mut().unwrap(), node, request)
}

pub(super) fn navigate(scan: &Scan, path: &str, disk: &str, href: &str) -> Result<Value> {
    if !links(disk).any(|(img, d)| !img && d == href) {
        return Err("链接已变化，请保存后重新打开".into());
    }
    let (link, fragment) = href.split_once('#').unwrap_or((href, ""));
    let rel = if link.is_empty() {
        path.to_owned()
    } else {
        joplin::resolve(scan, path, link)?
    };
    let mut matches = scan
        .nodes
        .iter()
        .filter(|n| !n.directory && n.path.to_lowercase() == rel.to_lowercase());
    let node = matches.next().ok_or("未找到库内笔记或不支持此链接")?;
    if matches.next().is_some() {
        return Err("存在多个同名目标".into());
    }
    let text = scan.read(&node.id)?;
    if fragment.is_empty() {
        return Ok(json!({"id":node.id}));
    }
    let target = percent_encoding::percent_decode_str(fragment)
        .decode_utf8()
        .map_err(|_| "标题编码无效")?;
    let raw = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut heading = String::new();
    let mut start = None;
    let mut anchor = None;
    for (event, range) in Parser::new(&raw).into_offset_iter() {
        match event {
            Event::Start(Tag::Heading { .. }) => {
                start = Some(range.start);
                heading.clear();
            }
            Event::Text(t) | Event::Code(t) if start.is_some() => heading.push_str(&t),
            Event::End(pulldown_cmark::TagEnd::Heading(_)) => {
                if let Some(index) = start.take() {
                    if heading.trim() == target {
                        if anchor.is_some() {
                            return Err("目标标题重名，无法唯一定位".into());
                        }
                        let line = raw[index..].lines().next().unwrap_or("");
                        anchor = Some(
                            json!({"offset":raw[..index].encode_utf16().count(),"length":line.encode_utf16().count(),"line":line}),
                        );
                    }
                }
            }
            _ => {}
        }
    }
    Ok(json!({"id":node.id,"anchor":anchor.ok_or("找不到目标标题")?}))
}

#[cfg(test)]
#[path = "attachment_tests.rs"]
mod tests;
