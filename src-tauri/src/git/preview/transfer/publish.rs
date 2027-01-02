//! Prepare the local fast-forward inside one NTFS transaction. Git writers
//! see normal lock files; read handles pin the unchanged inputs until commit.
use super::*;
use crate::storage::transaction::Batch;
use std::path::Path;
use std::{
    fs::File,
    io::{Seek, Write},
    os::windows::fs::OpenOptionsExt,
    path::PathBuf,
};
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE;

pub(super) struct Pending {
    tx: Batch,
    pins: Vec<storage::Parent>,
    held: Vec<File>,
    created: std::collections::BTreeSet<PathBuf>,
    backup: PathBuf,
    pub(super) backups: BTreeMap<String, String>,
}
impl Pending {
    pub fn finish(self) -> Result<()> {
        self.tx.finish()
    }
    fn lock(&mut self, path: &Path) -> Result<()> {
        let path = path.with_file_name(format!(
            "{}.lock",
            path.file_name().ok_or("path")?.to_str().ok_or("path")?
        ));
        let lock = File::options()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(path)
            .map_err(|_| "locked")?;
        self.held.push(lock);
        Ok(())
    }
    fn replace(
        &mut self,
        path: &Path,
        missing: Vec<PathBuf>,
        old: Option<&[u8]>,
        data: Option<&[u8]>,
        expected: Option<(&storage::Id, i64)>,
    ) -> Result<()> {
        let mut dirs = Vec::new();
        for dir in missing {
            if self.created.insert(dir.clone()) {
                dirs.push(dir)
            }
        }
        let version = if old.is_some() {
            let (file, id) = storage::binary(path).map_err(|_| "stale")?;
            Some((id, storage::revision(&file)?))
        } else {
            None
        };
        if let Some((id, rev)) = expected {
            if version.as_ref().is_none_or(|(v, r)| v != id || *r != rev) {
                return Err("stale");
            }
        }
        let key = hash(path.as_os_str().as_encoded_bytes());
        if let Some(old) = old {
            self.backups.insert(key.clone(), hash(old));
        }
        self.tx.stage(
            path,
            &dirs,
            version.as_ref().map(|(id, v)| (id, *v)),
            data.is_none(),
            |target, out| {
                if let Some(file) = target {
                    let mut bytes = Vec::new();
                    file.read_to_end(&mut bytes).map_err(|_| "read")?;
                    if Some(bytes.as_slice()) != old {
                        return Err("stale");
                    }
                    vault::write_atomic(&self.backup.join(&key), |f| {
                        f.write_all(&bytes).map_err(|e| e.to_string())
                    })
                    .map_err(|_| "backup")?;
                }
                let Some(data) = data else { return Ok(()) };
                let output = out.ok_or("stage")?;
                output.write_all(data).map_err(|_| "stage")?;
                #[cfg(test)]
                {
                    point("flush")?;
                    if !data.is_empty() && point("truncate").is_err() {
                        output.set_len(data.len() as u64 - 1).map_err(|_| "stage")?;
                    }
                }
                output
                    .sync_all()
                    .and_then(|_| output.rewind())
                    .map_err(|_| "stage")?;
                let mut copy = Vec::new();
                output.read_to_end(&mut copy).map_err(|_| "stage")?;
                if copy != data {
                    return Err("stage");
                }
                Ok(())
            },
        )?;
        Ok(())
    }
    fn install(
        &mut self,
        git: &Path,
        db: &Private,
        head: &str,
        t: &Target,
        original: &Local,
    ) -> Result<()> {
        // Export only reachable objects. Never install a server-supplied pack verbatim.
        let (_, pack) = db.exec(
            &["pack-objects", "--stdout", "--revs"],
            format!("{head}\n").as_bytes(),
            MAX,
            false,
        )?;
        vault::write_atomic(&self.backup.join("candidate.pack"), |f| {
            f.write_all(&pack).map_err(|e| e.to_string())
        })
        .map_err(|_| "backup")?;
        self.backups.insert("candidate.pack".into(), hash(&pack));
        let tmp = Private::new(&t.format)?;
        tmp.unpack(&pack)?;
        tmp.run(&["read-tree", head], &[])?;
        let base = tmp.dir.path().join(".git");
        for item in fs::read_dir(base.join("objects/pack")).map_err(|_| "objects")? {
            let item = item.map_err(|_| "objects")?;
            let name = item.file_name().into_string().map_err(|_| "objects")?;
            let (stem, ext) = name.rsplit_once('.').ok_or("objects")?;
            if !matches!(ext, "pack" | "idx") {
                continue;
            }
            if !advertisement::oid(stem.strip_prefix("pack-").ok_or("objects")?, &t.format) {
                return Err("objects");
            }
            let data = isolated::read(&item.path(), MAX as u64)?;
            let path = git.join("objects/pack").join(&name);
            if path.try_exists().map_err(|_| "objects")? {
                if isolated::read(&path, MAX as u64)? != data {
                    return Err("objects");
                }
                self.held
                    .push(storage::binary(&path).map_err(|_| "objects")?.0);
            } else {
                self.replace(&path, vec![], None, Some(&data), None)?;
            }
        }
        let index = isolated::read(&base.join("index"), 64 * 1024 * 1024)?;
        let old = git.join("index");
        let prior = if old.try_exists().map_err(|_| "index")? {
            Some(isolated::read(&old, 64 * 1024 * 1024)?)
        } else {
            None
        };
        if prior.as_deref().unwrap_or_default() != original.index {
            return Err("stale");
        }
        point("index")?;
        self.replace(&old, vec![], prior.as_deref(), Some(&index), None)?;
        let branch = git.join(&t.reference);
        let old = if branch.try_exists().map_err(|_| "branch")? {
            Some(isolated::read(&branch, 1024)?)
        } else {
            None
        };
        if let Some(bytes) = &old {
            if original.tip.as_deref()
                != Some(std::str::from_utf8(bytes).map_err(|_| "branch")?.trim())
            {
                return Err("stale");
            }
        }
        point("branch")?;
        self.replace(
            &branch,
            vec![],
            old.as_deref(),
            Some(format!("{head}\n").as_bytes()),
            None,
        )
    }
}

pub(super) fn prepare(
    f: &Frame,
    root: &Root,
    c: &Candidate,
    t: &Target,
    backup: PathBuf,
) -> Result<Pending> {
    let git = root.path.join(".git");
    let branch = git.join(&t.reference);
    let mut p = Pending {
        tx: Batch::new()?,
        pins: vec![root.pin()?],
        held: vec![],
        created: Default::default(),
        backup,
        backups: Default::default(),
    };
    for parent in [
        &git,
        branch.parent().ok_or("branch")?,
        &git.join("objects/pack"),
    ] {
        p.pins
            .push(storage::directory(parent).map_err(|_| "repository")?);
    }
    for path in [
        git.join("HEAD"),
        git.join("index"),
        git.join("packed-refs"),
        branch.clone(),
    ] {
        p.lock(&path)?;
    }
    for path in [
        git.join("HEAD"),
        git.join("config"),
        git.join("packed-refs"),
    ] {
        if path.try_exists().map_err(|_| "repository")? {
            p.held
                .push(storage::binary(&path).map_err(|_| "repository")?.0);
        }
    }
    let repo = repository::inspect(root)?;
    if !t.matches(&repo)
        || repo.tip != f.snapshot.tip
        || format!("refs/heads/{}", repo.branch) != t.reference
    {
        return Err("stale");
    }
    let idx = git.join("index");
    let index = if idx.try_exists().map_err(|_| "index")? {
        isolated::read(&idx, 64 * 1024 * 1024)?
    } else {
        vec![]
    };
    if index != f.snapshot.index {
        return Err("stale");
    }

    for step in &f.view.plan.as_ref().ok_or("blocked")?.steps {
        if step.expected.local.is_none() && !c.files.contains_key(&step.path) {
            let (pins, _) = checked(root, &f.snapshot.manifest, &step.path)?;
            p.pins.extend(pins);
        }
    }
    let mut unchanged = c.files.keys().collect::<std::collections::BTreeSet<_>>();
    let mut edits = c.local_changes.iter().collect::<Vec<_>>();
    edits.sort_by_key(|(_, v)| match v {
        Some(c) if c.kind == oh_my_vditor::compare::Kind::Attachment => 0,
        Some(_) => 1,
        None => 2,
    });
    // Fetch raw blobs in one bounded process. Framing, size, OID and the
    // independently computed content hash must all agree before staging.
    let mut ids = String::new();
    let mut size = 0usize;
    for (name, target) in &edits {
        if let Some(content) = target {
            let blob = &c.entries.get(*name).ok_or("objects")?.1;
            ids.push_str(blob);
            ids.push('\n');
            size = size
                .checked_add(content.bytes as usize + 128)
                .filter(|n| *n <= MAX)
                .ok_or("limit")?;
        }
    }
    let raw = if ids.is_empty() {
        vec![]
    } else {
        f.db.exec(&["cat-file", "--batch"], ids.as_bytes(), size, false)?
            .1
    };
    let mut rest = raw.as_slice();
    for (name, target) in edits {
        unchanged.remove(name);
        let (pins, old) = checked(root, &f.snapshot.manifest, name)?;
        let missing = name
            .match_indices('/')
            .skip(pins.len() - 1)
            .map(|(i, _)| root.path.join(&name[..i]))
            .collect();
        p.pins.extend(pins);
        let prior = old
            .map(|mut f| -> Result<Vec<u8>> {
                let mut v = vec![];
                f.read_to_end(&mut v).map_err(|_| "read")?;
                Ok(v)
            })
            .transpose()?;
        let bytes = if let Some(content) = target {
            let blob = &c.entries.get(name).ok_or("objects")?.1;
            let header = format!("{blob} blob {}\n", content.bytes);
            rest = rest.strip_prefix(header.as_bytes()).ok_or("objects")?;
            let bytes = rest.get(..content.bytes as usize).ok_or("objects")?;
            rest = rest[bytes.len()..].strip_prefix(b"\n").ok_or("objects")?;
            if hash(bytes) != content.sha256 {
                return Err("objects");
            }
            Some(bytes)
        } else {
            None
        };
        point("space")?;
        p.replace(
            &root.path.join(name),
            missing,
            prior.as_deref(),
            bytes,
            f.snapshot
                .manifest
                .files
                .get(name)
                .map(|e| (&e.id, e.revision)),
        )?;
        #[cfg(test)]
        point(match target {
            Some(c) if c.kind == oh_my_vditor::compare::Kind::Attachment => "asset",
            Some(_) => "note",
            None => "delete",
        })?;
        point("file")?;
    }
    if !rest.is_empty() {
        return Err("objects");
    }
    for name in unchanged {
        let (pins, file) = checked(root, &f.snapshot.manifest, name)?;
        if f.snapshot.manifest.files.get(name).map(|v| &v.content) != c.files.get(name) {
            return Err("stale");
        }
        p.pins.extend(pins);
        p.held.push(file.ok_or("stale")?);
    }
    if c.head != repo.tip {
        p.install(
            &git,
            &f.db,
            c.head.as_deref().ok_or("branch")?,
            t,
            &f.snapshot,
        )?;
    }
    Ok(p)
}
