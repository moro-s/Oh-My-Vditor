//! Local Windows file identity and compare-before-commit. No fallback to a
//! truncate or an unchecked rename on filesystems lacking transaction support.
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::*,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Id(u32, u32, u32);

#[cfg(test)]
#[path = "m2/links.rs"]
mod m2_links;
#[cfg(test)]
#[path = "m2/paths.rs"]
mod m2_paths;
#[cfg(test)]
#[path = "sync/transaction.rs"]
pub(crate) mod transaction;

fn identify(file: &File) -> Result<Id, String> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file is live throughout the call and info is writable.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(error("读取文件身份失败"));
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("不允许符号链接、联接或其他重解析点".into());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && info.nNumberOfLinks != 1 {
        return Err("不允许多重硬链接".into());
    }
    Ok(Id(
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn error(message: &str) -> String {
    format!("{message}（{}）", io::Error::last_os_error())
}

// Keep all ancestors pinned against rename while resolving the next component.
pub struct Parent {
    _dirs: Vec<File>,
    pub id: Id,
}

pub fn guard(path: &Path) -> Result<Parent, String> {
    crate::check_path(path)?;
    if path
        .file_name()
        .is_some_and(|name| name.to_string_lossy().contains(':'))
    {
        return Err("禁止数据流".into());
    }
    directory(path.parent().ok_or("无效目录")?)
}

pub fn directory(path: &Path) -> Result<Parent, String> {
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
        || path.components().any(|c| {
            matches!(c, Component::ParentDir | Component::CurDir)
                || matches!(c, Component::Normal(name) if name.to_string_lossy().contains(':'))
        })
    {
        return Err("仅支持本机绝对路径，禁止目录跳转或数据流".into());
    }
    let mut dirs = vec![];
    for parent in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(parent)
            .map_err(|e| format!("无法检查文件目录（{e}）"))?;
        identify(&file)?;
        if !file.metadata().map_err(|e| e.to_string())?.is_dir() {
            return Err("目标不是目录".into());
        }
        dirs.push(file);
    }
    let id = identify(dirs.last().ok_or("无效父目录")?)?;
    Ok(Parent { _dirs: dirs, id })
}

pub fn read(path: &Path) -> Result<(Id, String), String> {
    read_checked(path, None)
}

pub fn read_checked(path: &Path, expected: Option<&Id>) -> Result<(Id, String), String> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("文件不存在、被占用或无权读取（{e}）"))?;
    let id = identify(&file)?;
    if expected.is_some_and(|v| v != &id) {
        return Err("文件已替换，请刷新".into());
    }
    let mut text = String::new();
    file.read_to_string(&mut text)
        .map_err(|e| format!("无法读取 UTF-8 文件（{e}）"))?;
    Ok((id, text))
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Step {
    Create,
    Write,
    Sync,
    Replace,
    Commit,
    Verified,
}

pub fn replace(
    path: &Path,
    expected: &Id,
    original: &str,
    text: &str,
    mut hook: impl FnMut(Step, &Id) -> Result<(), String>,
) -> Result<Id, String> {
    // SAFETY: optional arguments are null. Dropping the last transaction
    // handle before CommitTransaction rolls back the staged namespace.
    let handle = unsafe { CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 0, null()) };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(error("不支持安全替换，请另存为"));
    }
    let tx = unsafe { OwnedHandle::from_raw_handle(handle) };
    let dest = wide(path);
    let open = |name: &[u16], disposition| {
        // SAFETY: NUL-terminated UTF-16 names and a live transaction.
        let h = unsafe {
            CreateFileTransactedW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ,
                null(),
                disposition,
                FILE_FLAG_OPEN_REPARSE_POINT,
                null_mut(),
                tx.as_raw_handle(),
                null(),
                null(),
            )
        };
        if h == INVALID_HANDLE_VALUE {
            return Err(error("文件只读、被占用或文件系统不支持安全写入，请另存为"));
        }
        Ok(unsafe { File::from_raw_handle(h) })
    };
    let mut target = open(&dest, OPEN_EXISTING)?;
    if identify(&target)? != *expected {
        return Err("文件已被替换，请重新选择".into());
    }
    let mut current = String::new();
    target
        .read_to_string(&mut current)
        .map_err(|e| e.to_string())?;
    if current != original {
        return Err("文件已在外部修改，请比较后再保存".into());
    }
    hook(Step::Create, expected)?;
    let temp = wide(&path.with_file_name(format!(".omv-{}.tmp", uuid::Uuid::new_v4())));
    let mut out = open(&temp, CREATE_NEW)?;
    let new_id = identify(&out)?;
    let (first, second) = text.as_bytes().split_at(text.len() / 2);
    out.write_all(first)
        .map_err(|e| format!("临时写入失败（{e}）"))?;
    hook(Step::Write, &new_id)?;
    out.write_all(second)
        .map_err(|e| format!("临时写入失败（{e}）"))?;
    hook(Step::Sync, &new_id)?;
    out.sync_all().map_err(|e| format!("刷盘失败（{e}）"))?;
    drop(out);
    drop(target);
    hook(Step::Replace, &new_id)?;
    // SAFETY: both names and the transaction remain live across the call.
    if unsafe {
        MoveFileTransactedW(
            temp.as_ptr(),
            dest.as_ptr(),
            None,
            null(),
            MOVEFILE_REPLACE_EXISTING,
            tx.as_raw_handle(),
        )
    } == 0
    {
        return Err(error("无法安全替换，请另存为"));
    }
    hook(Step::Commit, &new_id)?;
    if unsafe { CommitTransaction(tx.as_raw_handle()) } == 0 {
        return Err(error("文件事务提交失败"));
    }
    hook(Step::Verified, &new_id)?;
    let (id, actual) = read(path)?;
    if new_id != id || actual != text {
        return Err("提交后文件发生变化，请比较磁盘版本".into());
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn atomic_replace_and_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("记录 A.md");
        fs::write(&path, "原稿").unwrap();
        let parent = guard(&path).unwrap();
        let (id, old) = read(&path).unwrap();
        for point in [
            Step::Create,
            Step::Write,
            Step::Sync,
            Step::Replace,
            Step::Commit,
        ] {
            let err = replace(&path, &id, &old, "本地稿", |s, _| {
                if s == point {
                    Err("模拟失败".into())
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
            assert_eq!(err, "模拟失败", "{point:?}");
            assert_eq!(read(&path).unwrap(), (id.clone(), old.clone()));
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
        let new = replace(&path, &id, &old, "本地稿", |s, _| {
            if matches!(s, Step::Create | Step::Replace | Step::Commit) {
                assert!(fs::write(&path, "外部稿").is_err(), "race at {s:?}");
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(read(&path).unwrap(), (new, "本地稿".into()));
        assert_eq!(guard(&path).unwrap().id, parent.id);
    }
}
#[cfg(test)]
mod process_tests {
    use super::*;
    use std::{fs, process::Command};

    #[test]
    fn worker() {
        let Ok(job) = std::env::var("OMV_FAULT_JOB") else {
            return;
        };
        let dir = std::env::current_dir().unwrap();
        let path = dir.join("竞争.md");
        match job.as_str() {
            "writer" => assert!(fs::write(&path, "外部稿").is_err()),
            "rename" => assert!(fs::rename(&path, dir.join("被移动.md")).is_err()),
            _ => {
                let (id, base) = read(&path).unwrap();
                replace(&path, &id, &base, "本地稿", |step, _| {
                    if job == format!("{step:?}") {
                        std::process::exit(83);
                    }
                    Ok(())
                })
                .unwrap();
                panic!("did not stop at {job}");
            }
        }
    }
    fn child(dir: &Path, job: &str) -> i32 {
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "storage::process_tests::worker"])
            .env("OMV_FAULT_JOB", job)
            .current_dir(dir)
            .output()
            .unwrap();
        if !output.status.success() && output.status.code() != Some(83) {
            panic!("{job} failed: {}", String::from_utf8_lossy(&output.stdout));
        }
        output.status.code().unwrap()
    }
    #[test]
    fn crash_before_and_after_commit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("竞争.md");
        for job in ["Write", "Replace", "Commit", "Verified"] {
            fs::write(&path, "原稿").unwrap();
            assert_eq!(child(dir.path(), job), 83);
            let value = if job == "Verified" {
                "本地稿"
            } else {
                "原稿"
            };
            assert_eq!(fs::read_to_string(&path).unwrap(), value);
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }
    #[test]
    fn another_process_cannot_write_or_rename() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("竞争.md");
        fs::write(&path, "原稿").unwrap();
        let (id, base) = read(&path).unwrap();
        replace(&path, &id, &base, "本地稿", |step, _| {
            if matches!(step, Step::Create | Step::Replace | Step::Commit) {
                assert_eq!(child(dir.path(), "writer"), 0);
                assert_eq!(child(dir.path(), "rename"), 0);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "本地稿");
    }
    #[test]
    fn read_only_share_denial_and_disk_full() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("竞争.md");
        fs::write(&path, "原稿").unwrap();
        let (id, base) = read(&path).unwrap();
        let access = fs::metadata(&path).unwrap().permissions();
        let mut ro = access.clone();
        ro.set_readonly(true);
        fs::set_permissions(&path, ro).unwrap();
        assert!(replace(&path, &id, &base, "本地稿", |_, _| Ok(())).is_err());
        fs::set_permissions(&path, access).unwrap();
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(replace(&path, &id, &base, "本地稿", |_, _| Ok(())).is_err());
        drop(lock);
        let result = replace(&path, &id, &base, "本地稿", |step, _| {
            if step == Step::Write {
                return Err(io::Error::from_raw_os_error(112).to_string());
            }
            Ok(())
        });
        assert_eq!(
            result.unwrap_err(),
            io::Error::from_raw_os_error(112).to_string()
        );
        assert_eq!(read(&path).unwrap(), (id.clone(), base.clone()));
        replace(&path, &id, &base, "本地稿", |_, _| Ok(())).unwrap();
    }
    #[test]
    fn reject_unsafe_paths() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("原件.md");
        fs::write(&target, "原件").unwrap();
        assert!(guard(&dir.path().join("missing/file.md")).is_err());
        assert!(guard(&dir.path().join("../file.md")).is_err());
        assert!(guard(Path::new("relative.md")).is_err());
        let link = dir.path().join("link.md");
        fs::hard_link(&target, &link).unwrap();
        assert!(read(&link).is_err());
        fs::remove_file(&link).unwrap();
        if std::os::windows::fs::symlink_file(&target, &link).is_ok() {
            assert!(read(&link).is_err());
        } else {
            eprintln!("symlink fixture unavailable");
        }
        assert_eq!(fs::read_to_string(target).unwrap(), "原件");
    }
}

// Pin the source itself. A name-based rename after a separate identity check
// could move a different object. Never enable ReplaceIfExists or cross volumes.
pub(crate) fn move_exact(from: &Path, to: &Path, id: &Id) -> Result<(), String> {
    let file = OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(from)
        .map_err(|e| format!("无法锁定待移动项目 · {e}"))?;
    if identify(&file)? != *id {
        return Err("源项目已替换".into());
    }
    let name = wide(to);
    let size = std::mem::size_of::<FILE_RENAME_INFO>() + name.len() * 2;
    let mut buffer = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // SAFETY: word-aligned, zeroed buffer has room for the complete UTF-16
    // filename including terminator. File and buffer live through the call.
    unsafe {
        (*info).FileNameLength = ((name.len() - 1) * 2) as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast(),
            name.len(),
        );
        if SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            size as u32,
        ) == 0
        {
            return Err(error("移动失败，请检查目标重名、权限或占用"));
        }
    }
    Ok(())
}

pub(crate) fn binary(path: &Path) -> Result<(File, Id), String> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| e.to_string())?;
    let id = identify(&file)?;
    Ok((file, id))
}
pub(crate) fn fingerprint(path: &Path) -> Result<(Id, String), String> {
    use sha2::{Digest, Sha256};
    let (mut file, id) = binary(path)?;
    let mut hash = Sha256::new();
    use base64::prelude::*;
    let mut chunk = [0u8; 16384];
    loop {
        let count = file.read(&mut chunk).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    Ok((id, BASE64_STANDARD.encode(hash.finalize())))
}

pub(crate) fn writable(path: &Path, id: &Id) -> Result<(), String> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("引用源无法安全写入 · {e}"))?;
    if identify(&file)? != *id {
        return Err("引用源已替换".into());
    }
    Ok(())
}

pub(crate) fn revision(file: &File) -> Result<i64, &'static str> {
    let mut info = FILE_BASIC_INFO::default();
    // SAFETY: the buffer is a writable FILE_BASIC_INFO and file is live.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&mut info as *mut FILE_BASIC_INFO).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err("version");
    }
    Ok(info.ChangeTime)
}
