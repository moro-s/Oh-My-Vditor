use super::*;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

const MB: usize = 1024 * 1024;
const WRITE: &str = "写入未完成，请检查剩余空间与目录权限。若有 .omv- 临时目录，请隔离后重新预览";
const OCCUPIED: &str = "请选独立的空目录，不会合并或覆盖已有文件";

pub(super) fn check_source(root: &Path, export: bool) -> R<()> {
    let base = if export {
        root.join(".omv-joplin")
    } else {
        root.to_owned()
    };
    let err = if export {
        "请选择本应用解密导入的副本根目录"
    } else {
        ORDINARY
    };
    let _pin = storage::directory(&base).map_err(|_| err)?;
    storage::binary(&base.join("info.json")).map_err(|_| err)?;
    Ok(())
}

fn file_limit(key: &str) -> usize {
    let name = key.rsplit('/').next().unwrap_or("");
    if name == "info.json" {
        MB
    } else if key.contains(".resource/") || key.starts_with("_resources/") {
        64 * MB
    } else {
        8 * MB
    }
}

// A new copy must fit the same limits when opened in the opposite direction.
pub(super) fn check_output(files: &Files) -> R<()> {
    let mut budget = 192 * MB;
    let mut entries = BTreeSet::new();
    for (key, data) in files {
        if data.len() > file_limit(key) || data.len() > budget {
            return Err(LIMIT);
        }
        budget -= data.len();
        let mut path = key.trim_end_matches('/');
        loop {
            entries.insert(path);
            if entries.len() > 5000 {
                return Err(LIMIT);
            }
            let Some((parent, _)) = path.rsplit_once('/') else {
                break;
            };
            path = parent;
        }
    }
    Ok(())
}

fn walk(
    root: &Path,
    rel: &str,
    files: &mut Files,
    budget: &mut usize,
    entries: &mut usize,
) -> R<()> {
    if rel.matches('/').count() > 20 {
        return Err(LIMIT);
    }
    let path = root.join(rel);
    let _pin = storage::directory(&path).map_err(|_| IO)?;
    for child in fs::read_dir(path).map_err(|_| IO)? {
        *entries += 1;
        if *entries > 5000 {
            return Err(LIMIT);
        }
        let child = child.map_err(|_| IO)?;
        let name = child.file_name().into_string().map_err(|_| IO)?;
        if matches!(name.as_str(), "database.sqlite" | "settings.json") {
            return Err("请勿选择 Joplin 配置或数据库，请使用离线加密副本");
        }
        crate::names::segment(&name).map_err(|_| IO)?;
        let key = format!("{rel}{name}");
        let kind = child.file_type().map_err(|_| IO)?;
        if kind.is_dir() {
            if matches!(name.as_str(), ".lock" | "locks" | "temp") {
                let _lock = storage::directory(&child.path()).map_err(|_| IO)?;
                if fs::read_dir(child.path()).map_err(|_| IO)?.next().is_some() {
                    return Err("存在同步锁或临时文件，请使用静止的副本");
                }
            } else {
                walk(root, &format!("{key}/"), files, budget, entries)?;
            }
        } else if kind.is_file() {
            let (f, _) = storage::binary(&child.path()).map_err(|_| IO)?;
            let size = f.metadata().map_err(|_| IO)?.len();
            let max = file_limit(&key);
            if size > max as u64 || size > *budget as u64 {
                return Err(LIMIT);
            }
            let mut data = Vec::new();
            f.take(size + 1).read_to_end(&mut data).map_err(|_| IO)?;
            if data.len() as u64 != size {
                return Err(CHANGED);
            }
            *budget -= data.len();
            if files.insert(key, data).is_some() {
                return Err(BAD);
            }
        } else {
            return Err(IO);
        }
    }
    Ok(())
}
pub(super) fn read(root: &Path) -> R<Files> {
    if root.file_name().is_some_and(|s| {
        s.to_string_lossy().starts_with(".omv-joplin-") && s.to_string_lossy().ends_with(".tmp")
    }) {
        return Err("这是中断留下的临时目录，请隔离后使用原始副本重试");
    }
    let mut files = Files::new();
    walk(root, "", &mut files, &mut (192 * MB), &mut 0)?;
    Ok(files)
}
pub(super) fn snapshot(files: &Files) -> [u8; 32] {
    fingerprint(
        files
            .iter()
            .filter(|(path, _)| path.starts_with(META) && path.as_str() != RECEIPT),
    )
}
pub(super) fn digest(files: &Files) -> [u8; 32] {
    fingerprint(files.iter())
}
fn fingerprint<'a>(files: impl Iterator<Item = (&'a String, &'a Vec<u8>)>) -> [u8; 32] {
    let mut hash = Sha256::new();
    for (path, bytes) in files {
        hash.update(path.as_bytes());
        hash.update([0]);
        hash.update(Sha256::digest(bytes));
    }
    hash.finalize().into()
}
fn directory(root: &Path, rel: &str) -> R<storage::Parent> {
    let mut path = root.to_owned();
    let mut pin = storage::directory(root).map_err(|_| WRITE)?;
    for name in rel.split('/').filter(|n| !n.is_empty()) {
        crate::names::segment(name).map_err(|_| IO)?;
        path.push(name);
        if let Err(e) = fs::create_dir(&path) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(WRITE);
            }
        }
        pin = storage::directory(&path).map_err(|_| WRITE)?;
    }
    Ok(pin)
}

fn space(path: &Path) -> R<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut bytes = 0;
    // SAFETY: path is NUL-terminated, bytes is writable, optional outputs are null.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut bytes,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(WRITE);
    }
    Ok(bytes)
}
pub(super) fn require_space(needed: u64, available: u64) -> R<()> {
    if needed > available {
        return Err("目标磁盘可用空间不足");
    }
    Ok(())
}
pub(super) fn publish(
    source: &Path,
    dest: &Path,
    export: bool,
    files: &Files,
    mut check: impl FnMut(usize) -> R<()>,
) -> R<PathBuf> {
    let _dest = storage::directory(dest).map_err(|_| IO)?;
    let base = fs::canonicalize(dest).map_err(|_| IO)?;
    let src = fs::canonicalize(source).map_err(|_| IO)?;
    if base.starts_with(&src)
        || src.starts_with(&base)
        || fs::read_dir(dest).map_err(|_| IO)?.next().is_some()
    {
        return Err(OCCUPIED);
    }
    let name = if export {
        "Joplin 加密副本"
    } else {
        "Joplin 笔记"
    };
    let target = dest.join(name);
    let needed = files
        .values()
        .try_fold(0u64, |n, v| n.checked_add(v.len() as u64 + 4096))
        .ok_or(LIMIT)?;
    let available = space(dest)?;
    require_space(needed, available)?;

    let temp = tempfile::Builder::new()
        .prefix(".omv-joplin-")
        .suffix(".tmp")
        .tempdir_in(dest)
        .map_err(|_| WRITE)?;
    // Only a counter and snapshot fingerprint, no note titles or plaintext.
    let journal = temp.path().join(".incomplete");
    let mut progress = fs::File::create_new(&journal).map_err(|_| WRITE)?;
    progress.write_all(&digest(files)).map_err(|_| WRITE)?;
    for (index, (path, data)) in files.iter().enumerate() {
        check(index)?;
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        let _pin = directory(temp.path(), folder)?;
        if name.is_empty() {
            continue;
        }
        crate::names::segment(name).map_err(|_| IO)?;
        let file = temp.path().join(path);
        let mut f = fs::File::create_new(&file).map_err(|_| WRITE)?;
        f.write_all(data)
            .and_then(|_| f.sync_all())
            .map_err(|_| WRITE)?;
        drop(f);
        let (mut input, _) = storage::binary(&file).map_err(|_| WRITE)?;
        let mut hash = Sha256::new();
        let mut buf = [0; 16384];
        loop {
            let n = input.read(&mut buf).map_err(|_| WRITE)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        if hash.finalize() != Sha256::digest(data) {
            return Err(WRITE);
        }
        progress
            .write_all(&(index as u32).to_le_bytes())
            .and_then(|_| progress.sync_data())
            .map_err(|_| WRITE)?;
    }
    drop(progress);
    check(files.len())?;
    fs::remove_file(journal).map_err(|_| WRITE)?;
    if fs::read_dir(dest).map_err(|_| WRITE)?.count() != 1 {
        return Err(OCCUPIED);
    }
    // MoveFileW has no replace-existing flag. The entire tree becomes visible at once.
    use std::os::windows::ffi::OsStrExt;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let from = wide(temp.path());
    let to = wide(&target);
    // SAFETY: both buffers are NUL-terminated and live throughout the call.
    if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileW(from.as_ptr(), to.as_ptr()) }
        == 0
    {
        return Err(WRITE);
    }
    let _ = temp.keep();
    Ok(target)
}
