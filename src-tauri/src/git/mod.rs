//! Runtime detection and isolated, read-only branch validation.
pub(super) mod repository;
use super::Books;
use serde::{Deserialize, Serialize};
use std::mem::size_of_val;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use std::ptr::null_mut;
use tauri::ipc::{InvokeBody, Request};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
};
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

const MINIMUM: [u16; 4] = [2, 54, 0, 1];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    epoch: String,
}

#[derive(Serialize)]
pub struct Runtime {
    version: Option<String>,
    minimum: String,
    supported: bool,
}

fn describe(version: Option<[u16; 4]>) -> Runtime {
    let display =
        |[major, minor, patch, build]: [u16; 4]| format!("{major}.{minor}.{patch}.windows.{build}");
    Runtime {
        version: version.map(display),
        minimum: display(MINIMUM),
        supported: version.is_some_and(|v| v >= MINIMUM),
    }
}

fn install_root() -> Option<PathBuf> {
    let mut buf = [0u16; 1024];
    let mut bytes = size_of_val(&buf) as u32;
    // SAFETY: input strings are terminated and bytes describes the full output buffer.
    let rc = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            windows_sys::w!("SOFTWARE\\GitForWindows"),
            windows_sys::w!("InstallPath"),
            RRF_RT_REG_SZ,
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if rc != 0 {
        return None;
    }
    let end = buf.iter().position(|&v| v == 0)?;
    let root = PathBuf::from(std::ffi::OsString::from_wide(&buf[..end]));
    if !matches!(root.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || !root.is_absolute()
    {
        return None;
    }
    Some(root)
}
fn installed() -> Option<[u16; 4]> {
    version(&install_root()?.join("cmd/git.exe"))
}
fn version(file: &std::path::Path) -> Option<[u16; 4]> {
    let path: Vec<_> = file.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: path is terminated. Version APIs return a borrowed pointer into
    // data, copied while the buffer is alive after checking the fixed block size.
    let info = unsafe {
        let n = GetFileVersionInfoSizeW(path.as_ptr(), null_mut());
        if n == 0 || n > 1024 * 1024 {
            return None;
        }
        let mut data = vec![0u8; n as usize];
        let mut ptr = null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(path.as_ptr(), 0, n, data.as_mut_ptr().cast()) == 0
            || VerQueryValueW(
                data.as_ptr().cast(),
                windows_sys::w!("\\"),
                &mut ptr,
                &mut len,
            ) == 0
            || ptr.is_null()
            || (len as usize) < size_of::<VS_FIXEDFILEINFO>()
        {
            return None;
        }
        ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned()
    };
    (info.dwSignature == 0xfeef04bd).then_some([
        (info.dwFileVersionMS >> 16) as u16,
        info.dwFileVersionMS as u16,
        (info.dwFileVersionLS >> 16) as u16,
        info.dwFileVersionLS as u16,
    ])
}

// Git for Windows ships the x64 core under ucrt64 or the older mingw64.
// Only an absent prefix permits fallback. Pin and validate the chosen path
// before use, even if the installation is incomplete or contains a junction.
fn core_dir(root: &std::path::Path) -> Result<PathBuf, &'static str> {
    match root.join("ucrt64").symlink_metadata() {
        Ok(_) => Ok(root.join("ucrt64/bin")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(root.join("mingw64/bin")),
        Err(_) => Err("runtime"),
    }
}

pub(super) struct RuntimeGit {
    _dir: crate::storage::Parent,
    _file: std::fs::File,
    dir: PathBuf,
}
impl RuntimeGit {
    pub(super) fn open() -> Result<Self, &'static str> {
        let root = install_root().ok_or("runtime")?;
        let dir = core_dir(&root)?;
        let exe = dir.join("git.exe");
        let _pin = crate::storage::directory(&dir).map_err(|_| "runtime")?;
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        // Git for Windows hard-links git.exe and its builtin aliases. Pin the
        // installed executable against replacement without relaxing note checks.
        let file = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&exe)
            .map_err(|_| "runtime")?;
        let info = file.metadata().map_err(|_| "runtime")?;
        if !info.is_file() || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("runtime");
        }
        if version(&exe).is_none_or(|v| v < MINIMUM) {
            return Err("runtime");
        }
        Ok(Self {
            _dir: _pin,
            _file: file,
            dir,
        })
    }
    pub(super) fn command(&self, cwd: &std::path::Path) -> std::process::Command {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new(self.dir.join("git.exe"));
        cmd.current_dir(cwd)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "NUL")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_CEILING_DIRECTORIES", cwd)
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_TERMINAL_PROMPT", "0")
            .creation_flags(0x08000000);
        cmd
    }
}
// Use the machine installation's core executable, never a shell or PATH.
pub(super) fn check_ref(reference: &str) -> Result<(), &'static str> {
    use std::{
        process::Stdio,
        time::{Duration, Instant},
    };
    let git = RuntimeGit::open()?;
    let mut child = git
        .command(&git.dir)
        .args(["check-ref-format", reference])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "runtime")?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(4) {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    Ok(())
                } else {
                    Err("branch")
                }
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("runtime")
}

fn authorize(label: &str, body: &InvokeBody) -> Result<Check, &'static str> {
    let InvokeBody::Json(value) = body else {
        return Err("denied");
    };
    if label != "main" {
        return Err("denied");
    }
    serde_json::from_value(value.clone()).map_err(|_| "denied")
}

#[tauri::command]
pub fn git_runtime(
    window: tauri::WebviewWindow,
    books: tauri::State<'_, Books>,
    request: Request<'_>,
) -> Result<Runtime, &'static str> {
    let check = authorize(window.label(), request.body())?;
    let data = books.lock().map_err(|_| "busy")?;
    let entry = &data.current(&check.epoch).map_err(|_| "stale")?.entry;
    if data.scanning.is_some() {
        return Err("busy");
    }
    let _pin = entry.pin().map_err(|_| "stale")?;
    drop(data);
    Ok(describe(installed()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git01_windows_core_layouts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("mingw64/bin")).unwrap();
        assert_eq!(core_dir(root).unwrap(), root.join("mingw64/bin"));
        std::fs::create_dir(root.join("ucrt64")).unwrap();
        assert_eq!(core_dir(root).unwrap(), root.join("ucrt64/bin"));
        std::fs::create_dir(root.join("ucrt64/bin")).unwrap();
        std::fs::remove_dir_all(root.join("mingw64")).unwrap();
        assert_eq!(core_dir(root).unwrap(), root.join("ucrt64/bin"));
    }

    #[test]
    fn git01_runtime() {
        assert!(!describe(None).supported);
        assert!(!describe(Some([2, 53, 9, 9])).supported);
        assert!(!describe(Some([2, 54, 0, 0])).supported);
        assert!(describe(Some(MINIMUM)).supported);
        assert!(describe(Some([2, 55, 0, 1])).supported);
    }

    #[test]
    fn git01_authorization() {
        let request = InvokeBody::Json(serde_json::json!({"epoch":"one"}));
        assert!(authorize("other", &request).is_err());
        assert!(authorize("main", &request).is_ok());
        assert!(authorize("main", &InvokeBody::Raw(vec![])).is_err());
        for key in ["command", "args", "directory", "repo", "url", "path"] {
            let extra = InvokeBody::Json(serde_json::json!({"epoch":"one", (key):"unused"}));
            assert!(authorize("main", &extra).is_err());
        }
    }
}
