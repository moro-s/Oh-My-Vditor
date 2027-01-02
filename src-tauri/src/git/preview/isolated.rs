//! Only a new, throwaway repository ever becomes Git's working directory.
//! Never point Git at a user worktree, its config, index or object store.
use super::{Result, Root};
use crate::{library::git::RuntimeGit, storage};
use std::{
    fs::{self, File},
    io::{Read, Seek, Write},
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};

const OBJECT_LIMIT: u64 = 512 * 1024 * 1024;
pub(super) const OUTPUT: usize = 16 * 1024 * 1024;
pub(super) struct Private {
    git: RuntimeGit,
    pub(super) dir: tempfile::TempDir,
}
fn io<T>(r: std::io::Result<T>) -> Result<T> {
    r.map_err(|_| "private")
}
pub(super) fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let _pin = storage::directory(path.parent().ok_or("parent")?).map_err(|_| "parent")?;
    let (mut file, _) = storage::binary(path).map_err(|_| "unreadable")?;
    if io(file.metadata())?.len() > limit {
        return Err("limit");
    }
    let mut data = Vec::new();
    io(file.read_to_end(&mut data))?;
    Ok(data)
}
impl Private {
    pub fn new(format: &str) -> Result<Self> {
        let temp = io(std::env::temp_dir().canonicalize())?;
        for parent in temp.ancestors() {
            if io(parent.join(".git").try_exists())? {
                return Err("private");
            }
        }
        let dir = io(tempfile::Builder::new()
            .prefix("omv-preview-")
            .tempdir_in(temp))?;
        let this = Self {
            git: RuntimeGit::open()?,
            dir,
        };
        this.run(
            &[
                "init",
                "--quiet",
                "--template=",
                "-b",
                "preview",
                &format!("--object-format={format}"),
            ],
            &[],
        )?;
        Ok(this)
    }
    pub fn run(&self, args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
        self.exec(args, input, OUTPUT, false).map(|(_, data)| data)
    }
    pub fn exec(
        &self,
        args: &[&str],
        input: &[u8],
        limit: usize,
        allow_one: bool,
    ) -> Result<(bool, Vec<u8>)> {
        let cwd = self.dir.path();
        let mut src = io(tempfile::tempfile_in(cwd))?;
        io(src.write_all(input))?;
        io(src.rewind())?;
        let mut out = io(tempfile::tempfile_in(cwd))?;
        let mut child = self
            .git
            .command(cwd)
            .env("GIT_DIR", ".git")
            .env("GIT_WORK_TREE", ".")
            .env("HOME", cwd)
            .env("TEMP", cwd)
            .env("TMP", cwd)
            .args([
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.ignorecase=true",
                "-c",
                "gc.auto=0",
                "-c",
                "core.fsmonitor=false",
            ])
            .args(args)
            .stdin(src)
            .stdout(io(out.try_clone())?)
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "runtime")?;
        let start = Instant::now();
        let abort = |process: &mut std::process::Child, code| {
            let _ = process.kill();
            let _ = process.wait();
            Err(code)
        };
        loop {
            if start.elapsed() > Duration::from_secs(25) {
                return abort(&mut child, "timeout");
            }
            if !out.metadata().is_ok_and(|m| m.len() <= limit as u64) {
                return abort(&mut child, "limit");
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() && !(allow_one && status.code() == Some(1)) {
                        return Err("objects");
                    }
                    io(out.rewind())?;
                    let mut data = Vec::new();
                    io(out.take(limit as u64 + 1).read_to_end(&mut data))?;
                    if data.len() > limit {
                        return Err("limit");
                    }
                    return Ok((status.success(), data));
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(8)),
                Err(_) => return abort(&mut child, "runtime"),
            }
        }
    }
    pub fn unpack(&self, pack: &[u8]) -> Result<()> {
        self.run(
            &[
                "index-pack",
                "--stdin",
                "--strict",
                "--max-input-size=536870912",
            ],
            pack,
        )?;
        Ok(())
    }
    pub fn index(&self, data: &[u8]) -> Result<()> {
        io(fs::write(self.dir.path().join(".git/index"), data))
    }
    // Only copy object data, never hooks, config, alternates or replace refs.
    pub fn objects(&self, root: &Root) -> Result<()> {
        let base = root.path.join(".git/objects");
        let mut budget = OBJECT_LIMIT;
        for entry in io(fs::read_dir(&base))? {
            let entry = io(entry)?;
            let name = entry.file_name().into_string().map_err(|_| "objects")?;
            if name != "pack" && (name.len() != 2 || !name.bytes().all(|c| c.is_ascii_hexdigit())) {
                continue;
            }
            let _pin = storage::directory(&entry.path()).map_err(|_| "objects")?;
            let dest = self.dir.path().join(".git/objects").join(&name);
            io(fs::create_dir_all(&dest))?;
            for item in io(fs::read_dir(entry.path()))? {
                let item = io(item)?;
                let file = item.file_name().into_string().map_err(|_| "objects")?;
                let hex = if name == "pack" {
                    let Some((stem, "idx" | "pack")) = file.rsplit_once('.') else {
                        continue;
                    };
                    stem.strip_prefix("pack-").ok_or("objects")?
                } else {
                    file.as_str()
                };
                if !matches!(hex.len(), 38 | 40 | 62 | 64)
                    || !hex.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("objects");
                }
                let (mut data, _) = storage::binary(&item.path()).map_err(|_| "objects")?;
                let len = io(data.metadata())?.len();
                budget = budget.checked_sub(len).ok_or("limit")?;
                let mut dst = io(File::create_new(dest.join(file)))?;
                if io(std::io::copy(&mut data, &mut dst))? != len {
                    return Err("changed");
                }
            }
        }
        Ok(())
    }
    pub fn ignores(
        &self,
        root: &Root,
        files: &[String],
        dirs: impl Iterator<Item = String>,
    ) -> Result<Vec<String>> {
        let mut input = Vec::new();
        for name in files {
            input.extend_from_slice(name.as_bytes());
            input.push(0)
        }
        if input.is_empty() {
            return Ok(Vec::new());
        }
        for rel in dirs
            .map(|dir| Path::new(&dir).join(".gitignore"))
            .chain([std::path::PathBuf::from(".git/info/exclude")])
        {
            let path = root.path.join(&rel);
            if rel == Path::new(".git/info/exclude")
                && !io(root.path.join(".git/info").try_exists())?
            {
                continue;
            }
            let _pin = storage::directory(path.parent().ok_or("parent")?).map_err(|_| "parent")?;
            match fs::symlink_metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err("ignore"),
                Ok(_) => (),
            }
            let data = read(&path, 1024 * 1024)?;
            let target = self.dir.path().join(rel);
            io(fs::create_dir_all(target.parent().ok_or("private")?))?;
            io(fs::write(target, data))?;
        }
        let (_, out) = self
            .exec(
                &["check-ignore", "--no-index", "--stdin", "-z"],
                &input,
                OUTPUT,
                true,
            )
            .map_err(|_| "ignore")?;
        Ok(std::str::from_utf8(&out)
            .map_err(|_| "ignore")?
            .split_terminator('\0')
            .map(str::to_owned)
            .collect())
    }
}
